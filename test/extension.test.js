'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const lib = require('../src/lib.js');

const root = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const chromeManifest = JSON.parse(
  fs.readFileSync(path.join(root, 'src', 'manifest.chrome.json'), 'utf8')
);
const firefoxManifest = JSON.parse(
  fs.readFileSync(path.join(root, 'src', 'manifest.firefox.json'), 'utf8')
);

const sourceJs = ['lib.js', 'background.js', 'content.js', 'popup.js'];
const commonFiles = [
  'lib.js',
  'background.js',
  'content.js',
  'content.css',
  'popup.html',
  'popup.css',
  'popup.js',
  'LICENSE',
  'THIRD-PARTY-NOTICES.md',
  'icons/icon16.png',
  'icons/icon32.png',
  'icons/icon48.png',
  'icons/icon128.png'
];

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath));
}

test('source manifests take their version from package.json', () => {
  assert.equal('version' in chromeManifest, false);
  assert.equal('version' in firefoxManifest, false);
  assert.match(pkg.version, /^\d+(?:\.\d+){1,3}$/);
});

test('content scripts only inject on desktop YouTube hosts', () => {
  assert.deepEqual([...lib.DESKTOP_URL_PATTERNS], [
    'https://youtube.com/*',
    'https://www.youtube.com/*'
  ]);
  for (const manifest of [chromeManifest, firefoxManifest]) {
    assert.equal(manifest.content_scripts.length, 1);
    assert.deepEqual(manifest.content_scripts[0].matches, [...lib.DESKTOP_URL_PATTERNS]);
    assert.deepEqual(manifest.content_scripts[0].js, ['lib.js', 'content.js']);
    assert.equal(manifest.content_scripts[0].all_frames, false);
    // Tab detection (including unsupported YouTube hosts) still uses the
    // wildcard host permission.
    assert.deepEqual(manifest.host_permissions, [...lib.YOUTUBE_URL_PATTERNS]);
  }
});

test('shared lib loads before background and popup scripts', () => {
  assert.deepEqual(firefoxManifest.background.scripts, ['lib.js', 'background.js']);
  assert.equal(chromeManifest.background.service_worker, 'background.js');
  assert.match(read('src/background.js').toString('utf8'), /importScripts\('lib\.js'\)/);

  const popupHtml = read('src/popup.html').toString('utf8');
  const libIndex = popupHtml.indexOf('<script src="lib.js"></script>');
  const popupIndex = popupHtml.indexOf('<script src="popup.js"></script>');
  assert.notEqual(libIndex, -1);
  assert.notEqual(popupIndex, -1);
  assert.ok(libIndex < popupIndex, 'lib.js must load before popup.js');
});

test('Firefox manifest is desktop-only and keeps the extension id', () => {
  assert.equal(firefoxManifest.browser_specific_settings.gecko.id, 'resize-yt-to-window-size@local');
  assert.equal(firefoxManifest.browser_specific_settings.gecko_android, undefined);
});

test('source JavaScript parses as a classic script', () => {
  for (const file of sourceJs) {
    assert.doesNotThrow(() => new Function(read(path.join('src', file)).toString('utf8')), file);
  }
});

