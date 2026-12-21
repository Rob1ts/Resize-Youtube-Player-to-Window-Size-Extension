'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const lib = require('../src/lib.js');

test('isWatchUrl accepts desktop YouTube watch and live URLs', () => {
  const accepted = [
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://www.youtube.com/watch?v=abc&list=PL123&t=42s',
    'https://youtube.com/watch?v=abc',
    'https://www.youtube.com/live/abc123',
    'https://www.youtube.com/live/abc123/',
    'https://www.youtube.com/channel/UC123/live',
    'https://www.youtube.com/c/SomeName/live/',
    'https://www.youtube.com/user/SomeName/live'
  ];
  for (const url of accepted) {
    assert.equal(lib.isWatchUrl(url), true, url);
  }
});

test('isWatchUrl rejects non-desktop, non-watch, and malformed URLs', () => {
  const rejected = [
    'https://music.youtube.com/watch?v=abc',
    'https://m.youtube.com/watch?v=abc',
    'https://studio.youtube.com/watch?v=abc',
    'https://www.youtube.com/shorts/abc',
    'https://www.youtube.com/',
    'https://www.youtube.com/watch',
    'https://www.youtube.com/watch?list=PL123',
    'https://www.youtube.com/embed/abc',
    'https://www.youtube.com/watch/extra?v=abc',
    'https://www.youtube.com/live/',
    'https://www.youtube.com/live/abc/extra',
    'http://www.youtube.com/watch?v=abc',
    'https://www.youtube.com.evil.example/watch?v=abc',
    'https://evil.example/www.youtube.com/watch?v=abc',
    'not a url',
    '',
    null,
    undefined,
    42,
    {}
  ];
  for (const url of rejected) {
    assert.equal(lib.isWatchUrl(url), false, String(url));
  }
});

test('YouTube versus desktop YouTube URL classification', () => {
  assert.equal(lib.isYouTubeUrl('https://music.youtube.com/watch?v=abc'), true);
  assert.equal(lib.isDesktopYouTubeUrl('https://music.youtube.com/watch?v=abc'), false);

  assert.equal(lib.isYouTubeUrl('https://m.youtube.com/watch?v=abc'), true);
  assert.equal(lib.isDesktopYouTubeUrl('https://m.youtube.com/watch?v=abc'), false);

  assert.equal(lib.isYouTubeUrl('https://www.youtube.com/watch?v=abc'), true);
  assert.equal(lib.isDesktopYouTubeUrl('https://www.youtube.com/watch?v=abc'), true);

  assert.equal(lib.isYouTubeUrl('https://youtube.com/'), true);
  assert.equal(lib.isDesktopYouTubeUrl('https://youtube.com/'), true);

  assert.equal(lib.isYouTubeUrl('http://www.youtube.com/'), false);
  assert.equal(lib.isYouTubeUrl('https://notyoutube.com/'), false);
  assert.equal(lib.isYouTubeUrl('https://youtube.com.evil.example/'), false);
  assert.equal(lib.isYouTubeUrl(undefined), false);
  assert.equal(lib.isDesktopYouTubeUrl(null), false);

  assert.equal(lib.isYouTubeHost('youtube.com'), true);
  assert.equal(lib.isYouTubeHost('www.youtube.com'), true);
  assert.equal(lib.isYouTubeHost('notyoutube.com'), false);
  assert.equal(lib.isDesktopYouTubeHost('www.youtube.com'), true);
  assert.equal(lib.isDesktopYouTubeHost('music.youtube.com'), false);
});

test('shouldApplyMode requires every activation condition', () => {
  const ready = {
    preferenceLoaded: true,
    enabled: true,
    watch: true,
    unavailable: false,
    fullscreen: false,
    hasLayout: true
  };
  assert.equal(lib.shouldApplyMode(ready), true);

  const blockers = [
    ['preferenceLoaded', false],
    ['enabled', false],
    ['watch', false],
    ['unavailable', true],
    ['fullscreen', true],
    ['hasLayout', false]
  ];
  for (const [key, value] of blockers) {
    assert.equal(lib.shouldApplyMode({ ...ready, [key]: value }), false, key);
  }
  assert.equal(lib.shouldApplyMode(null), false);
  assert.equal(lib.shouldApplyMode(undefined), false);
  assert.equal(lib.shouldApplyMode(true), false);
});

test('normalizeState sanitizes untrusted state payloads', () => {
  assert.equal(lib.normalizeState(null), null);
  assert.equal(lib.normalizeState(undefined), null);
  assert.equal(lib.normalizeState('active'), null);
  assert.equal(lib.normalizeState([]), null);

  assert.deepEqual(lib.normalizeState({}), {
    enabled: false,
    loaded: false,
    watch: false,
    player: false,
    applied: false,
    active: false,
    unavailable: false,
    fullscreen: false,
    reason: 'starting'
  });

  assert.deepEqual(
    lib.normalizeState({
      enabled: 'true',
      loaded: true,
      watch: 1,
      player: true,
      applied: true,
      active: true,
      unavailable: false,
      fullscreen: false,
      reason: 'active',
      injected: 'ignored'
    }),
    {
      enabled: false,
      loaded: true,
      watch: false,
      player: true,
      applied: true,
      active: true,
      unavailable: false,
      fullscreen: false,
      reason: 'active'
    }
  );
  assert.equal(lib.normalizeState({ loaded: 'yes' }).loaded, false);

  for (const reason of lib.ALLOWED_REASONS) {
    assert.equal(lib.normalizeState({ reason }).reason, reason);
  }
  assert.equal(lib.normalizeState({ reason: 'made-up' }).reason, 'starting');
});

test('shared constants are stable and frozen', () => {
  assert.equal(lib.STORAGE_KEY, 'enabled');
  assert.equal(lib.DEFAULT_ENABLED, true);
  assert.equal(Object.isFrozen(lib.MESSAGE), true);
  assert.equal(Object.isFrozen(lib), true);
  assert.deepEqual(lib.DESKTOP_HOSTS, ['youtube.com', 'www.youtube.com']);
  assert.equal(lib.YOUTUBE_URL_PATTERNS.includes('https://*.youtube.com/*'), true);
  assert.equal(lib.DESKTOP_URL_PATTERNS.includes('https://*.youtube.com/*'), false);
});
