/**
 * Wallet / token chip alternation.
 *
 * For free-plan users, every element marked with `data-wallet-chip` swaps
 * between the normal token balance and an "Upgrade" call-to-action every 3
 * seconds. Premium users keep the normal balance chip. Requires api-client.js
 * to be loaded first (YoursAPI.getCurrentUser / YoursAPI.isPro).
 */
(function () {
  'use strict';
  if (window.__yoursUpgradeChipLoaded) return;
  window.__yoursUpgradeChipLoaded = true;

  var INTERVAL_MS = 3000;
  var PREMIUM_URL = 'premium-acess.html';

  var style = document.createElement('style');
  style.textContent =
    '[data-wallet-chip]{position:relative;overflow:hidden;isolation:isolate;}' +
    '[data-wallet-chip]::before{content:"";position:absolute;inset:0;border-radius:inherit;' +
      'background:linear-gradient(135deg,#c3244c 0%,#f02a53 55%,#ff3e86 100%);' +
      'opacity:0;transition:opacity .38s ease;z-index:0;pointer-events:none;}' +
    '[data-wallet-chip].is-upgrade::before{opacity:1;}' +
    '[data-wallet-chip] .wallet-chip-faces{display:inline-grid;align-items:center;position:relative;z-index:1;}' +
    '[data-wallet-chip] .wallet-chip-face{grid-area:1/1;display:flex;align-items:center;' +
      'justify-content:center;gap:.5rem;white-space:nowrap;' +
      'transition:opacity .38s ease,transform .38s ease;}' +
    '[data-wallet-chip] .wallet-chip-face.is-hidden{opacity:0;transform:scale(.94);pointer-events:none;}' +
    '[data-wallet-chip] .wallet-chip-upgrade-face{color:#fff;font-weight:700;font-size:.875rem;line-height:1;}' +
    '[data-wallet-chip] .wallet-chip-upgrade-face svg{width:1em;height:1em;flex-shrink:0;fill:currentColor;}' +
    '@media (prefers-reduced-motion: reduce){' +
      '[data-wallet-chip]::before,[data-wallet-chip] .wallet-chip-face{transition:none;}}';
  document.head.appendChild(style);

  function currentUser() {
    try {
      return (window.YoursAPI && YoursAPI.getCurrentUser) ? YoursAPI.getCurrentUser() : null;
    } catch (e) {
      return null;
    }
  }

  function setup(chip) {
    if (chip.dataset.walletChipReady === '1') return null;
    chip.dataset.walletChipReady = '1';

    var balanceFace = document.createElement('span');
    balanceFace.className = 'wallet-chip-face wallet-chip-balance-face';
    while (chip.firstChild) balanceFace.appendChild(chip.firstChild);

    var upgradeFace = document.createElement('span');
    upgradeFace.className = 'wallet-chip-face wallet-chip-upgrade-face is-hidden';
    upgradeFace.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
        '<path d="M13.5.67s.74 2.65.74 4.8c0 2.06-1.35 3.73-3.41 3.73-2.07 0-3.63-1.67-3.63-3.73l.03-.36C5.21 7.51 4 10.62 4 14c0 4.42 3.58 8 8 8s8-3.58 8-8C20 8.61 17.41 3.8 13.5.67zM11.71 19c-1.78 0-3.22-1.4-3.22-3.14 0-1.62 1.05-2.76 2.81-3.12 1.77-.36 3.6-1.21 4.62-2.58.39 1.28.59 2.62.59 3.98 0 2.65-2.15 4.86-4.8 4.86z"/>' +
      '</svg><span>Upgrade</span>';

    var faces = document.createElement('span');
    faces.className = 'wallet-chip-faces';
    faces.appendChild(balanceFace);
    faces.appendChild(upgradeFace);
    chip.appendChild(faces);

    if ('href' in chip) {
      chip.dataset.walletChipHref = chip.getAttribute('href') || 'recharge.html';
    }
    return { chip: chip, balanceFace: balanceFace, upgradeFace: upgradeFace };
  }

  function setMode(part, upgrade) {
    var chip = part.chip;
    chip.classList.toggle('is-upgrade', upgrade);
    part.balanceFace.classList.toggle('is-hidden', upgrade);
    part.upgradeFace.classList.toggle('is-hidden', !upgrade);
    if ('href' in chip) {
      chip.setAttribute('href', upgrade ? PREMIUM_URL : (chip.dataset.walletChipHref || 'recharge.html'));
    }
    chip.setAttribute('aria-label', upgrade ? 'Upgrade to Premium' : 'Recharge tokens');
    chip.style.cursor = upgrade ? 'pointer' : '';
  }

  function activate() {
    var parts = [];
    var chips = document.querySelectorAll('[data-wallet-chip]');
    for (var i = 0; i < chips.length; i++) {
      var part = setup(chips[i]);
      if (part) parts.push(part);
    }
    if (!parts.length) return;

    for (var j = 0; j < parts.length; j++) {
      (function (part) {
        part.chip.addEventListener('click', function (e) {
          if (!part.chip.classList.contains('is-upgrade')) return;
          try {
            var page = window.location.pathname.split('/').pop() || 'index.html';
            sessionStorage.setItem('yours_prev_page', page);
          } catch (err) {}
          // Anchors already point at the Premium page; plain containers need
          // an explicit navigation.
          if (!('href' in part.chip)) {
            e.preventDefault();
            window.location.href = PREMIUM_URL;
          }
        });
      })(parts[j]);
    }

    var upgrade = false;
    setInterval(function () {
      upgrade = !upgrade;
      for (var k = 0; k < parts.length; k++) setMode(parts[k], upgrade);
    }, INTERVAL_MS);
  }

  function start() {
    var user = currentUser();
    if (!user || !user.id) return;
    var check = (window.YoursAPI && YoursAPI.isPro)
      ? YoursAPI.isPro(user.id)
      : Promise.resolve(false);
    check.then(function (pro) {
      if (pro) return;
      activate();
    }).catch(function () {
      var cached = 'free';
      try { cached = localStorage.getItem('yours_plan') || 'free'; } catch (e) {}
      if (cached !== 'pro') activate();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
