/* Shared name/persona formatting for AI characters.
 *
 * A character row can describe several personas:
 *   multi            = persona count (1 = single, max 4)
 *   multi_characters = [{ name, age }, ...] (first entry mirrors name/age)
 *
 * Feed/profile style:  "Nina, 45 & Mina, 32"
 * Chat style:          "Mina, Lina, Kaleam..." (names only, ellipsized)
 */
(function (global) {
  'use strict';

  function personaList(c) {
    if (!c) return [];
    var count = parseInt(c.multi, 10) || 1;
    var raw = c.multi_characters;
    var list = [];
    if (Array.isArray(raw)) {
      list = raw.filter(function (p) { return p && p.name; }).map(function (p) {
        return { name: String(p.name), age: p.age };
      });
    }
    // Fall back to the primary row when the array is missing/incomplete.
    if (count > 1 && list.length > 1) return list.slice(0, 4);
    if (c.name) return [{ name: String(c.name), age: c.age }];
    return list.slice(0, 4);
  }

  function personaLabel(p) {
    return p.name + (p.age != null && p.age !== '' ? ', ' + p.age : '');
  }

  function label(c) {
    return personaList(c).map(personaLabel).join(' & ');
  }

  function escHtml(text) {
    return String(text == null ? '' : text).replace(/[&<>"']/g, function (m) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m];
    });
  }

  // Same as label(), but each "name, age" pair is wrapped so it can only
  // break between personas (never between a name and its age).
  function labelHtml(c) {
    var list = personaList(c);
    return list.map(function (p, i) {
      var chunk = '<span class="persona-chunk">' + escHtml(personaLabel(p)) + '</span>';
      if (i === list.length - 1) return chunk;
      return chunk + ' <span class="persona-join">&amp;</span> ';
    }).join('');
  }

  function names(c) {
    return personaList(c).map(function (p) { return p.name; }).join(', ');
  }

  function truncate(text, max) {
    text = String(text == null ? '' : text);
    max = parseInt(max, 10) || 0;
    if (max < 4) max = 4;
    if (text.length <= max) return text;
    return text.slice(0, max - 3).replace(/[\s,]+$/, '') + '...';
  }

  function namesTruncated(c, max) {
    return truncate(names(c), max);
  }

  // Shrinks the font size until the element fits inside maxLines lines.
  // The original size is remembered on the element so re-renders/resizes
  // always start from the same baseline.
  function fitMultiLineName(el, maxLines) {
    if (!el) return;
    maxLines = maxLines || 2;
    var base = parseFloat(el.getAttribute('data-base-font-size'));
    if (!base || isNaN(base)) {
      base = parseFloat(global.getComputedStyle(el).fontSize) || 24;
      el.setAttribute('data-base-font-size', String(base));
    }
    el.style.lineHeight = '1.15';
    var size = base;
    el.style.fontSize = size + 'px';
    var guard = 0;
    while (guard++ < 60) {
      var lineHeight = size * 1.15;
      if (el.scrollHeight <= lineHeight * maxLines + 1 || size <= 12) break;
      size -= 1;
      el.style.fontSize = size + 'px';
    }
  }

  global.CharacterDisplay = {
    personas: personaList,
    label: label,
    labelHtml: labelHtml,
    names: names,
    truncate: truncate,
    namesTruncated: namesTruncated,
    fitMultiLineName: fitMultiLineName
  };
})(window);
