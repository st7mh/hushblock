/* Home page only: the fare-gate demo in the hero and the line map that draws itself once. */
(function () {
  'use strict';
  var still = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var $ = function (sel, root) { return (root || document).querySelector(sel); };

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

  /* ---------- Fare gate: three correct cards buy five minutes ---------- */
  var gate = $('[data-gate]');
  if (!gate) return;
  var hush = $('.gate-hush');
  var punch = $('.gate-punch', gate), holes = punch.querySelectorAll('i');
  var prompt = $('.gate-prompt', gate), opts = $('.gate-opts', gate), msg = $('.gate-msg', gate);
  var body = $('.gate-body', gate), stub = $('.gate-stub', gate), clock = $('.js-gate-clock', gate);
  var title = $('.gate-title', gate);

  // The app's starter deck is world capitals; the first card is the one from the ads.
  var DECK = [
    ['Australia', 'Canberra', 'Sydney', 'Melbourne'],
    ['Canada', 'Ottawa', 'Toronto', 'Vancouver'],
    ['Turkey', 'Ankara', 'Istanbul', 'Izmir'],
    ['Brazil', 'Brasília', 'Rio de Janeiro', 'São Paulo'],
    ['Switzerland', 'Bern', 'Zurich', 'Geneva'],
    ['New Zealand', 'Wellington', 'Auckland', 'Christchurch'],
    ['Morocco', 'Rabat', 'Casablanca', 'Marrakesh'],
    ['Nigeria', 'Abuja', 'Lagos', 'Kano'],
    ['Vietnam', 'Hanoi', 'Ho Chi Minh City', 'Da Nang'],
    ['Pakistan', 'Islamabad', 'Karachi', 'Lahore'],
  ];
  var RU = document.documentElement.lang === 'ru';
  function t(en, ru) { return RU ? ru : en; }
  // On the Russian page the country is in the genitive, for "столица ...".
  if (RU) DECK = [
    ['Австралии', 'Канберра', 'Сидней', 'Мельбурн'],
    ['Канады', 'Оттава', 'Торонто', 'Ванкувер'],
    ['Турции', 'Анкара', 'Стамбул', 'Измир'],
    ['Бразилии', 'Бразилиа', 'Рио-де-Жанейро', 'Сан-Паулу'],
    ['Швейцарии', 'Берн', 'Цюрих', 'Женева'],
    ['Новой Зеландии', 'Веллингтон', 'Окленд', 'Крайстчерч'],
    ['Марокко', 'Рабат', 'Касабланка', 'Марракеш'],
    ['Нигерии', 'Абуджа', 'Лагос', 'Кано'],
    ['Вьетнама', 'Ханой', 'Хошимин', 'Дананг'],
    ['Пакистана', 'Исламабад', 'Карачи', 'Лахор'],
  ];
  var FARE = 3;
  var queue, paid, busy, timer;

  function shuffle(a) {
    for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)); var t = a[i]; a[i] = a[j]; a[j] = t; }
    return a;
  }
  function setPunch() {
    holes.forEach(function (h, i) { h.classList.toggle('on', i < paid); });
    punch.setAttribute('aria-label', t(paid + ' of ' + FARE + ' cards answered', 'Верных карточек: ' + paid + ' из ' + FARE));
  }
  function show(card) {
    prompt.textContent = t('What is the capital of ', 'Какой город столица ') + card[0] + '?';
    opts.textContent = '';
    shuffle(card.slice(1)).forEach(function (name) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'gate-opt';
      b.dataset.a = name;
      b.textContent = name;
      opts.append(b);
    });
    busy = false;
  }
  function start(first) {
    clearInterval(timer);
    queue = [DECK[0]].concat(shuffle(DECK.slice(1)));
    paid = 0;
    busy = false;
    setPunch();
    msg.textContent = '';
    msg.className = 'gate-msg';
    stub.hidden = true;
    body.hidden = false;
    gate.classList.remove('is-paid');
    title.lastChild.textContent = t('TikTok is blocked', 'TikTok заблокирован');
    if (first) return; // the first card is already in the markup
    if (hush && hush.react) hush.react('hello');
    show(queue[0]);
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
    gate.classList.add('is-paid');
    body.hidden = true;
    stub.hidden = false;
    title.lastChild.textContent = t('TikTok is open', 'TikTok открыт');
    if (hush && hush.react) hush.react('cheer');
    burst();
    var left = 300;
    var tick = function () {
      clock.textContent = Math.floor(left / 60) + ':' + ('0' + (left % 60)).slice(-2);
      if (left-- <= 0) start(false);
    };
    tick();
    timer = setInterval(tick, 1000);
  }

  opts.addEventListener('click', function (e) {
    var b = e.target.closest('.gate-opt');
    if (!b || busy) return;
    busy = true;
    var card = queue[0];
    if (b.dataset.a === card[1]) {
      b.classList.add('is-right');
      paid++;
      setPunch();
      queue.shift();
      msg.className = 'gate-msg ok';
      msg.textContent = paid < FARE ? t('Correct. ' + (FARE - paid) + ' to go.', 'Верно. Осталось: ' + (FARE - paid) + '.') : t('Correct. Fare paid.', 'Верно. Проезд оплачен.');
      if (hush && hush.react && paid < FARE) hush.react('cheer', 900);
      setTimeout(function () { if (paid >= FARE) pay(); else { msg.textContent = ''; show(queue[0]); } }, still ? 500 : 800);
    } else {
      b.classList.add('is-wrong');
      // In the app a miss ends the attempt; here the card goes to the back so you can keep trying.
      queue.push(queue.shift());
      msg.className = 'gate-msg no';
      msg.textContent = t('It’s ' + card[1] + '. On your phone, a miss means no break.', 'Это ' + card[1] + '. В телефоне за ошибку перерыва не будет.');
      if (hush && hush.react) hush.react('oops', 1700);
      setTimeout(function () { msg.textContent = ''; show(queue[0]); }, still ? 1400 : 1900);
    }
  });
  $('.js-gate-again', gate).addEventListener('click', function () { start(false); });

  start(true);
})();
