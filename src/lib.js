/*
 * YouTube Window Player - shared constants and pure helpers
 * Based on "Resize YT To Window Size" by Chris H (Zren / Shade), MIT licensed.
 *
 * Loaded before background.js, content.js, and popup.js. Has no side effects
 * beyond exposing the frozen YTW namespace (and module.exports under Node, so
 * the unit tests can exercise the helpers directly).
 */
(function (root) {
  'use strict';

  const STORAGE_KEY = 'enabled';
  const DEFAULT_ENABLED = true;

  const MESSAGE = Object.freeze({
    GET_STATE: 'ytw:get-state',
    SET_ENABLED: 'ytw:set-enabled',
    RELOAD_TAB: 'ytw:reload-tab',
    STATE: 'ytw:state'
  });

  // Host permissions and tab tracking cover every YouTube host so the popup can
  // recognize YouTube Music / mobile tabs and report them as unsupported. The
  // content script and activation logic only target the desktop site.
  const YOUTUBE_URL_PATTERNS = Object.freeze([
    'https://youtube.com/*',
    'https://*.youtube.com/*'
  ]);
  const DESKTOP_HOSTS = Object.freeze(['youtube.com', 'www.youtube.com']);
  const DESKTOP_URL_PATTERNS = Object.freeze([
    'https://youtube.com/*',
    'https://www.youtube.com/*'
  ]);

  const ALLOWED_REASONS = Object.freeze([
    'active',
    'disabled',
    'fullscreen',
    'misapplied',
    'not-watch',
    'starting',
    'unavailable'
  ]);
  const REASON_SET = new Set(ALLOWED_REASONS);

  function isYouTubeHost(hostname) {
    return hostname === 'youtube.com' || hostname.endsWith('.youtube.com');
  }

  function isDesktopYouTubeHost(hostname) {
    return DESKTOP_HOSTS.includes(hostname);
  }

  function parseUrl(rawUrl) {
    if (typeof rawUrl !== 'string') return null;
    try {
      return new URL(rawUrl);
    } catch (_) {
      return null;
    }
  }

  function isYouTubeUrl(rawUrl) {
    const url = parseUrl(rawUrl);
    return !!url && url.protocol === 'https:' && isYouTubeHost(url.hostname);
  }

  function isDesktopYouTubeUrl(rawUrl) {
    const url = parseUrl(rawUrl);
    return !!url && url.protocol === 'https:' && isDesktopYouTubeHost(url.hostname);
  }

  function isWatchUrl(rawUrl) {
    const url = parseUrl(rawUrl);
    if (!url || url.protocol !== 'https:') return false;
    if (!isDesktopYouTubeHost(url.hostname)) return false;
    if (url.pathname === '/watch') return url.searchParams.has('v');
    if (/^\/live\/[^/]+\/?$/.test(url.pathname)) return true;
    if (/^\/(?:channel|c|user)\/[^/]+\/live\/?$/.test(url.pathname)) return true;
    return false;
  }

  // The full-window class is only applied when every one of these holds. In
  // particular, pages without YouTube's desktop watch layout (YouTube Music,
  // the mobile site, or a future redesign) must never get the body offset.
  function shouldApplyMode(flags) {
    if (!flags || typeof flags !== 'object') return false;
    return !!(
      flags.preferenceLoaded &&
      flags.enabled &&
      flags.watch &&
      !flags.unavailable &&
      !flags.fullscreen &&
      flags.hasLayout
    );
  }

  function normalizeState(rawState) {
    if (!rawState || typeof rawState !== 'object' || Array.isArray(rawState)) return null;
    return {
      enabled: rawState.enabled === true,
      loaded: rawState.loaded === true,
      watch: rawState.watch === true,
      player: rawState.player === true,
      applied: rawState.applied === true,
      active: rawState.active === true,
      unavailable: rawState.unavailable === true,
      fullscreen: rawState.fullscreen === true,
      reason: REASON_SET.has(rawState.reason) ? rawState.reason : 'starting'
    };
  }

  const api = Object.freeze({
    STORAGE_KEY,
    DEFAULT_ENABLED,
    MESSAGE,
    YOUTUBE_URL_PATTERNS,
    DESKTOP_HOSTS,
    DESKTOP_URL_PATTERNS,
    ALLOWED_REASONS,
    isYouTubeHost,
    isDesktopYouTubeHost,
    isYouTubeUrl,
    isDesktopYouTubeUrl,
    isWatchUrl,
    shouldApplyMode,
    normalizeState
  });

  root.YTW = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
