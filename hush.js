/* Hush: the moon from the Hushblock icon, with a face. The same drawing as in the iPhone app
   (Mascot.swift), on a 120-unit grid, rendered as inline SVG.

   <hush-mascot mood="hello" floats tracks></hush-mascot>
   mood:   hello | cheer | sleep | study | oops | wink | pro
   floats: bobs gently, blinks, and winks when clicked
   tracks: the eyes follow the pointer a little

   Decorative only: hidden from assistive tech, still under reduced motion. */
(function () {
  'use strict';
  if (!window.customElements || customElements.get('hush-mascot')) return;

  var DISC = '#0B7A6D', INK = '#063F38', CORAL = '#FF8A47', AMBER = '#F2B33D';
  var L = { x: 30.5, y: 69 }, R = { x: 50.5, y: 69 }, M = { x: 40.5, y: 77.5 };
  var uid = 0;
  var still = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  function n(v) { return Math.round(v * 100) / 100; }
  // An arc through growing angles: 0deg points right, 90deg points down (as in the app).
  function arc(cx, cy, r, from, to) {
    var a = from * Math.PI / 180, b = to * Math.PI / 180;
    return 'M' + n(cx + r * Math.cos(a)) + ' ' + n(cy + r * Math.sin(a)) +
      'A' + r + ' ' + r + ' 0 ' + (to - from > 180 ? 1 : 0) + ' 1 ' + n(cx + r * Math.cos(b)) + ' ' + n(cy + r * Math.sin(b));
  }
  function star(x, y, r) {
    var d = '';
    for (var i = 0; i < 8; i++) {
      var ang = i * Math.PI / 4 - Math.PI / 2, rad = i % 2 === 0 ? r : r * 0.38;
      d += (i ? 'L' : 'M') + n(x + rad * Math.cos(ang)) + ' ' + n(y + rad * Math.sin(ang));
    }
    return '<path class="hush-star" style="transform-origin:' + x + 'px ' + y + 'px" d="' + d + 'Z"';
  }
  function stroke(d, w, color) {
    return '<path d="' + d + '" fill="none" stroke="' + (color || INK) + '" stroke-width="' + w + '" stroke-linecap="round" stroke-linejoin="round"/>';
  }
  function openEye(p) {
    return '<g class="hush-eye" style="transform-origin:' + p.x + 'px ' + p.y + 'px"><circle cx="' + p.x + '" cy="' + p.y + '" r="4.6" fill="' + INK + '"/>' +
      '<circle cx="' + (p.x + 1.5) + '" cy="' + (p.y - 1.6) + '" r="1.5" fill="#fff"/></g>';
  }
  function zed(x, y, w, sw, i) {
    return '<path class="hush-z hush-z' + i + '" d="M' + x + ' ' + y + 'h' + w + 'l' + (-w) + ' ' + w + 'h' + w + '" fill="none" stroke="#fff" stroke-width="' + sw + '" stroke-linecap="round" stroke-linejoin="round"/>';
  }

  function face(mood) {
    var s = '';
    if (mood !== 'pro') {
      s += '<ellipse cx="23.5" cy="78.5" rx="5" ry="3.5" fill="' + CORAL + '" opacity=".55"/>' +
           '<ellipse cx="57.5" cy="78.5" rx="5" ry="3.5" fill="' + CORAL + '" opacity=".55"/>';
    }
    if (mood === 'hello' || mood === 'study' || mood === 'oops') s += '<g class="hush-eyes">' + openEye(L) + openEye(R) + '</g>';
    else if (mood === 'cheer') s += stroke(arc(L.x, L.y + 2, 5, 200, 340), 3.2) + stroke(arc(R.x, R.y + 2, 5, 200, 340), 3.2);
    else if (mood === 'sleep') s += stroke(arc(L.x, L.y - 2.5, 5, 20, 160), 3.2) + stroke(arc(R.x, R.y - 2.5, 5, 20, 160), 3.2);
    else if (mood === 'wink') s += stroke(arc(L.x, L.y + 2, 5, 200, 340), 3.2) + openEye(R);
    else if (mood === 'pro') {
      [L, R].forEach(function (e) { s += '<rect x="' + (e.x - 7.25) + '" y="' + (e.y - 4.75) + '" width="14.5" height="10.5" rx="4.2" fill="' + INK + '"/>'; });
      s += stroke('M' + (L.x + 6) + ' ' + (L.y - 2.6) + 'L' + (R.x - 6) + ' ' + (R.y - 2.6), 2.6);
      [L, R].forEach(function (e) { s += stroke('M' + (e.x - 3.5) + ' ' + (e.y + 1.8) + 'L' + (e.x - 0.2) + ' ' + (e.y - 1.8), 1.7, AMBER); });
    }
    if (mood === 'hello' || mood === 'wink' || mood === 'study') s += stroke(arc(M.x, M.y - 2, 7, 25, 155), 3.2);
    else if (mood === 'pro') s += stroke(arc(M.x + 1, M.y - 1, 6.5, 20, 125), 3.2);
    else if (mood === 'cheer') {
      var id = 'hush-laugh-' + (++uid);
      var laugh = arc(M.x, M.y, 7.4, 0, 180) + 'Z';
      s += '<clipPath id="' + id + '"><path d="' + laugh + '"/></clipPath><path d="' + laugh + '" fill="' + INK + '"/>' +
           '<circle cx="' + M.x + '" cy="' + (M.y + 7.6) + '" r="5.2" fill="' + CORAL + '" clip-path="url(#' + id + ')"/>';
    } else if (mood === 'sleep') s += '<circle class="hush-snore" style="transform-origin:' + M.x + 'px ' + (M.y + 2.5) + 'px" cx="' + M.x + '" cy="' + (M.y + 2.5) + '" r="2.8" fill="' + INK + '"/>';
    else if (mood === 'oops') {
      s += stroke(arc(M.x, M.y + 8, 6, 215, 325), 3.2);
      s += stroke('M' + (L.x - 4.5) + ' ' + (L.y - 7) + 'L' + (L.x + 3.5) + ' ' + (L.y - 9.8), 2.6);
      s += stroke('M' + (R.x + 4.5) + ' ' + (R.y - 7) + 'L' + (R.x - 3.5) + ' ' + (R.y - 9.8), 2.6);
    }
    return s;
  }

  function companion(mood) {
    if (mood === 'hello' || mood === 'wink' || mood === 'oops') return star(89, 40, 10) + ' fill="#fff"/>';
    if (mood === 'pro') return star(89, 40, 11.5) + ' fill="' + AMBER + '"/>';
    if (mood === 'cheer') return star(89, 40, 10.5) + ' fill="#fff"/>' + star(103, 60, 5.5) + ' fill="#fff"/>' + star(74, 22, 5) + ' fill="#fff"/>';
    if (mood === 'sleep') return zed(80, 42, 10, 2.6, 1) + zed(96, 27, 7, 2.4, 2);
    if (mood === 'study') {
      return star(90, 42, 8.5) + ' fill="#fff"/>' +
        '<g transform="translate(44 25) rotate(-16) scale(1.12)">' +
        '<path d="M-9 3L9 3L8 10C3 13 -3 13 -8 10Z" fill="' + INK + '"/>' +
        '<path d="M0 -6L17 1L0 8L-17 1Z" fill="' + INK + '" stroke="' + DISC + '" stroke-width="1.2" stroke-linejoin="round"/>' +
        stroke('M0 1L13 3.5L13 11', 1.8, AMBER) + '<circle cx="13" cy="12.5" r="2" fill="' + AMBER + '"/></g>';
    }
    return '';
  }

  function draw(mood) {
    var id = 'hush-moon-' + (++uid);
    return '<svg viewBox="0 0 120 120" aria-hidden="true" focusable="false">' +
      '<mask id="' + id + '"><rect width="120" height="120" fill="#fff"/><circle cx="84" cy="42" r="33" fill="#000"/></mask>' +
      '<circle cx="60" cy="60" r="60" fill="' + DISC + '"/>' +
      '<circle cx="56" cy="63" r="42" fill="#fff" mask="url(#' + id + ')"/>' +
      '<g transform="rotate(-12 40.5 74)"><g class="hush-face">' + face(mood) + '</g></g>' +
      companion(mood) + '</svg>';
  }

  var MOODS = { hello: 1, cheer: 1, sleep: 1, study: 1, oops: 1, wink: 1, pro: 1 };

  class HushMascot extends HTMLElement {
    static get observedAttributes() { return ['mood']; }
    connectedCallback() {
      this.setAttribute('aria-hidden', 'true');
      this.render();
      if (still) return;
      if (this.hasAttribute('floats')) {
        this.addEventListener('click', this._wink = this.wink.bind(this));
        this._blink = setInterval(this.blink.bind(this), 3600 + Math.random() * 1800);
      }
      if (this.hasAttribute('tracks')) {
        var self = this;
        this._move = function (e) {
          if (self._raf) return;
          self._raf = requestAnimationFrame(function () {
            self._raf = 0;
            var eyes = self.querySelector('.hush-eyes');
            if (!eyes) return;
            var b = self.getBoundingClientRect();
            var dx = e.clientX - (b.left + b.width * 0.34), dy = e.clientY - (b.top + b.height * 0.58);
            var d = Math.sqrt(dx * dx + dy * dy) || 1, k = Math.min(1, d / 240) * 1.7;
            eyes.style.transform = 'translate(' + n(dx / d * k) + 'px,' + n(dy / d * k) + 'px)';
          });
        };
        window.addEventListener('pointermove', this._move, { passive: true });
      }
    }
    disconnectedCallback() {
      clearInterval(this._blink);
      if (this._move) window.removeEventListener('pointermove', this._move);
      if (this._wink) this.removeEventListener('click', this._wink);
    }
    attributeChangedCallback() { if (this.isConnected) this.render(); }
    get mood() { var m = this.getAttribute('mood'); return MOODS[m] ? m : 'hello'; }
    set mood(m) { this.setAttribute('mood', m); }
    render() { this.innerHTML = draw(this._winking ? 'wink' : this.mood); }
    blink() {
      if (document.hidden) return;
      var self = this;
      this.classList.add('is-blinking');
      setTimeout(function () { self.classList.remove('is-blinking'); }, 140);
    }
    wink() {
      if (this._winking || this.mood !== 'hello') return;
      var self = this;
      this._winking = true;
      this.render();
      setTimeout(function () { self._winking = false; self.render(); }, 700);
    }
    /** Show another mood for a moment, then return to the one set in the markup. */
    react(mood, ms) {
      var self = this, back = this.dataset.rest || (this.dataset.rest = this.mood);
      clearTimeout(this._back);
      this.mood = mood;
      this.classList.remove('is-reacting');
      void this.offsetWidth;
      this.classList.add('is-reacting');
      if (ms) this._back = setTimeout(function () { self.mood = back; self.classList.remove('is-reacting'); }, ms);
    }
  }
  customElements.define('hush-mascot', HushMascot);
})();