test('generated Chromium and Firefox builds match src and package version', () => {
  for (const dir of ['Chromium', 'Firefox']) {
    const manifest = JSON.parse(read(path.join(dir, 'manifest.json')).toString('utf8'));
    assert.equal(manifest.version, pkg.version, `${dir} manifest version`);

    for (const file of commonFiles) {
      const sourcePath = file.startsWith('icons/')
        ? path.join('src', file)
        : ['LICENSE', 'THIRD-PARTY-NOTICES.md'].includes(file)
          ? file
          : path.join('src', file);
      assert.deepEqual(
        read(path.join(dir, file)),
        read(sourcePath),
        `${dir}/${file} is out of date; run "npm run build"`
      );
    }
  }
});

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Minimal extension-API sandbox for background.js so the popup reconciliation
// and global shortcut behavior can be exercised without a browser.
function createBackgroundHarness(options = {}) {
  const listeners = { message: [], command: [] };
  const sentToTab = [];
  const writes = [];
  const tab = options.tab || { id: 7, url: 'https://www.youtube.com/watch?v=abc' };
  let storedEnabled = options.enabled !== undefined ? options.enabled : true;
  let storageUnavailable = Boolean(options.storageUnavailable);
  let tabState = options.tabState || {
    enabled: storedEnabled,
    loaded: true,
    watch: true,
    player: true,
    applied: true,
    active: true,
    unavailable: false,
    fullscreen: false,
    reason: 'active'
  };

  function replyFor(message) {
    if (!message) return undefined;
    if (message.type === 'ytw:get-state') return { ok: true, state: tabState };
    if (message.type === 'ytw:set-enabled') {
      tabState = { ...tabState, enabled: message.enabled, loaded: true };
      return { ok: true, state: tabState };
    }
    return undefined;
  }

  const runtime = {
    id: 'test-extension-id',
    onMessage: { addListener: (fn) => listeners.message.push(fn) },
    onInstalled: { addListener() {} },
    onStartup: { addListener() {} }
  };
  const storage = {
    local: {
      get: () =>
        storageUnavailable
          ? Promise.reject(new Error('storage unavailable'))
          : Promise.resolve({ enabled: storedEnabled }),
      set: (values) => {
        writes.push(values);
        storedEnabled = values.enabled;
        return Promise.resolve();
      }
    }
  };
  const tabs = {
    query: (query) => {
      if (query && query.url) {
        return Promise.resolve(
          lib.isYouTubeUrl(tab.url) ? [tab] : []
        );
      }
      if (query && query.active) return Promise.resolve([tab]);
      return Promise.resolve([]);
    },
    sendMessage: (tabId, message) => {
      sentToTab.push({ tabId, message });
      return Promise.resolve(replyFor(message));
    },
    reload: () => Promise.resolve(),
    onActivated: { addListener() {} },
    onUpdated: { addListener() {} }
  };
  const action = {
    setBadgeText: () => Promise.resolve(),
    setBadgeBackgroundColor: () => Promise.resolve(),
    setTitle: () => Promise.resolve()
  };
  const commands = { onCommand: { addListener: (fn) => listeners.command.push(fn) } };

  const sandbox = {
    console,
    URL,
    Promise,
    setTimeout,
    clearTimeout,
    browser: { runtime, storage, tabs, action, commands }
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  sandbox.window = sandbox;

  const libSource = fs.readFileSync(path.join(root, 'src', 'lib.js'), 'utf8');
  const backgroundSource = fs.readFileSync(path.join(root, 'src', 'background.js'), 'utf8');
  vm.createContext(sandbox);
  vm.runInContext(libSource, sandbox, { filename: 'lib.js' });
  vm.runInContext(backgroundSource, sandbox, { filename: 'background.js' });

  function sendControl(message, sender = { id: 'test-extension-id' }) {
    return new Promise((resolve) => {
      let asyncListeners = 0;
      for (const listener of listeners.message) {
        const async = listener(message, sender, resolve);
        if (async === true) asyncListeners += 1;
      }
      if (asyncListeners === 0) resolve(undefined);
    });
  }

  return {
    listeners,
    sentToTab,
    writes,
    sendControl,
    storedEnabled: () => storedEnabled
  };
}

test('background never guesses the preference when storage reads fail', async () => {
  const harness = createBackgroundHarness({ enabled: false, storageUnavailable: true });

  const response = await harness.sendControl({ type: 'ytw:get-state' });
  assert.equal(response.ok, false);
  assert.equal(response.error, 'storage-unavailable');
  assert.equal(harness.sentToTab.length, 0);

  harness.listeners.command[0]('toggle-player');
  await delay(20);
  assert.equal(harness.writes.length, 0);
  assert.equal(harness.sentToTab.length, 0);
});

test('background pushes the stored preference to a tab that has not loaded it yet', async () => {
  const harness = createBackgroundHarness({
    enabled: true,
    tabState: {
      enabled: true,
      loaded: false,
      watch: true,
      player: true,
      applied: false,
      active: false,
      unavailable: false,
      fullscreen: false,
      reason: 'starting'
    }
  });

  const response = await harness.sendControl({ type: 'ytw:get-state' });
  assert.equal(response.ok, true);
  assert.equal(response.enabled, true);
  assert.equal(response.state.loaded, true);
  assert.equal(response.state.enabled, true);
  assert.ok(
    harness.sentToTab.some(
      (entry) =>
        entry.message &&
        entry.message.type === 'ytw:set-enabled' &&
        entry.message.enabled === true
    )
  );
});

test('shortcut toggles the stored preference and notifies YouTube tabs', async () => {
  const harness = createBackgroundHarness({ enabled: true });

  harness.listeners.command[0]('toggle-player');
  await delay(20);

  assert.equal(harness.writes.length, 1);
  assert.equal(harness.writes[0].enabled, false);
  assert.equal(harness.storedEnabled(), false);
  const pushed = harness.sentToTab.find(
    (entry) => entry.message && entry.message.type === 'ytw:set-enabled'
  );
  assert.ok(pushed);
  assert.equal(pushed.message.enabled, false);
});
