/* Yours — PWA bootstrap
   ------------------------------------------------------------
   Registers the service worker and wires up the shared
   "installed?" helpers used by index.html (install gate) and
   install.html (install page).

   Exposes:
   - window.YoursPWA.isInstalled()  -> true when running as the
     installed app (standalone display mode or iOS standalone).
   - window.YoursPWA.onInstallPrompt(cb) -> fires cb with the
     captured beforeinstallprompt event (Android/Chrome).
*/
(function () {
  'use strict';

  // Ensure solid black device status bar across all app pages (Android & iOS).
  // Light pages (e.g. install.html) keep their own light canvas instead.
  try {
    var head = document.head || document.getElementsByTagName('head')[0];
    var colorSchemeMeta = head ? head.querySelector('meta[name="color-scheme"]') : null;
    var isLightPage = !!(colorSchemeMeta && /light/i.test(String(colorSchemeMeta.content || '')));
    if (head) {
      var themeMeta = head.querySelector('meta[name="theme-color"]');
      if (!themeMeta) {
        themeMeta = document.createElement('meta');
        themeMeta.name = 'theme-color';
        head.appendChild(themeMeta);
      }
      themeMeta.content = isLightPage ? '#faf8f7' : '#000000';
      var appleMeta = head.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
      if (!appleMeta) {
        appleMeta = document.createElement('meta');
        appleMeta.name = 'apple-mobile-web-app-status-bar-style';
        head.appendChild(appleMeta);
      }
      appleMeta.content = isLightPage ? 'default' : 'black';
    }
    if (!isLightPage) {
      document.documentElement.style.backgroundColor = '#000000';
    }
  } catch (e) {}

  function isInstalled() {
    if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true;
    if (window.matchMedia) {
      try {
        var ios = window.matchMedia('(display-mode: fullscreen)').matches ||
                  window.matchMedia('(display-mode: minimal-ui)').matches;
        if (ios) return true;
      } catch (e) { /* ignore */ }
    }
    if (navigator.standalone === true) return true; // iOS Safari
    return false;
  }

  // Show launch splash screen once per standalone app session.
  try {
    if (isInstalled() && !sessionStorage.getItem('yours_splash_shown')) {
      sessionStorage.setItem('yours_splash_shown', '1');
      var splash = document.createElement('div');
      splash.id = 'yours-pwa-splash';
      splash.setAttribute('aria-hidden', 'true');
      splash.style.cssText = [
        'position:fixed',
        'inset:0',
        'z-index:2147483647',
        'display:flex',
        'align-items:center',
        'justify-content:center',
        'background-color:#ffffff',
        'background-image:linear-gradient(177deg,#F02A53 0%,#F02A53 16%,rgba(240,42,83,0.6) 36%,rgba(255,255,255,0.92) 50%,#ffffff 55%,#ffffff 100%)',
        'transition:opacity 0.35s ease',
        'pointer-events:none'
      ].join(';');
      var img = document.createElement('img');
      img.src = 'icons/new-icon2.png';
      img.alt = 'Yours';
      img.style.cssText = 'width:112px;height:112px;border-radius:26px;object-fit:cover;box-shadow:0 12px 32px rgba(240,42,83,0.18);';
      splash.appendChild(img);
      var mount = function () {
        if (!document.body) return;
        if (!document.getElementById('yours-pwa-splash')) {
          document.body.appendChild(splash);
        }
        var hide = function () {
          splash.style.opacity = '0';
          setTimeout(function () {
            if (splash.parentNode) splash.parentNode.removeChild(splash);
          }, 380);
        };
        if (document.readyState === 'complete') {
          setTimeout(hide, 550);
        } else {
          window.addEventListener('load', function () { setTimeout(hide, 450); }, { once: true });
          setTimeout(hide, 2200);
        }
      };
      if (document.body) mount();
      else document.addEventListener('DOMContentLoaded', mount, { once: true });
    }
  } catch (e) {}

  var deferredPrompt = null;
  var promptWaiters = [];

  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferredPrompt = e;
    while (promptWaiters.length) {
      var resolve = promptWaiters.shift();
      try { resolve(true); } catch (err) {}
    }
    if (typeof window.onYoursInstallPrompt === 'function') {
      window.onYoursInstallPrompt(e);
    }
  });

  window.addEventListener('appinstalled', function () {
    deferredPrompt = null;
    if (typeof window.onYoursAppInstalled === 'function') {
      window.onYoursAppInstalled();
    }
  });

  function promptInstall() {
    if (!deferredPrompt) return Promise.resolve({ outcome: 'unavailable' });
    return deferredPrompt.prompt().then(function () {
      return deferredPrompt.userChoice;
    }).then(function (choice) {
      deferredPrompt = null;
      return choice || { outcome: 'unknown' };
    }).catch(function () {
      deferredPrompt = null;
      return { outcome: 'error' };
    });
  }

  function waitForInstallPrompt(timeoutMs) {
    if (deferredPrompt) return Promise.resolve(true);
    return new Promise(function (resolve) {
      var done = false;
      var finish = function (ok) {
        if (done) return;
        done = true;
        resolve(!!ok);
      };
      promptWaiters.push(finish);
      setTimeout(function () { finish(!!deferredPrompt); }, timeoutMs || 2000);
    });
  }

  window.YoursPWA = {
    isInstalled: isInstalled,
    canPromptInstall: function () { return !!deferredPrompt; },
    waitForInstallPrompt: waitForInstallPrompt,
    promptInstall: promptInstall,
    onInstallPrompt: function (cb) {
      window.onYoursInstallPrompt = cb;
      if (deferredPrompt) cb(deferredPrompt);
    }
  };

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').catch(function () {
        /* registration failures must never block the app */
      });
    });
  }
})();
