/* Hushblock site theme: follow the system, or force light / dark. The choice is remembered.
   The inline snippet in each page's <head> applies it before the first paint. */
(function () {
  'use strict';
  var KEY = 'hb-theme';
  var ORDER = ['system', 'light', 'dark'];
  var LABEL = { system: 'Theme: same as system', light: 'Theme: light', dark: 'Theme: dark' };
  var NS = 'http://www.w3.org/2000/svg';
  var ICON = {
    system: 'M12 3a9 9 0 1 0 0 18V3z M12 3a9 9 0 0 1 0 18',
    light: 'M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10z M12 1v3 M12 20v3 M4.2 4.2l2.1 2.1 M17.7 17.7l2.1 2.1 M1 12h3 M20 12h3 M4.2 19.8l2.1-2.1 M17.7 6.3l2.1-2.1',
    dark: 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z',
  };

  function current() {
    try { return localStorage.getItem(KEY) || 'system'; } catch (e) { return 'system'; }
  }
  function apply(t) {
    if (t === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = t;
    try { if (t === 'system') localStorage.removeItem(KEY); else localStorage.setItem(KEY, t); } catch (e) { /* private mode */ }
  }
  function icon(t) {
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    ICON[t].split(' M').forEach(function (d, i) {
      var p = document.createElementNS(NS, 'path');
      p.setAttribute('d', (i ? 'M' : '') + d);
      if (t === 'system' && i === 0) p.setAttribute('fill', 'currentColor');
      svg.append(p);
    });
    return svg;
  }

  var bar = document.querySelector('.nav .container');
  if (!bar) return;
  var btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'theme-toggle';
  function render() {
    var t = current();
    btn.textContent = '';
    btn.append(icon(t));
    btn.setAttribute('aria-label', LABEL[t] + '. Click to change.');
    btn.title = LABEL[t];
  }
  btn.addEventListener('click', function () {
    var next = ORDER[(ORDER.indexOf(current()) + 1) % ORDER.length];
    apply(next);
    render();
  });
  render();
  var anchor = bar.querySelector('.nav-signin') || bar.querySelector('.btn') || null;
  bar.insertBefore(btn, anchor);
})();
