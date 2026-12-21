/*
 * YouTube Window Player - popup UI
 * Based on "Resize YT To Window Size" by Chris H (Zren / Shade), MIT licensed.
 */
(function () {
  'use strict';

  const api = globalThis.browser || globalThis.chrome;
  const lib = globalThis.YTW;
  if (!api || !lib) return;
  const MESSAGE = lib.MESSAGE;

  const enabledInput = document.getElementById('enabled');
  const statusDot = document.getElementById('status-dot');
  const statusText = document.getElementById('status-text');
  const statusDetail = document.getElementById('status-detail');
  const reloadButton = document.getElementById('reload');
  const versionLabel = document.getElementById('version');
  const shortcutLabel = document.getElementById('shortcut');

  // Every GET_STATE request gets an increasing id. Responses older than the
  // most recently rendered id are dropped, and starting a toggle or reload
  // invalidates everything already in flight so a slow pre-toggle refresh can
  // never undo the switch while the popup is open.
  let refreshRequestId = 0;
  let minimumRenderId = 0;
  let periodicInFlight = false;
  let toggleInFlight = false;
  let reloadInFlight = false;
  let pollTimer = 0;

  function setStatus(tone, text, detail, showReload) {
    if (statusDot.dataset.status !== tone) statusDot.dataset.status = tone;
    if (statusText.textContent !== text) statusText.textContent = text;
    if (statusDetail.textContent !== detail) statusDetail.textContent = detail;
    if (reloadButton.hidden === showReload) reloadButton.hidden = !showReload;
    if (showReload && reloadButton.textContent !== 'Reload this tab') {
      reloadButton.textContent = 'Reload this tab';
    }
  }

  function setToggle(value) {
    enabledInput.checked = value === true;
  }

  async function sendMessage(message) {
    return api.runtime.sendMessage(message);
  }

  function renderDisabled() {
    setStatus(
      'gray',
      'Disabled',
      'Turn it on to make YouTube videos fill the window.',
      false
    );
  }

  function renderResponse(response) {
    if (!response || response.ok !== true) {
      if (response && response.error === 'storage-unavailable') {
        setStatus(
          'error',
          'Could not read setting',
          'Extension storage is unavailable right now. Try again in a moment.',
          false
        );
        return;
      }
      setStatus(
        'error',
        'Connection problem',
        'Close and reopen the popup. If it persists, reload the extension.',
        false
      );
      return;
    }

    setToggle(response.enabled);

    if (!response.enabled) {
      renderDisabled();
      return;
    }

    if (!response.supported) {
      if (response.unsupportedPage) {
        setStatus(
          'gray',
          'Unsupported page',
          'Open a video on www.youtube.com. YouTube Music and the mobile site are not supported.',
          false
        );
      } else {
        setStatus(
          'gray',
          'Not on YouTube',
          'Open a YouTube video, then click the extension icon.',
          false
        );
      }
      return;
    }

    if (response.needsReload || !response.state) {
      setStatus(
        'pending',
        'Reload needed',
        'Reload this YouTube tab so the extension can connect.',
        true
      );
      return;
    }

    const state = response.state;
    switch (state.reason) {
      case 'active':
        setStatus('active', 'Active', 'The video is filling this window.', false);
        break;
      case 'fullscreen':
        setStatus('fullscreen', 'Fullscreen', 'YouTube fullscreen is active.', false);
        break;
      case 'starting':
        if (!state.loaded) {
          setStatus(
            'pending',
            'Starting...',
            'Waiting for the extension to read your setting.',
            false
          );
        } else {
          setStatus('pending', 'Starting...', 'Waiting for the YouTube player.', false);
        }
        break;
      case 'not-watch':
        setStatus('ready', 'Ready', 'Open a video to fill the window.', false);
        break;
      case 'unavailable':
        setStatus(
          'unavailable',
          'Video unavailable',
          'Full-window mode will apply to the next playable video.',
          false
        );
        break;
      case 'misapplied':
        setStatus(
          'misapplied',
          'Not applied',
          'YouTube did not accept the size change. Reload the tab and try again.',
          true
        );
        break;
      case 'disabled':
        renderDisabled();
        break;
      default:
        setStatus(
          'pending',
          'Checking...',
          'Waiting for the page to report its state.',
          false
        );
        break;
    }
  }

  function renderError() {
    setStatus(
      'error',
      'Connection problem',
      'The extension background service is not responding. Reopen the popup.',
      false
    );
  }

  async function refresh() {
    const requestId = ++refreshRequestId;
    try {
      const response = await sendMessage({ type: MESSAGE.GET_STATE });
      if (requestId < minimumRenderId) return;
      minimumRenderId = requestId;
      renderResponse(response);
    } catch (_) {
      if (requestId < minimumRenderId) return;
      minimumRenderId = requestId;
      renderError();
    }
  }

  function invalidatePendingRefreshes() {
    minimumRenderId = ++refreshRequestId;
  }

  function periodicRefresh() {
    // A toggle or reload owns the UI until it settles; polling mid-flight would
    // render the pre-action state and make the switch or button flicker.
    if (periodicInFlight || toggleInFlight || reloadInFlight) return;
    periodicInFlight = true;
    refresh().finally(function () {
      periodicInFlight = false;
    });
  }

  function renderShortcut(shortcut) {
    shortcutLabel.textContent = '';
    const trimmed = typeof shortcut === 'string' ? shortcut.trim() : '';
    if (!trimmed) {
      shortcutLabel.textContent = 'Toggle: no shortcut set';
      return;
    }
    shortcutLabel.appendChild(document.createTextNode('Toggle: '));
    trimmed
      .split('+')
      .filter(Boolean)
      .forEach(function (part, index) {
        if (index > 0) shortcutLabel.appendChild(document.createTextNode('+'));
        const kbd = document.createElement('kbd');
        kbd.textContent = part;
        shortcutLabel.appendChild(kbd);
      });
  }

  function loadShortcut() {
    function apply(commands) {
      if (!Array.isArray(commands)) return;
      const command = commands.find(function (item) {
        return item && item.name === 'toggle-player';
      });
      renderShortcut(command && command.shortcut);
    }
    try {
      const result = api.commands.getAll();
      if (result && typeof result.then === 'function') {
        result.then(apply, function () {});
        return;
      }
      api.commands.getAll(function (commands) {
        if (api.runtime.lastError) return;
        apply(commands);
      });
    } catch (_) {
      // Keep the default hint from the markup.
    }
  }

  enabledInput.addEventListener('change', async function () {
    if (toggleInFlight) return;
    toggleInFlight = true;
    enabledInput.disabled = true;
    const desired = enabledInput.checked;
    invalidatePendingRefreshes();

    try {
      const response = await sendMessage({
        type: MESSAGE.SET_ENABLED,
        enabled: desired
      });
      if (!response || response.ok !== true) throw new Error('save-failed');
      setToggle(response.enabled);
      await refresh();
    } catch (_) {
      setToggle(!desired);
      setStatus(
        'error',
        'Could not save',
        'The setting was not changed. Try again.',
        false
      );
    } finally {
      enabledInput.disabled = false;
      toggleInFlight = false;
    }
  });

  reloadButton.addEventListener('click', async function () {
    reloadButton.disabled = true;
    reloadButton.textContent = 'Reloading...';
    reloadInFlight = true;
    invalidatePendingRefreshes();
    try {
      const response = await sendMessage({ type: MESSAGE.RELOAD_TAB });
      if (!response || response.ok !== true) throw new Error('reload-failed');
      reloadButton.textContent = 'Reload this tab';
      window.setTimeout(function () {
        window.close();
      }, 300);
      // If the popup could not close (for example when opened outside the
      // toolbar), do not leave the button permanently disabled.
      window.setTimeout(function () {
        reloadInFlight = false;
        reloadButton.disabled = false;
      }, 1500);
    } catch (_) {
      reloadInFlight = false;
      reloadButton.disabled = false;
      reloadButton.textContent = 'Reload this tab';
      setStatus(
        'error',
        'Could not reload',
        'Reload the tab manually, then try again.',
        false
      );
    }
  });

  try {
    versionLabel.textContent = 'v' + api.runtime.getManifest().version;
  } catch (_) {
    versionLabel.textContent = '';
  }

  loadShortcut();
  refresh();
  pollTimer = window.setInterval(periodicRefresh, 1000);
  window.addEventListener('pagehide', function () {
    window.clearInterval(pollTimer);
  });
})();
