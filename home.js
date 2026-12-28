/* Home page only: the fare-gate demo, the price of a card along the forgetting curve,
   and the line map that draws itself once. */
(function () {
  'use strict';
  var still = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var RU = document.documentElement.lang === 'ru';
  var S = window.SITE || {};
  function t(en, ru) { return RU ? ru : en; }

  /* ---------- The same memory and price formulas the apps use (FSRS-6) ---------- */
  var DECAY = -0.1542, FACTOR = Math.pow(0.9, 1 / DECAY) - 1;
  function recall(days, stable) { return Math.pow(1 + (FACTOR * days) / stable, DECAY); }
  function worth(r) {
    if (r >= 0.98) return 0.4;
    if (r >= 0.9) return 0.4 + ((0.98 - r) / 0.08) * 0.6;
    if (r >= 0.7) return 1 + ((0.9 - r) / 0.2) * 0.5;
    return 1.5;
  }
  // Seconds for one card when 3 right answers normally buy 5 minutes.
  function price(w) {
    var base = 100 * w, step = base >= 45 ? 15 : 5;
    var round = function (x) { return Math.max(step, Math.round(x / step) * step); };
    var unsure = round(base * 0.8);
    return { sure: Math.max(unsure + step, round(base * 1.2)), unsure: unsure, loss: round(base) };
  }
  function time(sec) { return Math.floor(sec / 60) + ':' + ('0' + (sec % 60)).slice(-2); }
  function signed(sec) { return (sec < 0 ? '−' : '+') + time(Math.abs(sec)); }

  /* ---------- The line map draws once, when it comes into view ---------- */
  var map = $('[data-draw]');
  if (map) {
    if (still || !('IntersectionObserver' in window)) map.classList.add('is-drawn');
    else {
      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (e) {
          if (e.isIntersecting) { map.classList.add('is-drawn'); io.disconnect(); }
        });
      }, { threshold: 0.18 });
      io.observe(map);
    }
  }

  /* ---------- Fare zones: drag the stop, watch the price ---------- */
  var zones = $('[data-zones]');
  if (zones) {
    var LAST = 30, STABLE = 6; // days on the axis; how long this card lasts before 90%
    var plot = $('.zone-plot', zones), range = $('input', zones), stop = $('.zone-stop', zones), pct = $('.zone-pct', zones);
    var bands = plot.querySelectorAll('.zone');
    var set = function (cls, text) { $(cls, zones).textContent = text; };
    var ago = function (d) {
      if (d < 0.02) return t('a moment ago', 'только что');
      if (d < 1) { var h = Math.max(1, Math.round(d * 24)); return RU ? h + ' ч назад' : h + (h === 1 ? ' hour ago' : ' hours ago'); }
      var n = Math.round(d), a = n % 10, b = n % 100;
      return RU ? n + ' ' + (a === 1 && b !== 11 ? 'день' : a > 1 && a < 5 && (b < 12 || b > 14) ? 'дня' : 'дней') + ' назад' : n + (n === 1 ? ' day ago' : ' days ago');
    };
    var draw = function () {
      var x = range.value / 1000, days = LAST * x * x, r = recall(days, STABLE), p = price(worth(r));
      var zone = r >= 0.98 ? 0 : r >= 0.9 ? 1 : 2;
      stop.style.left = pct.style.left = Math.min(97, Math.max(3, x * 100)) + '%';
      stop.style.top = pct.style.top = 24 + ((1 - r) / 0.3) * 72 + '%';
      pct.textContent = Math.round(r * 100) + '%';
      bands.forEach(function (b, i) { b.classList.toggle('is-on', i === zone); });
      set('.js-zone-n', t('Zone ', 'Зона ') + (zone + 1));
      set('.js-zone-ago', t('Last seen ', 'Последний раз: ') + ago(days) + '.');
      set('.js-zone-know', t('Chance you still know it: ', 'Вероятность, что помнишь: ') + Math.round(r * 100) + '%.');
      set('.js-zone-sure', signed(p.sure));
      set('.js-zone-unsure', signed(p.unsure));
      set('.js-zone-loss', signed(-p.loss));
      range.setAttribute('aria-valuetext', ago(days) + ', ' + Math.round(r * 100) + '%');
    };
    range.addEventListener('input', draw);
    var follow = function (e) {
      var box = plot.getBoundingClientRect();
      range.value = Math.round(Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) * 1000);
      draw();
    };
    plot.addEventListener('pointerdown', function (e) { follow(e); if (plot.setPointerCapture) plot.setPointerCapture(e.pointerId); });
    plot.addEventListener('pointermove', function (e) { if (e.buttons) follow(e); });
    draw();
  }

  /* ---------- Fare gate: three right answers buy a break ---------- */
  var gate = $('[data-gate]');
  if (!gate) return;
  // The bets are in the Windows and Mac apps; the iPhone and iPad app gets them with version 1.3 (SITE.ios.bets).
  var UA = navigator.userAgent, macLike = /Mac/i.test(navigator.platform || '');
  var phone = /iPhone|iPod|iPad/.test(UA) || (macLike && navigator.maxTouchPoints > 1); // an iPad calls itself a Mac
  var mac = macLike && !phone, win = /Win/i.test(navigator.platform || '') || /Windows NT/.test(UA);
  var BETS = !phone || !!(S.ios && S.ios.bets);
  var APP = phone ? 'TikTok' : 'Discord';
  var hush = $('.gate-hush');
  var punch = $('.gate-punch', gate), holes = punch.querySelectorAll('i');
  var prompt = $('.gate-prompt', gate), opts = $('.gate-opts', gate), msg = $('.gate-msg', gate);
  var body = $('.gate-body', gate), stub = $('.gate-stub', gate), clock = $('.js-gate-clock', gate);
  var title = $('.gate-title', gate), sum = $('.gate-sum b', gate), seen = $('.gate-seen', gate), bets = $('.gate-bets', gate);
  var sureB = $('.gate-bet.sure', gate), unsureB = $('.gate-bet.unsure', gate);

  // World capitals are one of the ready-made decks; the first card is the one from the ads.
  // The last two values: what the card says about itself and what it is worth.
  var DECK = [
    ['Australia', 'Canberra', 'Sydney', 'Melbourne', 'New card', 1],
    ['Turkey', 'Ankara', 'Istanbul', 'Izmir', 'Last seen 3 weeks ago', 1.4],
    ['Canada', 'Ottawa', 'Toronto', 'Vancouver', 'Last seen 5 minutes ago', 0.4],
    ['Brazil', 'Brasília', 'Rio de Janeiro', 'São Paulo', 'Last seen 6 days ago', 1],
    ['Switzerland', 'Bern', 'Zurich', 'Geneva', 'Last seen 2 weeks ago', 1.2],
    ['New Zealand', 'Wellington', 'Auckland', 'Christchurch', 'New card', 1],
    ['Morocco', 'Rabat', 'Casablanca', 'Marrakesh', 'Last seen a month ago', 1.4],
    ['Nigeria', 'Abuja', 'Lagos', 'Kano', 'New card', 1],
    ['Vietnam', 'Hanoi', 'Ho Chi Minh City', 'Da Nang', 'Last seen yesterday', 0.5],
    ['Pakistan', 'Islamabad', 'Karachi', 'Lahore', 'Last seen 6 days ago', 1],
  ];
  // On the Russian page the country is in the genitive, for "столица ...".
  if (RU) DECK = [
    ['Австралии', 'Канберра', 'Сидней', 'Мельбурн', 'Новая карточка', 1],
    ['Турции', 'Анкара', 'Стамбул', 'Измир', 'Последний раз: 3 недели назад', 1.4],
    ['Канады', 'Оттава', 'Торонто', 'Ванкувер', 'Последний раз: 5 минут назад', 0.4],
    ['Бразилии', 'Бразилиа', 'Рио-де-Жанейро', 'Сан-Паулу', 'Последний раз: 6 дней назад', 1],
    ['Швейцарии', 'Берн', 'Цюрих', 'Женева', 'Последний раз: 2 недели назад', 1.2],
    ['Новой Зеландии', 'Веллингтон', 'Окленд', 'Крайстчерч', 'Новая карточка', 1],
    ['Марокко', 'Рабат', 'Касабланка', 'Марракеш', 'Последний раз: месяц назад', 1.4],
    ['Нигерии', 'Абуджа', 'Лагос', 'Кано', 'Новая карточка', 1],
    ['Вьетнама', 'Ханой', 'Хошимин', 'Дананг', 'Последний раз: вчера', 0.5],
    ['Пакистана', 'Исламабад', 'Карачи', 'Лахор', 'Последний раз: 6 дней назад', 1],
  ];
  var FARE = 3;
  var queue, paid, busy, timer, picked, earned, fare;

  function shuffle(a) {
    for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)); var x = a[i]; a[i] = a[j]; a[j] = x; }
    return a;
  }
  function react(mood, ms) { if (hush && hush.react) hush.react(mood, ms); }
  function setPunch() {
    holes.forEach(function (h, i) { h.classList.toggle('on', i < paid); });
    punch.setAttribute('aria-label', t(paid + ' of ' + FARE + ' cards answered', 'Верных карточек: ' + paid + ' из ' + FARE));
    sum.textContent = time(Math.max(0, earned));
  }
  function pick(b) {
    picked = b;
    opts.querySelectorAll('.gate-opt').forEach(function (o) { o.classList.toggle('is-picked', o === b); if (BETS) o.setAttribute('aria-pressed', String(o === b)); });
    sureB.disabled = unsureB.disabled = !b;
  }
  function stakes(card) {
    fare = price(card[5]);
    seen.textContent = card[4];
    $('small', sureB).textContent = signed(fare.sure);
    $('small', unsureB).textContent = signed(fare.unsure);
    msg.className = 'gate-msg';
    msg.textContent = BETS ? t('Sure and wrong: ', 'Уверен и ошибся: ') + signed(-fare.loss) : '';
  }
  function show(card, keep) {
    if (!keep) {
      prompt.textContent = t('What is the capital of ', 'Какой город столица ') + card[0] + '?';
      opts.textContent = '';
      shuffle(card.slice(1, 4)).forEach(function (name) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'gate-opt';
        b.dataset.a = name;
        b.textContent = name;
        opts.append(b);
      });
    }
    pick(null);
    stakes(card);
    busy = false;
  }
  function start(first) {
    clearInterval(timer);
    // The first three show the idea best: a new card, an almost forgotten one, a fresh one.
    queue = DECK.slice(0, 3).concat(shuffle(DECK.slice(3)));
    paid = 0;
    earned = 0;
    setPunch();
    stub.hidden = true;
    body.hidden = false;
    gate.classList.remove('is-paid');
    title.lastChild.textContent = t(APP + ' is blocked', APP + ' заблокирован');
    if (!first) react('hello');
    show(queue[0], first); // the first card is already in the markup
  }
  function burst() {
    if (still || !gate.animate) return;
    var box = gate.getBoundingClientRect();
    for (var i = 0; i < 10; i++) {
      var s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      s.setAttribute('viewBox', '0 0 20 20');
      s.setAttribute('class', 'gate-spark');
      s.setAttribute('aria-hidden', 'true');
      s.innerHTML = '<path d="M10 0l2.7 7.3L20 10l-7.3 2.7L10 20l-2.7-7.3L0 10l7.3-2.7z"/>';
      gate.parentNode.append(s);
      var ang = (i / 10) * Math.PI * 2 + Math.random() * 0.5, far = 90 + Math.random() * 90;
      s.style.left = box.width / 2 + 'px';
      s.style.top = '150px';
      s.animate([
        { transform: 'translate(-50%,-50%) scale(.2) rotate(0deg)', opacity: 1 },
        { transform: 'translate(calc(-50% + ' + Math.cos(ang) * far + 'px), calc(-50% + ' + Math.sin(ang) * far + 'px)) scale(1) rotate(120deg)', opacity: 0 },
      ], { duration: 700 + Math.random() * 300, easing: 'cubic-bezier(.2,.7,.2,1)' }).onfinish = (function (el) { return function () { el.remove(); }; })(s);
    }
  }
  function pay() {
    var minutes = BETS ? Math.min(10, Math.max(1, Math.round(earned / 60))) : 5;
    var a = minutes % 10, word = a === 1 ? 'минуту' : a > 1 && a < 5 ? 'минуты' : 'минут';
    gate.classList.add('is-paid');
    body.hidden = true;
    stub.hidden = false;
    title.lastChild.textContent = t(APP + ' is open', APP + ' открыт');
    $('.js-gate-open', gate).textContent = t(APP + ' is open for ' + minutes + (minutes === 1 ? ' minute' : ' minutes') + '. Then it locks again.', APP + ' открыт на ' + minutes + ' ' + word + '. Потом закроется снова.');
    react('cheer');
    burst();
    var left = minutes * 60;
    var tick = function () {
      clock.textContent = time(left);
      if (left-- <= 0) start(false);
    };
    tick();
    timer = setInterval(tick, 1000);
  }
  function answer(b, sure) {
    busy = true;
    sureB.disabled = unsureB.disabled = true;
    b.classList.remove('is-picked');
    var card = queue[0], wait;
    if (b.dataset.a === card[1]) {
      b.classList.add('is-right');
      paid++;
      var got = sure ? fare.sure : fare.unsure;
      if (BETS) earned += got;
      setPunch();
      queue.shift();
      msg.className = 'gate-msg ok';
      msg.textContent = BETS
        ? signed(got) + '. ' + (sure ? t('You knew it.', 'Ты знал.') : t('Right, and nothing was at risk.', 'Верно, и ты ничем не рисковал.'))
        : paid < FARE ? t('Correct. ' + (FARE - paid) + ' to go.', 'Верно. Осталось: ' + (FARE - paid) + '.') : t('Correct. Fare paid.', 'Верно. Проезд оплачен.');
      if (paid < FARE) react('cheer', 900);
      wait = still ? 900 : 1300;
    } else {
      b.classList.add('is-wrong');
      queue.push(queue.shift()); // the card comes back later
      msg.className = 'gate-msg no';
      if (BETS) {
        if (sure) earned -= fare.loss;
        setPunch();
        msg.textContent = sure ? signed(-fare.loss) + '. ' + t('It’s ', 'Это ') + card[1] + '.' : t('It’s ', 'Это ') + card[1] + t('. No minutes lost.', '. Минуты на месте.');
      } else msg.textContent = t('It’s ' + card[1] + '. On your phone, a miss means no break.', 'Это ' + card[1] + '. В телефоне за ошибку перерыва не будет.');
      react('oops', 1700);
      wait = still ? 1500 : 2000;
    }
    setTimeout(function () { if (paid >= FARE) pay(); else show(queue[0]); }, wait);
  }

  opts.addEventListener('click', function (e) {
    var b = e.target.closest('.gate-opt');
    if (!b || busy) return;
    if (BETS) pick(b); else answer(b, true);
  });
  sureB.addEventListener('click', function () { if (picked && !busy) answer(picked, true); });
  unsureB.addEventListener('click', function () { if (picked && !busy) answer(picked, false); });
  $('.js-gate-again', gate).addEventListener('click', function () { start(false); });

  // The markup shows the desktop version; an iPhone gets its own.
  if (phone) {
    $('.gate-band span:last-child', gate).textContent = /iPhone|iPod/.test(UA) ? 'iPhone' : 'iPad';
    if (!BETS) {
      $('.gate-rule', gate).textContent = t('The fare is 3 correct cards. Pay it here to see how it works.', 'Проезд стоит 3 верные карточки. Попробуй прямо здесь.');
      bets.hidden = true;
      seen.hidden = true;
      $('.gate-sum', gate).hidden = true;
    }
  }
  var cta = $('.js-gate-cta', gate), D = S.desktop || {};
  if (phone && S.ios) { cta.href = S.ios.url; cta.textContent = t('Get it on the App Store', 'Открыть в App Store'); }
  else if (mac && D.mac && D.mac.url) { cta.href = D.mac.url; cta.setAttribute('download', ''); cta.textContent = t('Download for Mac', 'Скачать для Mac'); }
  else if (win && D.windowsUrl) { cta.href = D.windowsUrl; cta.setAttribute('download', ''); cta.textContent = t('Download for Windows', 'Скачать для Windows'); }

  start(true);
})();
