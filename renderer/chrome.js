'use strict';

(function initWindowChrome() {
  const api = window.paperReader && window.paperReader.window;
  const closeButton = document.getElementById('window-close');
  const minimizeButton = document.getElementById('window-minimize');
  const maximizeButton = document.getElementById('window-maximize');
  const titlebar = document.getElementById('titlebar');

  const setFocused = (focused) => {
    document.body.classList.toggle('window-focused', focused);
  };

  const setMaximized = (maximized) => {
    document.body.classList.toggle('window-maximized', Boolean(maximized));
    if (maximizeButton) {
      maximizeButton.setAttribute('aria-label', maximized ? 'Restore' : 'Zoom');
    }
  };

  setFocused(document.hasFocus());
  window.addEventListener('focus', () => setFocused(true));
  window.addEventListener('blur', () => setFocused(false));

  if (!api) {
    return;
  }

  closeButton?.addEventListener('click', () => {
    api.close();
  });

  minimizeButton?.addEventListener('click', () => {
    api.minimize();
  });

  maximizeButton?.addEventListener('click', () => {
    api.toggleMaximize().then(setMaximized);
  });

  titlebar?.addEventListener('dblclick', (event) => {
    if (event.target.closest('.traffic-lights')) {
      return;
    }
    api.toggleMaximize().then(setMaximized);
  });

  api.isMaximized().then(setMaximized);
  api.onMaximizeChange(setMaximized);
})();
