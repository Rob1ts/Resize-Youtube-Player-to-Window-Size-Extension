/*
 * YouTube Window Player - content script
 * Based on "Resize YT To Window Size" by Chris H (Zren / Shade), MIT licensed.
 */
(function () {
  'use strict';

  // Content scripts run in the top frame only (see the manifests). This guard
  // also makes the script harmless if it is ever injected twice.
  if (window.top !== window.self || window.__ytwWindowPlayerLoaded) return;
  window.__ytwWindowPlayerLoaded = true;

  const api = globalThis.browser || globalThis.chrome;
  if (!api || !api.runtime || !api.storage || !api.storage.local) return;

  const lib = globalThis.YTW;
  if (!lib) return;

  const ACTIVE_CLASS = 'ytw-active';
  const STORAGE_KEY = lib.STORAGE_KEY;
  const DEFAULT_ENABLED = lib.DEFAULT_ENABLED;
  const MESSAGE = lib.MESSAGE;
  const isWatchUrl = lib.isWatchUrl;
  const WATCH_LAYOUT_SELECTOR = 'ytd-watch-flexy, ytd-watch-grid';
  const READ_TIMEOUT_MS = 1500;
  const RETRY_DELAYS_MS = [500, 1000, 2000, 5000];
  const POLL_INTERVAL_MS = 2000;

  const root = document.documentElement;
  let enabled = DEFAULT_ENABLED;
  let preferenceLoaded = false;
  // Incremented whenever a newer preference arrives (message or storage event)
  // so a slow initial storage read can never overwrite a newer toggle.
  let prefRevision = 0;
  let started = false;
  let stopped = false;
  let lastReport = '';
  let scheduleTimer = 0;
  let pollTimer = 0;
  let retryTimer = 0;
  let retryAttempt = 0;
  let playerResizeObserver = null;
  let observedPlayer = null;
  let attrObserver = null;

  function getPlayer() {
    return document.getElementById('movie_player');
  }

  function getWatchLayout() {
    return document.querySelector(WATCH_LAYOUT_SELECTOR);
  }

  function isUnavailable() {
    // YouTube exposes player-unavailable on the watch element when the video
    // cannot be played. Wait for the player element as well so the temporary
    // skeleton on navigation is not mistaken for an error page.
    const watch = document.querySelector(
      'ytd-watch-flexy[player-unavailable], ytd-watch-grid[player-unavailable]'
    );
    return !!watch && !!getPlayer();
  }

  function isFullscreen() {
    if (document.fullscreenElement) return true;
    if (root.hasAttribute('fullscreen')) return true;
    return !!document.querySelector('ytd-watch-flexy[fullscreen], ytd-watch-grid[fullscreen]');
  }

  function playerFillsViewport(player) {
    if (!player) return false;
    const rect = player.getBoundingClientRect();
    const viewportWidth = document.documentElement.clientWidth;
    const viewportHeight = window.innerHeight;
    return (
      rect.width > 0 &&
      rect.height > 0 &&
      Math.abs(rect.width - viewportWidth) <= 2 &&
      Math.abs(rect.height - viewportHeight) <= 2
    );
  }

  function extensionIsAlive() {
    try {
      return !!(api && api.runtime && api.runtime.id);
    } catch (_) {
      return false;
    }
  }

  function observePlayer() {
    if (!playerResizeObserver) return;
    const player = getPlayer();
    if (player === observedPlayer) return;
    if (observedPlayer) playerResizeObserver.unobserve(observedPlayer);
    observedPlayer = player;
    if (player) playerResizeObserver.observe(player);
  }

  // Single source of truth for both the rendered class and the reported state.
  // `apply` controls whether the html class is updated; the class is only ever
  // added on a desktop watch page whose layout is present, never while a video
  // is unavailable or native fullscreen is active.
  function evaluate(apply) {
    const watch = isWatchUrl(window.location.href);
    const unavailable = watch && isUnavailable();
    const fullscreen = isFullscreen();
    const layout = !!getWatchLayout();
    const playerEl = getPlayer();
    const player = !!playerEl;

    const shouldApply = lib.shouldApplyMode({
      preferenceLoaded,
      enabled,
      watch,
      unavailable,
      fullscreen,
      hasLayout: layout
    });

    if (apply) {
      if (shouldApply) {
        if (!root.classList.contains(ACTIVE_CLASS)) root.classList.add(ACTIVE_CLASS);
      } else if (root.classList.contains(ACTIVE_CLASS)) {
        root.classList.remove(ACTIVE_CLASS);
      }
    }
    observePlayer();

    const applied = root.classList.contains(ACTIVE_CLASS);
    const active = applied && playerFillsViewport(playerEl);

    let reason;
    if (!preferenceLoaded) reason = 'starting';
    else if (!enabled) reason = 'disabled';
    else if (!watch) reason = 'not-watch';
    else if (unavailable) reason = 'unavailable';
    else if (fullscreen) reason = 'fullscreen';
    else if (active) reason = 'active';
    else if (!player) reason = 'starting';
    else reason = 'misapplied';

    return {
      enabled,
      loaded: preferenceLoaded,
      watch,
      player,
      applied,
      active,
      unavailable,
      fullscreen,
      reason
    };
  }

  function getState() {
    return evaluate(true);
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    started = false;
    if (scheduleTimer) {
      window.clearTimeout(scheduleTimer);
      scheduleTimer = 0;
    }
    if (pollTimer) {
      window.clearInterval(pollTimer);
      pollTimer = 0;
    }
    if (retryTimer) {
      window.clearTimeout(retryTimer);
      retryTimer = 0;
    }
    if (playerResizeObserver) {
      playerResizeObserver.disconnect();
      playerResizeObserver = null;
    }
    observedPlayer = null;
    if (attrObserver) {
      attrObserver.disconnect();
      attrObserver = null;
    }
    root.classList.remove(ACTIVE_CLASS);
  }

  function stateSignature(state) {
    // Build the signature from explicit keys so it cannot change if the
    // property order of getState() ever changes.
    return [
      state.enabled,
      state.loaded,
      state.watch,
      state.player,
      state.applied,
      state.active,
      state.unavailable,
      state.fullscreen,
      state.reason
    ].join('|');
  }

  function reportState(state, force) {
    if (stopped) return;
    const signature = stateSignature(state);
    if (!force && signature === lastReport) return;
    lastReport = signature;
    if (!extensionIsAlive()) {
      stop();
      return;
    }
    try {
      const result = api.runtime.sendMessage({ type: MESSAGE.STATE, state });
      if (result && typeof result.catch === 'function') result.catch(function () {});
    } catch (_) {
      if (!extensionIsAlive()) stop();
    }
  }

  function syncState(forceReport) {
    if (stopped) return;
    const state = getState();
    reportState(state, forceReport === true);
  }

  function scheduleSync() {
    if (stopped || scheduleTimer) return;
    scheduleTimer = window.setTimeout(function () {
      scheduleTimer = 0;
      syncState(false);
    }, 50);
  }

  // Resolves to the stored boolean, or null when storage could not be read in
  // time. A failed read must not silently enable the extension for a user who
  // turned it off, so callers retry instead of falling back to the default.
  function readEnabledOnce() {
    return new Promise(function (resolve) {
      let settled = false;
      const timeout = window.setTimeout(function () {
        finish(null);
      }, READ_TIMEOUT_MS);

      function toValue(values) {
        return values && typeof values[STORAGE_KEY] === 'boolean'
          ? values[STORAGE_KEY]
          : DEFAULT_ENABLED;
      }

      function finish(value) {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeout);
        resolve(value);
      }

      try {
        const result = api.storage.local.get({ [STORAGE_KEY]: DEFAULT_ENABLED });
        if (result && typeof result.then === 'function') {
          result.then(
            function (values) {
              finish(toValue(values));
            },
            function () {
              finish(null);
            }
          );
          return;
        }
        // Callback form, for older Chromium-based browsers.
        api.storage.local.get({ [STORAGE_KEY]: DEFAULT_ENABLED }, function (values) {
          if (api.runtime.lastError) {
            finish(null);
            return;
          }
          finish(toValue(values));
        });
      } catch (_) {
        finish(null);
      }
    });
  }

  function schedulePreferenceRetry() {
    if (stopped || retryTimer) return;
    const delay = RETRY_DELAYS_MS[Math.min(retryAttempt, RETRY_DELAYS_MS.length - 1)];
    retryAttempt += 1;
    retryTimer = window.setTimeout(function () {
      retryTimer = 0;
      loadPreference();
    }, delay);
  }

  function loadPreference() {
    if (stopped) return;
    const revision = prefRevision;
    readEnabledOnce().then(function (value) {
      if (stopped) return;
      // A newer SET_ENABLED message or storage event arrived while reading.
      if (prefRevision !== revision) return;
      if (value === null) {
        schedulePreferenceRetry();
        return;
      }
      retryAttempt = 0;
      preferenceLoaded = true;
      enabled = value;
      syncState(true);
    });
  }

  function applyPreference(value) {
    prefRevision += 1;
    preferenceLoaded = true;
    enabled = value;
    retryAttempt = 0;
    if (retryTimer) {
      window.clearTimeout(retryTimer);
      retryTimer = 0;
    }
    syncState(true);
  }

  function onMessage(message, sender, sendResponse) {
    // Only extension pages and the background worker may control this script.
    if (!sender || sender.id !== api.runtime.id) return false;
    if (!message || typeof message !== 'object') return false;

    if (message.type === MESSAGE.GET_STATE) {
      sendResponse({ ok: true, state: getState() });
      return false;
    }

    if (message.type === MESSAGE.SET_ENABLED) {
      if (typeof message.enabled !== 'boolean') {
        sendResponse({ ok: false, error: 'invalid-enabled' });
        return false;
      }
      applyPreference(message.enabled);
      sendResponse({ ok: true, state: getState() });
      return false;
    }

    return false;
  }

  function setupObservers() {
    if (typeof ResizeObserver === 'function') {
      playerResizeObserver = new ResizeObserver(scheduleSync);
    }
    if (typeof MutationObserver === 'function') {
      // Only fires for the attributes that affect activation (unavailable and
      // fullscreen markers), so it stays quiet on a normal playing page.
      attrObserver = new MutationObserver(scheduleSync);
      attrObserver.observe(root, {
        subtree: true,
        attributes: true,
        attributeFilter: ['fullscreen', 'player-unavailable']
      });
    }
  }

  function start() {
    if (started || stopped) return;
    started = true;

    try {
      api.runtime.onMessage.addListener(onMessage);
    } catch (_) {
      return;
    }

    try {
      api.storage.onChanged.addListener(function (changes, areaName) {
        if (areaName !== 'local') return;
        const change = changes && changes[STORAGE_KEY];
        if (change && typeof change.newValue === 'boolean') {
          applyPreference(change.newValue);
        }
      });
    } catch (_) {
      // Storage events are an optimization; messages still keep this in sync.
    }

    setupObservers();
    loadPreference();

    pollTimer = window.setInterval(function () {
      if (!extensionIsAlive()) {
        stop();
        return;
      }
      // A hidden tab is already synced on visibilitychange; skip the work.
      if (document.hidden) return;
      syncState(false);
    }, POLL_INTERVAL_MS);

    window.addEventListener('resize', scheduleSync, { passive: true });
    window.addEventListener('popstate', scheduleSync);
    window.addEventListener('hashchange', scheduleSync);
    window.addEventListener('pageshow', scheduleSync);
    document.addEventListener('yt-navigate-start', scheduleSync);
    document.addEventListener('yt-navigate-finish', scheduleSync);
    document.addEventListener('yt-page-data-updated', scheduleSync);
    document.addEventListener('fullscreenchange', scheduleSync);
    document.addEventListener('visibilitychange', scheduleSync);
  }

  start();
})();
