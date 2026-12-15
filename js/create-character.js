/* Create Character wizard (Discover.html)
 *
 * Six swipeable steps that build a character draft:
 *   1. Art style        2. Ethnicity
 *   3. Hairstyle + hair colour + eye colour
 *   4. Body type + breast size
 *   5. Name / title / age / visibility
 *   6. About + greetings
 *
 * The draft lives in sessionStorage so it survives closing the sheet.
 * Artwork is placeholder imagery for now (see place() below).
 */
(function () {
  'use strict';

  var root = document.getElementById('create-character-modal');
  if (!root) return;

  var bodyEl = document.getElementById('cc-body');
  var progressEl = document.getElementById('cc-progress');
  var backBtn = document.getElementById('cc-back');
  var closeBtn = document.getElementById('cc-close');
  var continueBtn = document.getElementById('cc-continue');
  var createBtn = document.getElementById('create-btn');
  var lastFocused = null;

  var STORAGE_KEY = 'yours_create_character_draft';

  // Placeholder artwork. Swap these URLs for the real images later.
  function place(label, w, h) {
    return 'https://placehold.co/' + (w || 600) + 'x' + (h || 800) +
      '/242424/6f6f6f?text=' + encodeURIComponent(label);
  }

  var DEFAULTS = {
    step: 0,
    artStyle: null,
    ethnicity: null,
    hairstyle: null,
    hairColor: null,
    hairColorCustom: '#7a4b2a',
    eyeColor: null,
    eyeColorCustom: '#4f7fb5',
    bodyType: null,
    breastSize: null,
    name: '',
    title: '',
    age: 24,
    visibility: 'public',
    about: '',
    greetings: ''
  };

  var state = loadState();
  var wheelUnmount = null;

  function esc(text) {
    return String(text == null ? '' : text).replace(/[&<>"']/g, function (m) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m];
    });
  }

  function loadState() {
    var s = {};
    var k;
    for (k in DEFAULTS) if (Object.prototype.hasOwnProperty.call(DEFAULTS, k)) s[k] = DEFAULTS[k];
    try {
      var saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || 'null');
      if (saved && typeof saved === 'object') {
        for (k in DEFAULTS) {
          if (Object.prototype.hasOwnProperty.call(DEFAULTS, k) && saved[k] !== undefined) s[k] = saved[k];
        }
      }
    } catch (e) {}
    if (!(s.step >= 0 && s.step < 6)) s.step = 0;
    return s;
  }

  function save() {
    try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) {}
  }

  // ---------------------------------------------------------------- options

  var ART_STYLES = [
    { value: 'Realistic', label: 'Realistic', img: place('Realistic') },
    { value: 'Anime', label: 'Anime', img: place('Anime') }
  ];

  var ETHNICITIES = [
    { value: 'caucasian', label: 'Caucasian', img: place('Caucasian') },
    { value: 'asian', label: 'Asian', img: place('Asian') },
    { value: 'black', label: 'Black / Afro', img: place('Black / Afro') },
    { value: 'latina', label: 'Latina', img: place('Latina') },
    { value: 'arabian', label: 'Arabian', img: place('Arabian') },
    { value: 'slavic', label: 'Slavic', img: place('Slavic') }
  ];

  var HAIRSTYLES = [
    { value: 'straight', label: 'Straight', img: place('Straight', 300, 420) },
    { value: 'bangs', label: 'Bangs', img: place('Bangs', 300, 420) },
    { value: 'curly', label: 'Curly', img: place('Curly', 300, 420) },
    { value: 'bun', label: 'Bun', img: place('Bun', 300, 420) },
    { value: 'short', label: 'Short', img: place('Short', 300, 420) },
    { value: 'ponytail', label: 'Ponytail', img: place('Ponytail', 300, 420) }
  ];

  var HAIR_COLORS = [
    { value: 'brunette', label: 'Brunette', color: '#4a3022' },
    { value: 'blonde', label: 'Blonde', color: '#d8b56a' },
    { value: 'black', label: 'Black', color: '#171717' },
    { value: 'red', label: 'Red', color: '#a8392a' },
    { value: 'pink', label: 'Pink', color: '#e78fb3' },
    { value: 'white', label: 'White', color: '#ededed' },
    { value: 'custom', label: 'Custom', custom: true }
  ];

  var EYE_COLORS = [
    { value: 'brown', label: 'Brown', color: '#6b4a2f' },
    { value: 'blue', label: 'Blue', color: '#4f7fb5' },
    { value: 'green', label: 'Green', color: '#4f8a5f' },
    { value: 'custom', label: 'Custom', custom: true }
  ];

  var BODY_TYPES = [
    { value: 'skinny', label: 'Skinny', img: place('Skinny', 300, 420) },
    { value: 'athletic', label: 'Athletic', img: place('Athletic', 300, 420) },
    { value: 'average', label: 'Average', img: place('Average', 300, 420) },
    { value: 'curvy', label: 'Curvy', img: place('Curvy', 300, 420) },
    { value: 'bbw', label: 'BBW', img: place('BBW', 300, 420) }
  ];

  var BREAST_SIZES = [
    { value: 'large', label: 'Large', img: place('Large', 300, 420) },
    { value: 'extra-large', label: 'Extra large', img: place('Extra large', 300, 420) },
    { value: 'small', label: 'Small', img: place('Small', 300, 420) },
    { value: 'medium', label: 'Medium', img: place('Medium', 300, 420) }
  ];

  var VISIBILITY = {
    public: 'Visible to everyone',
    private: 'Visible only to you',
    unlisted: 'Anyone with the link'
  };

  // --------------------------------------------------------------- builders

  function fullDeckHtml(group, options) {
    return '<div class="cc-deck-full" data-deck="' + group + '">' +
      '<div class="cc-deck-viewport"><div class="cc-deck-track"></div></div>' +
      '<div class="cc-dots"></div>' +
      '</div>';
  }

  function rowHtml(group, options, selected, square) {
    return options.map(function (item) {
      var cls = square ? 'cc-square' : 'cc-tall';
      if (item.custom) cls += ' custom';
      if (selected === item.value) cls += ' selected';
      var inner;
      if (item.color) {
        inner = '<span class="cc-square-fill" style="background:' + item.color + '"></span>';
      } else if (item.custom) {
        inner = '<span class="cc-square-fill"></span>';
      } else {
        inner = '<img alt="" src="' + esc(item.img) + '">';
      }
      return '<button type="button" class="' + cls + '" data-row-group="' + group +
        '" data-row-value="' + esc(item.value) + '">' + inner +
        '<span class="cc-card-label">' + esc(item.label) + '</span></button>';
    }).join('');
  }

  function ageHtml() {
    var out = '';
    for (var age = 18; age <= 60; age++) {
      out += '<button type="button" class="cc-age' + (age === state.age ? ' selected' : '') +
        '" data-age="' + age + '">' + age + '</button>';
    }
    return out;
  }

  // ------------------------------------------------------------ full decks

  function initFullDeck(container, options, selected, onChange) {
    var viewport = container.querySelector('.cc-deck-viewport');
    var track = container.querySelector('.cc-deck-track');
    var dotsWrap = container.querySelector('.cc-dots');
    var index = 0;
    options.forEach(function (o, i) { if (o.value === selected) index = i; });

    track.innerHTML = options.map(function (o, i) {
      return '<button type="button" class="cc-slide" data-index="' + i + '" aria-label="' + esc(o.label) + '">' +
        '<img class="cc-slide-img" alt="" src="' + esc(o.img) + '">' +
        '<span class="cc-slide-mask"></span>' +
        '<span class="cc-slide-label">' + esc(o.label) + '</span></button>';
    }).join('');

    dotsWrap.innerHTML = options.map(function (o, i) {
      return '<button type="button" data-dot="' + i + '" aria-label="' + esc(o.label) + '"></button>';
    }).join('');

    function paint(animate, dragPx) {
      var offset = dragPx || 0;
      track.style.transition = animate ? 'transform .32s cubic-bezier(.22,.61,.36,1)' : 'none';
      track.style.transform = 'translateX(calc(' + (-index * 100) + '% + ' + offset + 'px))';
      Array.prototype.forEach.call(dotsWrap.children, function (dot, i) {
        dot.className = i === index ? 'on' : '';
      });
    }

    function select(i, animate) {
      index = Math.max(0, Math.min(options.length - 1, i));
      paint(animate !== false);
      onChange(options[index].value);
    }

    track.addEventListener('click', function (e) {
      var slide = e.target.closest('.cc-slide');
      if (!slide) return;
      var i = parseInt(slide.getAttribute('data-index'), 10);
      if (i !== index) select(i, true);
    });
    dotsWrap.addEventListener('click', function (e) {
      var dot = e.target.closest('[data-dot]');
      if (dot) select(parseInt(dot.getAttribute('data-dot'), 10), true);
    });

    var startX = 0, startY = 0, delta = 0, width = 0, dragging = false;
    viewport.addEventListener('pointerdown', function (e) {
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      delta = 0;
      width = viewport.clientWidth || 1;
      try { viewport.setPointerCapture(e.pointerId); } catch (err) {}
    });
    viewport.addEventListener('pointermove', function (e) {
      if (!dragging) return;
      var dx = e.clientX - startX;
      var dy = e.clientY - startY;
      if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 12) return;
      delta = dx;
      paint(false, delta);
    });
    function endDrag() {
      if (!dragging) return;
      dragging = false;
      if (Math.abs(delta) > width * 0.16) {
        select(index + (delta < 0 ? 1 : -1), true);
      } else {
        paint(true);
      }
      delta = 0;
    }
    viewport.addEventListener('pointerup', endDrag);
    viewport.addEventListener('pointercancel', endDrag);
    viewport.addEventListener('pointerleave', endDrag);

    paint(false);
    if (!selected) onChange(options[index].value);
  }

  // ---------------------------------------------------------- selection rows

  function bindRows() {
    Array.prototype.forEach.call(bodyEl.querySelectorAll('[data-row-value]'), function (btn) {
      btn.addEventListener('click', function () {
        var group = btn.getAttribute('data-row-group');
        var value = btn.getAttribute('data-row-value');
        state[group] = value;
        Array.prototype.forEach.call(bodyEl.querySelectorAll('[data-row-group="' + group + '"][data-row-value]'), function (sib) {
          sib.classList.toggle('selected', sib === btn);
        });
        if (group === 'hairColor' || group === 'eyeColor') refreshWheel(group);
        save();
        updateContinue();
      });
    });
  }

  // --------------------------------------------------------------- colour wheel

  function hsvToHex(h, s, v) {
    var c = v * s;
    var x = c * (1 - Math.abs((h / 60) % 2 - 1));
    var m = v - c;
    var r = 0, g = 0, b = 0;
    if (h < 60) { r = c; g = x; }
    else if (h < 120) { r = x; g = c; }
    else if (h < 180) { g = c; b = x; }
    else if (h < 240) { g = x; b = c; }
    else if (h < 300) { r = x; b = c; }
    else { r = c; b = x; }
    function part(n) {
      var out = Math.round((n + m) * 255).toString(16);
      return out.length < 2 ? '0' + out : out;
    }
    return '#' + part(r) + part(g) + part(b);
  }

  function hexToHsv(hex) {
    var m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!m) return null;
    var n = parseInt(m[1], 16);
    var r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    var h = 0;
    if (d) {
      if (max === r) h = 60 * (((g - b) / d) % 6);
      else if (max === g) h = 60 * ((b - r) / d + 2);
      else h = 60 * ((r - g) / d + 4);
    }
    if (h < 0) h += 360;
    return { h: h, s: max ? d / max : 0, v: max };
  }

  function refreshWheel(group) {
    var panel = document.getElementById('cc-wheel-' + group);
    if (!panel) return;
    if (wheelUnmount && panel.getAttribute('data-wheel') === group) {
      // Keep an existing wheel alive when the same custom chip is re-clicked.
      if (state[group] === 'custom') return;
    }
    if (wheelUnmount) { wheelUnmount(); wheelUnmount = null; }
    panel.innerHTML = '';
    panel.removeAttribute('data-wheel');
    if (state[group] !== 'custom') return;

    panel.setAttribute('data-wheel', group);
    var initial = group === 'hairColor' ? state.hairColorCustom : state.eyeColorCustom;
    wheelUnmount = mountWheel(panel, initial, function (hex, commit) {
      if (group === 'hairColor') state.hairColorCustom = hex;
      else state.eyeColorCustom = hex;
      if (commit) save();
    });
  }

  function mountWheel(panel, initialHex, onChange) {
    panel.innerHTML =
      '<div class="cc-wheel-wrap">' +
      '<canvas class="cc-wheel" width="180" height="180"></canvas>' +
      '<div class="cc-wheel-meta">' +
      '<span class="cc-wheel-swatch"></span>' +
      '<span class="cc-wheel-hex"></span>' +
      '<span class="cc-wheel-tip">Drag to pick</span>' +
      '</div></div>';

    var canvas = panel.querySelector('canvas');
    var ctx = canvas.getContext('2d');
    var swatch = panel.querySelector('.cc-wheel-swatch');
    var hexEl = panel.querySelector('.cc-wheel-hex');

    var hsv = hexToHsv(initialHex) || { h: 330, s: 0.6, v: 0.9 };
    var size = canvas.width;
    var cx = size / 2, cy = size / 2;
    var ringOuter = 82, ringInner = 60;
    var sq = 92, sqX = (size - sq) / 2, sqY = (size - sq) / 2;

    function draw() {
      ctx.clearRect(0, 0, size, size);
      // Hue ring.
      ctx.lineWidth = ringOuter - ringInner;
      for (var a = 0; a < 360; a += 2) {
        ctx.beginPath();
        ctx.strokeStyle = 'hsl(' + a + ',100%,50%)';
        ctx.arc(cx, cy, (ringOuter + ringInner) / 2, (a - 1) * Math.PI / 180, (a + 1) * Math.PI / 180);
        ctx.stroke();
      }
      // Saturation / value square.
      var img = ctx.createImageData(sq, sq);
      for (var y = 0; y < sq; y++) {
        for (var x = 0; x < sq; x++) {
          var rgb = hsvToRgb(hsv.h, x / sq, 1 - y / sq);
          var o = (y * sq + x) * 4;
          img.data[o] = rgb[0];
          img.data[o + 1] = rgb[1];
          img.data[o + 2] = rgb[2];
          img.data[o + 3] = 255;
        }
      }
      ctx.putImageData(img, sqX, sqY);

      // Markers.
      var angle = hsv.h * Math.PI / 180;
      var ringR = (ringOuter + ringInner) / 2;
      marker(cx + Math.cos(angle) * ringR, cy + Math.sin(angle) * ringR);
      marker(sqX + hsv.s * sq, sqY + (1 - hsv.v) * sq, true);
    }

    function marker(x, y, square) {
      ctx.beginPath();
      ctx.arc(x, y, square ? 5 : 6, 0, Math.PI * 2);
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, square ? 3 : 4, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(0,0,0,.55)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    function hsvToRgb(h, s, v) {
      var c = v * s;
      var x = c * (1 - Math.abs((h / 60) % 2 - 1));
      var m = v - c;
      var r = 0, g = 0, b = 0;
      if (h < 60) { r = c; g = x; }
      else if (h < 120) { r = x; g = c; }
      else if (h < 180) { g = c; b = x; }
      else if (h < 240) { g = x; b = c; }
      else if (h < 300) { r = x; b = c; }
      else { r = c; b = x; }
      return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
    }

    function emit(commit) {
      var hex = hsvToHex(hsv.h, hsv.s, hsv.v);
      hexEl.textContent = hex;
      swatch.style.background = hex;
      onChange(hex, !!commit);
    }

    function pick(e) {
      var rect = canvas.getBoundingClientRect();
      var px = (e.clientX - rect.left) * size / rect.width;
      var py = (e.clientY - rect.top) * size / rect.height;
      var dx = px - cx, dy = py - cy;
      var dist = Math.sqrt(dx * dx + dy * dy);
      if (dist >= ringInner && dist <= ringOuter) {
        hsv.h = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;
      } else if (px >= sqX && px <= sqX + sq && py >= sqY && py <= sqY + sq) {
        hsv.s = (px - sqX) / sq;
        hsv.v = 1 - (py - sqY) / sq;
      } else {
        return;
      }
      draw();
      emit(false);
    }

    var down = false;
    canvas.addEventListener('pointerdown', function (e) {
      down = true;
      try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
      pick(e);
    });
    canvas.addEventListener('pointermove', function (e) { if (down) pick(e); });
    function up() { if (!down) return; down = false; emit(true); }
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);

    draw();
    emit(false);
    return function () {};
  }

  // ------------------------------------------------------------------ steps

  var STEPS = [
    {
      title: 'Choose your art style',
      render: function () {
        bodyEl.innerHTML = '<div class="cc-step"><h2 class="cc-title">' + STEPS[0].title + '</h2>' +
          fullDeckHtml('artStyle', ART_STYLES) + '</div>';
        initFullDeck(bodyEl.querySelector('[data-deck]'), ART_STYLES, state.artStyle, function (value) {
          state.artStyle = value;
          save();
          updateContinue();
        });
      },
      valid: function () { return !!state.artStyle; }
    },
    {
      title: 'Choose ethnicity',
      render: function () {
        bodyEl.innerHTML = '<div class="cc-step"><h2 class="cc-title">' + STEPS[1].title + '</h2>' +
          fullDeckHtml('ethnicity', ETHNICITIES) + '</div>';
        initFullDeck(bodyEl.querySelector('[data-deck]'), ETHNICITIES, state.ethnicity, function (value) {
          state.ethnicity = value;
          save();
          updateContinue();
        });
      },
      valid: function () { return !!state.ethnicity; }
    },
    {
      title: 'Choose hairstyle',
      render: function () {
        bodyEl.innerHTML = '<div class="cc-step">' +
          '<h2 class="cc-title">Choose Hairstyle</h2>' +
          '<div class="cc-row" data-row-group="hairstyle">' + rowHtml('hairstyle', HAIRSTYLES, state.hairstyle, false) + '</div>' +
          '<h3 class="cc-subtitle">Choose Hair Color</h3>' +
          '<div class="cc-row" data-row-group="hairColor">' + rowHtml('hairColor', HAIR_COLORS, state.hairColor, true) + '</div>' +
          '<div id="cc-wheel-hairColor"></div>' +
          '<h3 class="cc-subtitle">Choose Eye Colour</h3>' +
          '<div class="cc-row" data-row-group="eyeColor">' + rowHtml('eyeColor', EYE_COLORS, state.eyeColor, true) + '</div>' +
          '<div id="cc-wheel-eyeColor"></div>' +
          '</div>';
        bindRows();
        refreshWheel('hairColor');
        refreshWheel('eyeColor');
      },
      valid: function () { return !!state.hairstyle && !!state.hairColor && !!state.eyeColor; }
    },
    {
      title: 'Choose body type',
      render: function () {
        bodyEl.innerHTML = '<div class="cc-step cc-split">' +
          '<section><h2 class="cc-title">Choose Body Type</h2>' +
          '<div class="cc-row" data-row-group="bodyType">' + rowHtml('bodyType', BODY_TYPES, state.bodyType, false) + '</div></section>' +
          '<section><h2 class="cc-title">Choose Breast Size</h2>' +
          '<div class="cc-row" data-row-group="breastSize">' + rowHtml('breastSize', BREAST_SIZES, state.breastSize, false) + '</div></section>' +
          '</div>';
        bindRows();
      },
      valid: function () { return !!state.bodyType && !!state.breastSize; }
    },
    {
      title: 'Choose a name',
      render: function () {
        var vis = ['public', 'private', 'unlisted'].map(function (v) {
          return '<button type="button" class="cc-vis' + (state.visibility === v ? ' selected' : '') +
            '" data-vis="' + v + '">' + v.charAt(0).toUpperCase() + v.slice(1) + '</button>';
        }).join('');
        bodyEl.innerHTML = '<div class="cc-step">' +
          '<h2 class="cc-title">Choose a name</h2>' +
          '<label class="cc-label" for="cc-name">Name</label>' +
          '<input id="cc-name" class="cc-input" type="text" maxlength="40" placeholder="Enter a name" value="' + esc(state.name) + '">' +
          '<label class="cc-label" for="cc-title-input">Title</label>' +
          '<input id="cc-title-input" class="cc-input" type="text" maxlength="60" placeholder="Widowed stepmother" value="' + esc(state.title) + '">' +
          '<span class="cc-label">Age</span>' +
          '<div class="cc-age-row" id="cc-age-row">' + ageHtml() + '</div>' +
          '<span class="cc-label">Visibility</span>' +
          '<div class="cc-vis-row">' + vis + '</div>' +
          '<p class="cc-hint" id="cc-vis-hint">' + VISIBILITY[state.visibility] + '</p>' +
          '</div>';

        document.getElementById('cc-name').addEventListener('input', function (e) {
          state.name = e.target.value;
          save();
          updateContinue();
        });
        document.getElementById('cc-title-input').addEventListener('input', function (e) {
          state.title = e.target.value;
          save();
        });

        var ageRow = document.getElementById('cc-age-row');
        ageRow.addEventListener('click', function (e) {
          var btn = e.target.closest('[data-age]');
          if (!btn) return;
          state.age = parseInt(btn.getAttribute('data-age'), 10);
          Array.prototype.forEach.call(ageRow.children, function (b) {
            b.classList.toggle('selected', b === btn);
          });
          save();
        });
        var selectedAge = ageRow.querySelector('.cc-age.selected');
        if (selectedAge) {
          try { selectedAge.scrollIntoView({ block: 'nearest', inline: 'center' }); } catch (e) {}
        }

        var visRow = bodyEl.querySelector('.cc-vis-row');
        visRow.addEventListener('click', function (e) {
          var btn = e.target.closest('[data-vis]');
          if (!btn) return;
          state.visibility = btn.getAttribute('data-vis');
          Array.prototype.forEach.call(visRow.children, function (b) {
            b.classList.toggle('selected', b === btn);
          });
          document.getElementById('cc-vis-hint').textContent = VISIBILITY[state.visibility];
          save();
        });
      },
      valid: function () { return !!String(state.name || '').trim(); }
    },
    {
      title: 'About the character',
      render: function () {
        bodyEl.innerHTML = '<div class="cc-step">' +
          '<h2 class="cc-title">About the Character</h2>' +
          '<textarea id="cc-about" class="cc-textarea" placeholder="About the character">' + esc(state.about) + '</textarea>' +
          '<h3 class="cc-subtitle">Greetings</h3>' +
          '<textarea id="cc-greetings" class="cc-textarea" placeholder="What the character\'s first message should be">' + esc(state.greetings) + '</textarea>' +
          '</div>';
        document.getElementById('cc-about').addEventListener('input', function (e) {
          state.about = e.target.value;
          save();
        });
        document.getElementById('cc-greetings').addEventListener('input', function (e) {
          state.greetings = e.target.value;
          save();
        });
      },
      valid: function () { return true; }
    }
  ];

  // ------------------------------------------------------------------ render

  function updateContinue() {
    continueBtn.disabled = !STEPS[state.step].valid();
  }

  function render() {
    progressEl.innerHTML = STEPS.map(function (_, i) {
      return '<span class="' + (i <= state.step ? 'on' : '') + '"></span>';
    }).join('');
    if (wheelUnmount) { wheelUnmount(); wheelUnmount = null; }
    STEPS[state.step].render();
    continueBtn.textContent = 'Continue';
    updateContinue();
    bodyEl.scrollTop = 0;
  }

  function open() {
    lastFocused = document.activeElement;
    state = loadState();
    root.classList.add('open');
    root.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    render();
    closeBtn.focus();
  }

  function close() {
    save();
    root.classList.remove('open');
    root.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
    if (lastFocused && lastFocused.focus) lastFocused.focus();
  }

  continueBtn.addEventListener('click', function () {
    if (!STEPS[state.step].valid()) return;
    if (state.step < STEPS.length - 1) {
      state.step += 1;
      save();
      render();
    } else {
      // Wizard complete: keep the draft for this session and return to Discover.
      state.step = 0;
      save();
      close();
    }
  });

  backBtn.addEventListener('click', function () {
    if (state.step > 0) {
      state.step -= 1;
      save();
      render();
    } else {
      close();
    }
  });

  closeBtn.addEventListener('click', close);
  root.querySelector('[data-cc-close]').addEventListener('click', close);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && root.classList.contains('open')) close();
  });

  if (createBtn) createBtn.addEventListener('click', open);
})();
