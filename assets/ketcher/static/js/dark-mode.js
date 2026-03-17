(function () {
  // Standalone Ketcher theme toggle (legacy key).
  var STORAGE_KEY = 'ketcherTheme';
  // Molecular Designer UI theme key. When Ketcher is embedded in the app (iframe),
  // this key becomes the source of truth and Ketcher's own toggle is disabled.
  var HOST_STORAGE_KEY = 'moldes.theme';
  var CLASS_NAME = 'dark-mode';

  function isEmbedded() {
    try {
      return window.self !== window.top;
    } catch (e) {
      // If cross-origin access is blocked, assume we're embedded.
      return true;
    }
  }

  function normalizeMode(value) {
    if (value === 'dark' || value === 'light') return value;
    return null;
  }

  function safeGetStorage(key) {
    try {
      return window.localStorage.getItem(key);
    } catch (e) {
      return null;
    }
  }

  function getInitialMode() {
    // Embedded: follow the host app theme (Molecular Designer).
    if (isEmbedded()) {
      var hostStored = normalizeMode(safeGetStorage(HOST_STORAGE_KEY));
      if (hostStored) return hostStored;
    }

    // Standalone: use Ketcher-local setting (if present).
    var stored = normalizeMode(safeGetStorage(STORAGE_KEY));

    if (stored) return stored;

    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      return 'dark';
    }

    return 'light';
  }

  function applyMode(mode) {
    var root = document.documentElement;
    var isDark = mode === 'dark';

    if (root.classList) {
      root.classList.toggle(CLASS_NAME, isDark);
    } else {
      // IE11 fallback (not really needed for modern Ketcher, but harmless)
      var classes = root.className.split(/\s+/);
      var idx = classes.indexOf(CLASS_NAME);
      if (isDark && idx === -1) {
        classes.push(CLASS_NAME);
      } else if (!isDark && idx !== -1) {
        classes.splice(idx, 1);
      }
      root.className = classes.join(' ').trim();
    }
  }

  function persistMode(mode) {
    try {
      window.localStorage.setItem(STORAGE_KEY, mode);
    } catch (e) {
      // ignore
    }
  }

  function createToggleButton(initialMode) {
    // When embedded, the host app controls theme, so do not create a Ketcher toggle.
    if (isEmbedded()) {
      return;
    }

    var toolbar = document.querySelector('[data-testid="top-toolbar"]');
    if (!toolbar) {
      return;
    }

    // Prefer to place the toggle near the zoom selector on the right.
    var rightBlocks = toolbar.querySelectorAll('.css-6qnjre');
    var rightBlock =
      rightBlocks && rightBlocks.length > 1
        ? rightBlocks[rightBlocks.length - 1]
        : toolbar;

    var targetContainer =
      rightBlock.querySelector('.css-cssveg') || rightBlock;

    var button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('data-testid', 'dark-mode-toggle');
    button.title =
      initialMode === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';

    // Reuse standard toolbar button styles where possible.
    button.className = 'css-173yjn8';

    var label = document.createElement('span');
    label.textContent = initialMode === 'dark' ? 'Light' : 'Dark';
    button.appendChild(label);

    var currentMode = initialMode;

    function updateLabel() {
      button.title =
        currentMode === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
      label.textContent = currentMode === 'dark' ? 'Light' : 'Dark';
    }

    button.addEventListener('click', function () {
      currentMode = currentMode === 'dark' ? 'light' : 'dark';
      applyMode(currentMode);
      persistMode(currentMode);
      updateLabel();
    });

    targetContainer.appendChild(button);
  }

  function init() {
    var mode = getInitialMode();
    applyMode(mode);

    // Embedded: keep in sync with the host UI theme via localStorage events.
    if (isEmbedded() && window.addEventListener) {
      window.addEventListener('storage', function (e) {
        try {
          if (!e || e.key !== HOST_STORAGE_KEY) return;
          var next = normalizeMode(e.newValue);
          if (!next) return;
          applyMode(next);
        } catch (_e) {
          // ignore
        }
      });
      return;
    }

    // Standalone: React may mount after DOMContentLoaded; wait until the toolbar exists.
    var attempts = 40;
    (function waitForToolbar() {
      if (document.querySelector('[data-testid="top-toolbar"]')) {
        createToggleButton(mode);
        return;
      }
      if (attempts-- > 0) {
        setTimeout(waitForToolbar, 250);
      }
    })();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
