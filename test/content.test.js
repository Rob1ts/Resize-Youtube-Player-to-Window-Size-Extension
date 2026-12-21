'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const libSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'lib.js'), 'utf8');
const contentSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'content.js'), 'utf8');

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Minimal browser-ish sandbox for content.js. Only the DOM surface the script
// touches is implemented, with switches for layout/player/fullscreen state.
function createHarness(options = {}) {
  const listeners = { message: [], storage: [], window: {}, document: {} };
  const sent = [];
  const activeClasses = new Set();

  const state = {
    url: options.url || 'https://www.youtube.com/watch?v=abc',
    enabled: options.enabled !== undefined ? options.enabled : true,
    layout: options.layout !== undefined ? options.layout : true,
    player: options.player !== undefined ? options.player : true,
    unavailable: false,
    htmlFullscreen: false,
    watchFullscreen: false,
    rect: options.rect || { width: 1280, height: 720 },
    clientWidth: 1280,
    innerHeight: 720
  };

  const root = {
    classList: {
      contains: (name) => activeClasses.has(name),
      add: (name) => activeClasses.add(name),
      remove: (name) => activeClasses.delete(name)
    },
    hasAttribute: (name) => name === 'fullscreen' && state.htmlFullscreen,
    get clientWidth() {
      return state.clientWidth;
    }
  };

  const watchEl = {
    hasAttribute: (name) => {
      if (name === 'fullscreen') return state.watchFullscreen;
      if (name === 'player-unavailable') return state.unavailable;
      return false;
    }
  };

  const playerEl = {
    getBoundingClientRect: () => ({ ...state.rect })
  };

  let storageGetImpl =
    options.storageGet ||
    (() => Promise.resolve({ enabled: state.enabled }));

  const document = {
    documentElement: root,
    hidden: false,
    fullscreenElement: null,
    getElementById: (id) => (id === 'movie_player' && state.player ? playerEl : null),
    querySelector: (selector) => {
      if (selector === 'ytd-watch-flexy, ytd-watch-grid') return state.layout ? watchEl : null;
      if (selector === 'ytd-watch-flexy[player-unavailable], ytd-watch-grid[player-unavailable]') {
        return state.unavailable && state.layout ? watchEl : null;
      }
      if (selector === 'ytd-watch-flexy[fullscreen], ytd-watch-grid[fullscreen]') {
        return state.watchFullscreen ? watchEl : null;
      }
      return null;
    },
    addEventListener: (type, fn) => {
      (listeners.document[type] = listeners.document[type] || []).push(fn);
    }
  };

  class StubObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  const runtime = {
    id: 'test-extension-id',
    lastError: undefined,
    onMessage: { addListener: (fn) => listeners.message.push(fn) },
    sendMessage: (message) => {
      sent.push(message);
      return Promise.resolve();
    }
  };
  const storage = {
    local: { get: (...args) => storageGetImpl(...args) },
    onChanged: { addListener: (fn) => listeners.storage.push(fn) }
  };

  const sandbox = {
    console,
    URL,
    ResizeObserver: StubObserver,
    MutationObserver: StubObserver,
    setTimeout,
    clearTimeout,
    // The safety poll is not needed by these tests; a stub keeps the process
    // from staying alive on a real recurring timer.
    setInterval: () => 0,
    clearInterval: () => {},
    document,
    browser: { runtime, storage },
    location: {
      get href() {
        return state.url;
      }
    },
    get innerHeight() {
      return state.innerHeight;
    },
    addEventListener: (type, fn) => {
      (listeners.window[type] = listeners.window[type] || []).push(fn);
    }
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.top = sandbox;
  sandbox.globalThis = sandbox;

  vm.createContext(sandbox);
  vm.runInContext(libSource, sandbox, { filename: 'lib.js' });
  vm.runInContext(contentSource, sandbox, { filename: 'content.js' });

  function dispatchMessage(message, sender = { id: 'test-extension-id' }) {
    return new Promise((resolve) => {
      let handled = false;
      for (const listener of listeners.message) {
        listener(message, sender, (response) => {
          handled = true;
          resolve(response);
        });
      }
      if (!handled) resolve(undefined);
    });
  }

  return {
    state,
    sent,
    activeClasses,
    hasActiveClass: () => activeClasses.has('ytw-active'),
    flush: (ms = 20) => delay(ms),
    dispatchMessage,
    async fire(type) {
      for (const fn of listeners.window[type] || []) fn();
      for (const fn of listeners.document[type] || []) fn();
    },
    setStoredValue(value) {
      for (const fn of listeners.storage) fn({ enabled: { newValue: value } }, 'local');
    },
    setStorageGet(fn) {
      storageGetImpl = fn;
    }
  };
}

test('applies on a desktop watch page when enabled and the player fills the viewport', async () => {
  const harness = createHarness();
  await harness.flush();

  assert.equal(harness.hasActiveClass(), true);
  const response = await harness.dispatchMessage({ type: 'ytw:get-state' });
  assert.equal(response.ok, true);
  assert.equal(response.state.reason, 'active');
  assert.equal(response.state.active, true);
  assert.equal(response.state.applied, true);
  assert.equal(response.state.loaded, true);

  const report = harness.sent.find((message) => message.type === 'ytw:state');
  assert.ok(report);
  assert.equal(report.state.reason, 'active');
});

test('respects a stored disabled preference', async () => {
  const harness = createHarness({ enabled: false });
  await harness.flush();

  assert.equal(harness.hasActiveClass(), false);
  const response = await harness.dispatchMessage({ type: 'ytw:get-state' });
  assert.equal(response.state.enabled, false);
  assert.equal(response.state.reason, 'disabled');
  assert.equal(
    harness.sent.some((message) => message.state && message.state.reason === 'active'),
    false
  );
});

test('a failed storage read never enables the mode and retries until it succeeds', async () => {
  let calls = 0;
  const harness = createHarness({
    storageGet: () => {
      calls += 1;
      if (calls === 1) return Promise.reject(new Error('storage unavailable'));
      return Promise.resolve({ enabled: false });
    }
  });

  await harness.flush(30);
  assert.equal(harness.hasActiveClass(), false);
  const before = await harness.dispatchMessage({ type: 'ytw:get-state' });
  assert.equal(before.state.reason, 'starting');
  assert.equal(harness.sent.length, 0);

  await harness.flush(650);
  assert.ok(calls >= 2);
  assert.equal(harness.hasActiveClass(), false);
  const after = await harness.dispatchMessage({ type: 'ytw:get-state' });
  assert.equal(after.state.reason, 'disabled');
});

test('a newer toggle wins over a slow initial storage read', async () => {
  let resolveRead;
  const harness = createHarness({
    storageGet: () =>
      new Promise((resolve) => {
        resolveRead = resolve;
      })
  });
  await harness.flush(10);
  assert.equal(harness.hasActiveClass(), false);
  const pending = await harness.dispatchMessage({ type: 'ytw:get-state' });
  assert.equal(pending.state.loaded, false);
  assert.equal(pending.state.reason, 'starting');

  const toggle = await harness.dispatchMessage({ type: 'ytw:set-enabled', enabled: false });
  assert.equal(toggle.ok, true);
  assert.equal(toggle.state.enabled, false);

  resolveRead({ enabled: true });
  await harness.flush();

  assert.equal(harness.hasActiveClass(), false);
  const response = await harness.dispatchMessage({ type: 'ytw:get-state' });
  assert.equal(response.state.enabled, false);
  assert.equal(response.state.reason, 'disabled');
});

test('never applies on non-watch, non-desktop, or layout-less pages', async () => {
  const music = createHarness({ url: 'https://music.youtube.com/watch?v=abc' });
  await music.flush();
  assert.equal(music.hasActiveClass(), false);
  assert.equal(
    (await music.dispatchMessage({ type: 'ytw:get-state' })).state.reason,
    'not-watch'
  );

  const mobile = createHarness({ url: 'https://m.youtube.com/watch?v=abc' });
  await mobile.flush();
  assert.equal(mobile.hasActiveClass(), false);

  // Desktop watch URL, but the desktop layout element never rendered while a
  // stray player element exists: treat as a layout change, not success.
  const noLayout = createHarness({ layout: false, player: true });
  await noLayout.flush();
  assert.equal(noLayout.hasActiveClass(), false);
  assert.equal(
    (await noLayout.dispatchMessage({ type: 'ytw:get-state' })).state.reason,
    'misapplied'
  );

  const loading = createHarness({ layout: false, player: false });
  await loading.flush();
  assert.equal(loading.hasActiveClass(), false);
  assert.equal(
    (await loading.dispatchMessage({ type: 'ytw:get-state' })).state.reason,
    'starting'
  );
});

test('missing player with the layout present reports Starting, not Not applied', async () => {
  const harness = createHarness({ layout: true, player: false });
  await harness.flush();

  const response = await harness.dispatchMessage({ type: 'ytw:get-state' });
  assert.equal(response.state.reason, 'starting');
});

test('native fullscreen removes the class and exiting restores it', async () => {
  const harness = createHarness();
  await harness.flush();
  assert.equal(harness.hasActiveClass(), true);

  harness.state.watchFullscreen = true;
  await harness.fire('fullscreenchange');
  await harness.flush(80);
  assert.equal(harness.hasActiveClass(), false);
  assert.equal(
    (await harness.dispatchMessage({ type: 'ytw:get-state' })).state.reason,
    'fullscreen'
  );

  harness.state.watchFullscreen = false;
  await harness.fire('fullscreenchange');
  await harness.flush(80);
  assert.equal(harness.hasActiveClass(), true);
  assert.equal(
    (await harness.dispatchMessage({ type: 'ytw:get-state' })).state.reason,
    'active'
  );
});

test('unavailable videos drop the class and restore when playable again', async () => {
  const harness = createHarness();
  await harness.flush();
  assert.equal(harness.hasActiveClass(), true);

  harness.state.unavailable = true;
  await harness.fire('yt-page-data-updated');
  await harness.flush(80);
  assert.equal(harness.hasActiveClass(), false);
  assert.equal(
    (await harness.dispatchMessage({ type: 'ytw:get-state' })).state.reason,
    'unavailable'
  );

  harness.state.unavailable = false;
  await harness.fire('yt-page-data-updated');
  await harness.flush(80);
  assert.equal(harness.hasActiveClass(), true);
});

test('reports Not applied when the class is active but the player does not fill the viewport', async () => {
  const harness = createHarness();
  await harness.flush();
  assert.equal(harness.hasActiveClass(), true);

  harness.state.rect = { width: 1280, height: 500 };
  await harness.fire('resize');
  await harness.flush(80);

  assert.equal(harness.hasActiveClass(), true);
  const response = await harness.dispatchMessage({ type: 'ytw:get-state' });
  assert.equal(response.state.active, false);
  assert.equal(response.state.reason, 'misapplied');
});

test('storage events and validated messages toggle the mode', async () => {
  const harness = createHarness({ enabled: true });
  await harness.flush();
  assert.equal(harness.hasActiveClass(), true);

  harness.setStoredValue(false);
  await harness.flush();
  assert.equal(harness.hasActiveClass(), false);

  harness.setStoredValue(true);
  await harness.flush();
  assert.equal(harness.hasActiveClass(), true);

  const invalid = await harness.dispatchMessage({ type: 'ytw:set-enabled', enabled: 'no' });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.error, 'invalid-enabled');

  const unknown = await harness.dispatchMessage({ type: 'ytw:unknown' });
  assert.equal(unknown, undefined);

  const foreign = await harness.dispatchMessage({ type: 'ytw:get-state' }, { id: 'other' });
  assert.equal(foreign, undefined);
});
