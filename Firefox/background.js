/*
 * YouTube Window Player - background service worker / event page
 * Based on "Resize YT To Window Size" by Chris H (Zren / Shade), MIT licensed.
 */
(function () {
  'use strict';

  // Chromium loads lib.js with importScripts(); Firefox lists it before this
  // file in the manifest background scripts.
  if (typeof globalThis.YTW === 'undefined' && typeof importScripts === 'function') {
    importScripts('lib.js');
  }

  const lib = globalThis.YTW;
  const api = globalThis.browser || globalThis.chrome;
  if (!lib || !api || !api.runtime || !api.storage) return;

  const STORAGE_KEY = lib.STORAGE_KEY;
  const DEFAULT_ENABLED = lib.DEFAULT_ENABLED;
  const MESSAGE = lib.MESSAGE;
  const YOUTUBE_PATTERNS = lib.YOUTUBE_URL_PATTERNS;
  const isYouTubeUrl = lib.isYouTubeUrl;
  const isDesktopYouTubeUrl = lib.isDesktopYouTubeUrl;
  const normalizeState = lib.normalizeState;
  const SEND_TIMEOUT_MS = 1500;

  const BADGE = Object.freeze({
    active: { text: 'ON', color: '#1a7f37' },
    fullscreen: { text: 'ON', color: '#1a7f37' },
    starting: { text: 'ON', color: '#9a6700' },
    misapplied: { text: '!', color: '#9a6700' },
    unavailable: { text: '!', color: '#6e7781' },
    disabled: { text: 'OFF', color: '#6e7781' },
    'not-watch': { text: '', color: '#6e7781' }
  });

  function isOurSender(sender) {
    try {
      return !!sender && sender.id === api.runtime.id;
    } catch (_) {
      return false;
    }
  }

  async function readEnabled() {
    try {
      const values = await api.storage.local.get({ [STORAGE_KEY]: DEFAULT_ENABLED });
      if (!values || typeof values[STORAGE_KEY] !== 'boolean') return null;
      return values[STORAGE_KEY];
    } catch (_) {
      // Never guess the preference: the popup can report the problem and the
      // shortcut must not flip the wrong baseline. Callers retry on the next
      // request instead of acting on a default.
      return null;
    }
  }

  async function writeEnabled(enabled) {
    if (typeof enabled !== 'boolean') throw new TypeError('enabled must be a boolean');
    await api.storage.local.set({ [STORAGE_KEY]: enabled });
  }

  async function ensureDefaultSetting() {
    try {
      const values = await api.storage.local.get(STORAGE_KEY);
      if (typeof values[STORAGE_KEY] !== 'boolean') await writeEnabled(DEFAULT_ENABLED);
    } catch (_) {
      // Keep the built-in default if storage is unavailable.
    }
  }

  // Never wait indefinitely for an unresponsive tab: the global toggle must
  // still resolve for the popup and the other tabs.
  async function sendToTab(tabId, message) {
    if (typeof tabId !== 'number') return null;
    let timer = 0;
    try {
      return await Promise.race([
        api.tabs.sendMessage(tabId, message),
        new Promise(function (resolve) {
          timer = setTimeout(function () {
            resolve(null);
          }, SEND_TIMEOUT_MS);
        })
      ]);
    } catch (_) {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function updateBadge(tabId, state) {
    if (typeof tabId !== 'number') return;
    if (!state) {
      await clearBadge(tabId);
      return;
    }
    const badge = BADGE[state.reason] || BADGE.starting;
    let title = 'YouTube Window Player';
    if (state.reason === 'active') title += ' - Active';
    else if (state.reason === 'fullscreen') title += ' - Fullscreen';
    else if (state.reason === 'starting') title += ' - Starting';
    else if (state.reason === 'misapplied') title += ' - Layout not applied';
    else if (state.reason === 'unavailable') title += ' - Video unavailable';
    else if (state.reason === 'disabled') title += ' - Disabled';
    else if (state.reason === 'not-watch') title += ' - Ready';

    try {
      await api.action.setBadgeText({ tabId, text: badge.text });
      await api.action.setBadgeBackgroundColor({ tabId, color: badge.color });
      await api.action.setTitle({ tabId, title });
    } catch (_) {
      // The tab may have been closed while the state was being applied.
    }
  }

  async function clearBadge(tabId) {
    try {
      await api.action.setBadgeText({ tabId, text: '' });
      await api.action.setTitle({ tabId, title: 'YouTube Window Player' });
    } catch (_) {
      // Ignore a tab that no longer exists.
    }
  }

  async function getActiveTab() {
    try {
      const tabs = await api.tabs.query({ active: true, lastFocusedWindow: true });
      return tabs && tabs[0] ? tabs[0] : null;
    } catch (_) {
      return null;
    }
  }

  async function getTrackedTabs() {
    try {
      return await api.tabs.query({ url: YOUTUBE_PATTERNS });
    } catch (_) {
      return [];
    }
  }

  async function setEnabledEverywhere(enabled) {
    // If storage cannot be written, fail before touching any tab so the popup
    // can report that nothing changed.
    await writeEnabled(enabled);
    const tabs = await getTrackedTabs();
    await Promise.all(
      tabs.map(async function (tab) {
        const response = await sendToTab(tab.id, {
          type: MESSAGE.SET_ENABLED,
          enabled
        });
        if (response && response.ok) {
          await updateBadge(tab.id, normalizeState(response.state));
        }
      })
    );
    return enabled;
  }

  async function buildPopupState() {
    const enabled = await readEnabled();
    if (enabled === null) {
      return { ok: false, error: 'storage-unavailable' };
    }
    const tab = await getActiveTab();

    if (!tab || !isYouTubeUrl(tab.url)) {
      return {
        ok: true,
        supported: false,
        unsupportedPage: false,
        enabled,
        state: null,
        needsReload: false
      };
    }
    if (!isDesktopYouTubeUrl(tab.url)) {
      return {
        ok: true,
        supported: false,
        unsupportedPage: true,
        enabled,
        state: null,
        needsReload: false
      };
    }

    const response = await sendToTab(tab.id, { type: MESSAGE.GET_STATE });
    let state = normalizeState(response && response.state);
    if (!state) {
      return { ok: true, supported: true, enabled, state: null, needsReload: true };
    }
    if (!state.loaded || state.enabled !== enabled) {
      // The tab missed an update, its initial storage read failed, or it is
      // still starting up; push the stored preference so the tab and the popup
      // agree again.
      const fixed = await sendToTab(tab.id, { type: MESSAGE.SET_ENABLED, enabled });
      const fixedState = normalizeState(fixed && fixed.state);
      if (fixedState) state = fixedState;
    }
    return { ok: true, supported: true, enabled, state, needsReload: false };
  }

  async function handleControlMessage(message, sender) {
    // Messages from content scripts carry sender.tab. Only extension pages
    // (the popup) may change settings or reload tabs.
    if (sender.tab) return { ok: false, error: 'not-allowed' };
    if (!message || typeof message !== 'object') return { ok: false, error: 'invalid-message' };

    if (message.type === MESSAGE.GET_STATE) {
      return buildPopupState();
    }

    if (message.type === MESSAGE.SET_ENABLED) {
      if (typeof message.enabled !== 'boolean') {
        return { ok: false, error: 'invalid-enabled' };
      }
      const enabled = await setEnabledEverywhere(message.enabled);
      return { ok: true, enabled };
    }

    if (message.type === MESSAGE.RELOAD_TAB) {
      const tab = await getActiveTab();
      if (!tab || typeof tab.id !== 'number' || !isDesktopYouTubeUrl(tab.url)) {
        return { ok: false, error: 'not-youtube' };
      }
      await api.tabs.reload(tab.id);
      return { ok: true };
    }

    return { ok: false, error: 'unknown-message' };
  }

  api.runtime.onMessage.addListener(function (message, sender, sendResponse) {
    if (!isOurSender(sender)) {
      sendResponse({ ok: false, error: 'unauthorized' });
      return false;
    }

    if (message && message.type === MESSAGE.STATE) {
      const tabId = sender.tab && sender.tab.id;
      const senderUrl = sender.tab && (sender.tab.url || sender.url);
      if (!sender.tab || !isYouTubeUrl(senderUrl)) return false;
      const state = normalizeState(message.state);
      if (state) updateBadge(tabId, state);
      return false;
    }

    handleControlMessage(message, sender).then(
      function (response) {
        sendResponse(response);
      },
      function () {
        sendResponse({ ok: false, error: 'internal-error' });
      }
    );
    return true;
  });

  api.commands.onCommand.addListener(function (command) {
    if (command !== 'toggle-player') return;
    // The setting is global and the popup can toggle it from any tab, so the
    // keyboard shortcut works from any tab too.
    (async function () {
      const current = await readEnabled();
      // Never toggle blind when the stored preference could not be read.
      if (current === null) return;
      await setEnabledEverywhere(!current);
    })().catch(function () {
      // A command must never produce an unhandled rejection.
    });
  });

  api.tabs.onActivated.addListener(function (activeInfo) {
    (async function () {
      const response = await sendToTab(activeInfo.tabId, { type: MESSAGE.GET_STATE });
      const state = normalizeState(response && response.state);
      if (state) await updateBadge(activeInfo.tabId, state);
      else await clearBadge(activeInfo.tabId);
    })().catch(function () {});
  });

  api.tabs.onUpdated.addListener(function (tabId, changeInfo) {
    if (!changeInfo || !changeInfo.url) return;
    // The content script reports the new state after navigation; remove stale
    // status immediately so the toolbar never shows an old ON badge.
    clearBadge(tabId);
  });

  async function refreshAllBadges() {
    const tabs = await getTrackedTabs();
    await Promise.all(
      tabs.map(async function (tab) {
        const response = await sendToTab(tab.id, { type: MESSAGE.GET_STATE });
        const state = normalizeState(response && response.state);
        if (state) await updateBadge(tab.id, state);
        else await clearBadge(tab.id);
      })
    );
  }

  api.runtime.onInstalled.addListener(function () {
    ensureDefaultSetting()
      .then(refreshAllBadges)
      .catch(function () {});
  });

  api.runtime.onStartup.addListener(function () {
    refreshAllBadges().catch(function () {});
  });
})();
