'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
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
