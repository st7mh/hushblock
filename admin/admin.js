/* Hushblock admin panel (owner only).
   Everything goes through the partner-admin Edge Function, which checks that the signed-in
   account is the owner's. This page holds nothing private. DOM is built from text nodes only. */
(function () {
  'use strict';
  var S = window.SITE || {};
  var sb = window.supabase.createClient(S.supabaseUrl, S.supabaseKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
  });
  var FN = S.supabaseUrl + '/functions/v1/partner-admin';
  var view = document.getElementById('view');
  var dlg = document.getElementById('dlg');
  var st = { data: null, showFree: false, last: null };

  // ---------------------------------------------------------------- helpers
  function h(tag, attrs) {
    var el = document.createElement(tag);
    attrs = attrs || {};
    Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === undefined || v === null || v === false) return;
      if (k === 'class') el.className = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked') el.checked = !!v;
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, v);
    });
    for (var i = 2; i < arguments.length; i++) add(el, arguments[i]);
    return el;
  }
  function add(el) {
    for (var i = 1; i < arguments.length; i++) {
      var c = arguments[i];
      if (c === null || c === undefined || c === false || c === '') continue;
      if (Array.isArray(c)) { c.forEach(function (x) { add(el, x); }); continue; }
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
  }
  function show() {
    view.textContent = '';
    for (var i = 0; i < arguments.length; i++) add(view, arguments[i]);
  }
  function notice(msg, isErr, list) {
    var n = document.getElementById('notice');
    n.textContent = '';
    if (!msg) { n.hidden = true; return; }
    n.className = 'adm-notice' + (isErr ? ' err' : '');
    add(n, msg);
    if (list && list.length) add(n, h('ul', {}, list.map(function (x) { return h('li', {}, x); })));
    n.hidden = false;
  }
  var toastTimer;
  function toast(msg) {
    var t = document.getElementById('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, 2600);
  }
  function busy(btn, on, label) {
    if (!btn) return;
    if (on) { btn.dataset.label = btn.textContent; btn.textContent = label || 'Подождите…'; btn.disabled = true; }
    else { btn.textContent = btn.dataset.label || btn.textContent; btn.disabled = false; }
  }
  function money(v, cur) {
    var n = Number(v);
    try { return new Intl.NumberFormat('ru-RU', { style: 'currency', currency: cur, minimumFractionDigits: 2 }).format(n); }
    catch (e) { return n.toFixed(2) + ' ' + cur; }
  }
  /** One line per currency, or a dash. */
  function moneyStack(list, key) {
    var parts = (list || []).filter(function (m) { return Number(m[key]) !== 0; });
    if (!parts.length) return h('span', { class: 'zero' }, '—');
    return parts.map(function (m) { return h('span', { class: 'stack' }, money(m[key], m.currency)); });
  }
  function sumByCurrency(rows, key) {
    var out = {};
    (rows || []).forEach(function (r) { if (r.currency) out[r.currency] = (out[r.currency] || 0) + Number(r[key] || 0); });
    return out;
  }
  function moneyMap(m) {
    var keys = Object.keys(m).filter(function (k) { return Math.abs(m[k]) > 0.0001; });
    return keys.length ? keys.map(function (k) { return money(m[k], k); }).join(' + ') : '0';
  }
  function when(s) {
    if (!s) return '—';
    var d = new Date(s);
    return d.toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  }
  function n(v) { return Number(v || 0); }
  function copy(text, done) {
    (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject())
      .then(function () { toast(done || 'Скопировано'); })
      .catch(function () { window.prompt('Скопируйте:', text); });
  }
  function link(code) { return ((st.data && st.data.site) || 'https://hushblock.app') + '/?code=' + code; }
  function today() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  // ---------------------------------------------------------------- auth + API
  async function session() { return (await sb.auth.getSession()).data.session; }

  async function api(body) {
    var s = await session();
    if (!s) { signInView(); return null; }
    var r;
    try {
      r = await fetch(FN, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + s.access_token, apikey: S.supabaseKey, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch (e) {
      notice('Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.', true);
      return null;
    }
    if (r.status === 401) { await sb.auth.signOut(); signInView('Сессия закончилась — войдите снова.'); return null; }
    if (r.status === 403) { deniedView(s.user.email); return null; }
    if ((r.headers.get('content-type') || '').indexOf('text/csv') === 0) return { ok: r.ok, res: r };
    var data = {};
    try { data = await r.json(); } catch (e) { /* not JSON */ }
    return { ok: r.ok, status: r.status, data: data };
  }

  function setWho(email) {
    var w = document.getElementById('who');
    w.textContent = '';
    if (!email) return;
    add(w, h('span', {}, email), h('button', { class: 'btn ghost', type: 'button', onclick: async function () { await sb.auth.signOut(); signInView(); } }, 'Выйти'));
  }

  function signInView(msg) {
    setWho('');
    notice(msg || '');
    var back = location.origin + location.pathname.replace(/admin\/?(index\.html)?$/, 'account/') + '?next=admin';
    show(h('div', { class: 'adm-card adm-signin' },
      h('img', { src: '../img/logo.svg', alt: '' }),
      h('h1', {}, 'Админка Hushblock'),
      h('p', {}, 'Войдите аккаунтом владельца, чтобы управлять промокодами.'),
      h('button', { class: 'btn primary', type: 'button', onclick: async function (e) {
        var b = e.currentTarget;
        busy(b, true, 'Переходим в Google…');
        var r = await sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: back } });
        if (r.error) { busy(b, false); notice(r.error.message, true); }
      } }, 'Войти через Google'),
      h('a', { class: 'btn ghost', href: back }, 'Войти по почте и паролю')));
  }

  function deniedView(email) {
    setWho(email);
    notice('');
    show(h('div', { class: 'adm-card adm-signin' },
      h('h1', {}, 'Нет доступа'),
      h('p', {}, 'Аккаунт ' + email + ' не владелец. Войдите аккаунтом владельца.'),
      h('button', { class: 'btn primary', type: 'button', onclick: async function () { await sb.auth.signOut(); signInView(); } }, 'Сменить аккаунт')));
  }

  // ---------------------------------------------------------------- data
  async function load(refresh) {
    if (!st.data) show(h('div', { class: 'adm-card adm-loading' }, h('span', { class: 'adm-spin' }), h('span', {}, 'Подключаю Dodo и загружаю статистику…')));
    var r = await api({ action: 'overview', refresh: !!refresh });
    if (!r) return;
    if (!r.ok) { notice(r.data.error || 'Не удалось загрузить данные', true); return; }
    st.data = r.data;
    setWho(r.data.owner);
    render();
  }

  // ---------------------------------------------------------------- views
  function render() {
    var d = st.data;
    var problems = (d.connect && d.connect.errors) || [];
    if (d.sync_result && !d.sync_result.ok) problems = problems.concat(['Синхронизация с Dodo: ' + (d.sync_result.error || 'ошибка')]);
    if (problems.length) notice('Есть проблемы с Dodo:', true, problems);
    else if (d.connect && d.connect.activated && d.connect.activated.length) notice('Созданы в Dodo и уже работают: ' + d.connect.activated.join(', '));
    else notice('');
    show(statusBar(d), kpis(d), addCard(d), codesCard(d), partnersCard(d), helpCard());
  }

  function statusBar(d) {
    var s = d.sync || {};
    var syncOk = s.last_ok !== false;
    var btn = h('button', { class: 'btn ghost sm', type: 'button', onclick: async function (e) {
      var b = e.currentTarget;
      busy(b, true, 'Обновляю…');
      var r = await api({ action: 'sync' });
      busy(b, false);
      if (!r) return;
      if (!r.ok) return notice(r.data.error || 'Не удалось обновить', true);
      st.data = r.data;
      render();
      var rec = (r.data.sync_result && r.data.sync_result.recorded) || {};
      var news = (rec.first || 0) + (rec.renewal || 0);
      toast(news ? 'Новых платежей по кодам: ' + news : 'Новых платежей по кодам нет');
    } }, 'Обновить из Dodo');
    return h('div', { class: 'adm-card adm-status' },
      h('span', {}, h('span', { class: 'dot' + (d.dodo_connected ? '' : ' off') }), d.dodo_connected ? 'Dodo подключён' : 'Нет ключа Dodo'),
      h('span', {}, h('span', { class: 'dot' + (d.webhook_id ? '' : ' warn') }), d.webhook_id ? 'Уведомления Dodo приходят' : 'Уведомления Dodo не подключены'),
      h('span', {}, h('span', { class: 'dot' + (syncOk ? '' : ' off') }), 'Обновлено: ' + when(s.last_run_at)),
      btn);
  }

  function kpis(d) {
    var codes = d.codes || [];
    var sum = function (k) { return codes.reduce(function (a, c) { return a + n(c[k]); }, 0); };
    // Only what is owed; a negative balance (refund after a payout) is set off against the next payout.
    var toPay = sumByCurrency((d.partners || []).filter(function (p) { return n(p.to_pay) > 0; }), 'to_pay');
    var comm = sumByCurrency(d.partners, 'commission');
    var kpi = function (lbl, val, hint, small) {
      return h('div', { class: 'adm-kpi' }, h('span', { class: 'lbl' }, lbl), h('span', { class: 'val' + (small ? ' sm' : '') }, val), h('span', { class: 'hint' }, hint));
    };
    var payText = moneyMap(toPay);
    return h('div', { class: 'adm-kpis' },
      kpi('Переходы по ссылкам, 30 дней', String(sum('visits_30d')), 'нажали «Купить»: ' + sum('checkouts_30d')),
      kpi('Купили по промокодам', String(sum('buyers')), 'продлений: ' + sum('renewals')),
      kpi('Активные подписки', String(sum('active_subscriptions')), 'отменили: ' + sum('ended_subscriptions')),
      kpi('К выплате партнёрам', payText, 'комиссия всего: ' + moneyMap(comm), payText.length > 10));
  }

  function addCard(d) {
    var err = h('div', { class: 'adm-err' });
    var name = h('input', { class: 'adm-input', id: 'f-name', maxlength: '120', autocomplete: 'off', placeholder: 'Например, Anna Study' });
    var contact = h('input', { class: 'adm-input', id: 'f-contact', maxlength: '200', autocomplete: 'off', placeholder: 'почта или @telegram' });
    var rate = h('input', { class: 'adm-input', id: 'f-rate', type: 'number', min: '0', max: '100', step: '0.5', value: '30' });
    var agreed = h('input', { type: 'checkbox', id: 'f-agreed' });
    var auto = h('input', { type: 'radio', name: 'f-kind', value: 'auto', checked: !!d.next_free_code, disabled: !d.next_free_code });
    var own = h('input', { type: 'radio', name: 'f-kind', value: 'own', checked: !d.next_free_code });
    var custom = h('input', { class: 'adm-input mono', id: 'f-code', maxlength: '16', placeholder: 'HB-ANNA-20', autocomplete: 'off',
      oninput: function () { own.checked = true; } });
    var btn = h('button', { class: 'btn primary', type: 'submit' }, 'Создать промокод');
    var form = h('form', { class: 'adm-form', novalidate: true, onsubmit: async function (e) {
      e.preventDefault();
      err.textContent = '';
      if (!name.value.trim()) { err.textContent = 'Укажите имя блогера.'; name.focus(); return; }
      var code = own.checked ? custom.value.trim().toUpperCase() : '';
      if (own.checked && !/^HB-[A-Z0-9]{2,10}-20$/.test(code)) { err.textContent = 'Свой код должен выглядеть как HB-ИМЯ-20: латинские буквы и цифры, всего до 16 символов.'; custom.focus(); return; }
      busy(btn, true, 'Создаю в Dodo…');
      var r = await api({ action: 'add_code', partner: name.value.trim(), contact: contact.value.trim(), rate_percent: rate.value, agreed: agreed.checked, code: code });
      busy(btn, false);
      if (!r) return;
      if (!r.ok) { err.textContent = r.data.error || 'Не получилось создать код'; return; }
      st.last = r.data;
      await load(false);
      var box = document.getElementById('added');
      if (box) box.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } },
      h('label', { class: 'adm-field wide' }, h('span', {}, 'Имя блогера'), name),
      h('label', { class: 'adm-field wide' }, h('span', {}, 'Контакт'), contact),
      h('div', { class: 'adm-field wide' }, h('span', {}, 'Код'),
        h('div', { class: 'adm-choice' },
          h('label', {}, auto, d.next_free_code ? ['Следующий свободный: ', h('b', { class: 'adm-code' }, d.next_free_code)] : 'Свободные коды закончились'),
          h('label', {}, own, 'Свой:', custom))),
      h('label', { class: 'adm-field' }, h('span', {}, 'Ставка партнёра, %'), rate),
      h('label', { class: 'adm-check' }, agreed, 'Ставка согласована'),
      h('div', { class: 'full adm-toolbar' }, btn, h('span', { class: 'hint muted' }, 'Скидка для покупателя — 20% на первый месяц Monthly Pro, один раз на человека.')),
      h('div', { class: 'full' }, err));

    var result = null;
    if (st.last) {
      var l = st.last;
      result = h('div', { class: 'adm-result' + (l.warning ? ' warn' : ''), id: 'added' },
        h('div', {}, 'Готово: ', h('code', {}, l.code), ' для ', h('b', {}, l.partner), l.active_in_dodo ? ' — уже работает в Dodo.' : '.'),
        l.warning ? h('div', {}, l.warning) : null,
        h('div', { class: 'row' }, 'Ссылка для блогера: ', h('code', {}, l.link),
          h('button', { class: 'btn ghost adm-mini', type: 'button', onclick: function () { copy(l.link, 'Ссылка скопирована'); } }, 'Копировать ссылку'),
          h('button', { class: 'btn ghost adm-mini', type: 'button', onclick: function () { copy(l.code, 'Код скопирован'); } }, 'Копировать код')));
    }
    return h('section', { class: 'adm-card', id: 'add' },
      h('h2', {}, 'Новый промокод'),
      h('p', { class: 'adm-sub' }, 'Код сразу создаётся в Dodo. Блогер даёт ссылку или код — покупатель вводит его на странице оплаты.'),
      form, result);
  }

  function rateCell(c) {
    if (c.status === 'free') return '—';
    var label = (c.rate_bps / 100) + '%';
    return h('span', {},
      h('button', { class: 'adm-link', type: 'button', title: 'Изменить ставку', onclick: function () { rateDialog(c); } }, label), ' ',
      h('span', { class: 'adm-badge' + (c.rate_agreed ? ' ok' : ' pre') }, c.rate_agreed ? 'согласована' : 'предв.'));
  }

  function dodoCell(c) {
    if (c.status === 'free') {
      return h('button', { class: 'btn ghost adm-mini', type: 'button', onclick: function () {
        var own = document.querySelector('input[name=f-kind][value=own]');
        var code = document.getElementById('f-code');
        if (own && code) { own.checked = true; code.value = c.code; }
        var nm = document.getElementById('f-name');
        document.getElementById('add').scrollIntoView({ behavior: 'smooth' });
        if (nm) setTimeout(function () { nm.focus(); }, 300);
      } }, 'Выдать');
    }
    if (c.active_in_dodo) return h('span', { class: 'adm-badge ok' }, 'работает');
    return h('button', { class: 'btn primary adm-mini', type: 'button', onclick: async function (e) {
      var b = e.currentTarget;
      busy(b, true, '…');
      var r = await api({ action: 'activate', code: c.code });
      busy(b, false);
      if (!r) return;
      if (!r.ok) return notice(r.data.error || 'Не получилось', true);
      toast('Код ' + c.code + ' создан в Dodo');
      load(false);
    } }, 'Включить');
  }

  function num(v, title) {
    var x = n(v);
    return h('span', { class: x ? 'pos' : 'zero', title: title || null }, String(x));
  }

  function subsNote(c) {
    var parts = ['продлений ' + n(c.renewals)];
    if (n(c.cancelling_subscriptions)) parts.push('отменят ' + n(c.cancelling_subscriptions));
    if (n(c.ended_subscriptions)) parts.push('отменили ' + n(c.ended_subscriptions));
    return parts;
  }

  function codesCard(d) {
    var all = d.codes || [];
    var used = all.filter(function (c) { return c.status !== 'free'; });
    var rows = (st.showFree ? all : used).slice().sort(function (a, b) {
      return (b.status !== 'free') - (a.status !== 'free') || n(b.buyers) - n(a.buyers) || n(b.visits) - n(a.visits) || (a.code < b.code ? -1 : 1);
    });
    var table = h('table', { class: 'adm-table' },
      h('thead', {}, h('tr', {},
        h('th', { class: 'l' }, 'Код'), h('th', { class: 'l' }, 'Партнёр'), h('th', { class: 'l' }, 'Ставка'),
        h('th', { title: 'Переходы по ссылке блогера за 30 дней' }, 'Переходы'),
        h('th', { title: 'Первые оплаты по коду' }, 'Купили'), h('th', { title: 'Подписки, которые сейчас активны' }, 'Подписки'),
        h('th', {}, 'Оплачено'), h('th', {}, 'Комиссия'), h('th', { class: 'l' }, 'В Dodo'))),
      h('tbody', {}, rows.map(function (c) {
        return h('tr', { class: c.status === 'free' ? 'free' : '' },
          h('td', { class: 'l' }, h('span', { class: 'adm-code' }, c.code),
            c.status !== 'free' ? h('span', { class: 'muted' }, h('button', { class: 'adm-link', type: 'button', onclick: function () { copy(link(c.code), 'Ссылка скопирована'); } }, 'скопировать ссылку')) : null),
          h('td', { class: 'l' }, c.partner || (c.status === 'free' ? 'свободен' : '—'), c.contact ? h('span', { class: 'muted' }, c.contact) : null),
          h('td', { class: 'l' }, rateCell(c)),
          h('td', {}, num(c.visits_30d), h('span', { class: 'muted' }, '«Купить»: ' + n(c.checkouts_30d)), h('span', { class: 'muted' }, 'всего ' + n(c.visits))),
          h('td', {}, num(c.buyers), c.dodo_times_used != null && n(c.dodo_times_used) !== n(c.buyers) ? h('span', { class: 'muted', title: 'Сколько раз код применили в Dodo' }, 'в Dodo: ' + n(c.dodo_times_used)) : null),
          h('td', {}, num(c.active_subscriptions, 'активны сейчас'), subsNote(c).map(function (t) { return h('span', { class: 'muted' }, t); })),
          h('td', { class: 'money' }, moneyStack(c.money, 'paid')),
          h('td', { class: 'money' }, moneyStack(c.money, 'commission')),
          h('td', { class: 'l' }, dodoCell(c)));
      })));
    var free = all.length - used.length;
    return h('section', { class: 'adm-card' },
      h('div', { class: 'adm-head' }, h('h2', {}, 'Промокоды'),
        h('div', { class: 'adm-toolbar' },
          h('label', { class: 'adm-check' }, h('input', { type: 'checkbox', checked: st.showFree, onchange: function (e) { st.showFree = e.target.checked; render(); } }), 'Показать свободные (' + free + ')'),
          h('button', { class: 'btn ghost sm', type: 'button', onclick: downloadCsv }, 'Скачать CSV'))),
      rows.length ? h('div', { class: 'adm-table-wrap' }, table) : h('p', { class: 'adm-empty' }, 'Пока ни один код не выдан.'));
  }

  function partnersCard(d) {
    var rows = d.partners || [];
    var body = rows.length ? h('div', { class: 'adm-table-wrap' }, h('table', { class: 'adm-table' },
      h('thead', {}, h('tr', {},
        h('th', { class: 'l' }, 'Партнёр'), h('th', {}, 'Купили'), h('th', {}, 'Оплачено'), h('th', {}, 'Возвраты'),
        h('th', {}, 'Комиссия'), h('th', {}, 'Выплачено'), h('th', { title: 'Возвраты после последней выплаты' }, 'Корректировка'),
        h('th', {}, 'К выплате'), h('th', {}, ''))),
      h('tbody', {}, rows.map(function (p) {
        var cur = p.currency;
        return h('tr', {},
          h('td', { class: 'l' }, p.partner, h('span', { class: 'muted' }, p.last_payout_on ? 'последняя выплата ' + p.last_payout_on : 'выплат не было')),
          h('td', {}, String(n(p.first_paid_subscriptions))),
          h('td', {}, money(p.payments_total, cur)),
          h('td', {}, n(p.refunds_and_chargebacks) ? money(p.refunds_and_chargebacks, cur) : '—'),
          h('td', {}, money(p.commission, cur), h('span', { class: 'muted' }, p.commission_status === 'final' ? 'итог' : 'предварительно')),
          h('td', {}, n(p.paid_out) ? money(p.paid_out, cur) : '—'),
          h('td', { class: n(p.adjustment_after_last_payout) < 0 ? 'neg' : '' }, n(p.adjustment_after_last_payout) ? money(p.adjustment_after_last_payout, cur) : '—'),
          h('td', { class: n(p.to_pay) < 0 ? 'neg' : 'pos' }, money(p.to_pay, cur)),
          h('td', {}, h('button', { class: 'btn ghost adm-mini', type: 'button', onclick: function () { payoutDialog(p); } }, 'Выплата')));
      })))) : h('p', { class: 'adm-empty' }, 'Продаж по кодам пока нет — здесь появятся суммы к выплате.');
    return h('section', { class: 'adm-card' },
      h('h2', {}, 'Партнёры и выплаты'),
      h('p', { class: 'adm-sub' }, 'Комиссия — % от оплаченного первого месяца без налога, минус возвраты. Начисляется один раз на покупателя; продления — без комиссии.'),
      body);
  }

  function helpCard() {
    return h('section', { class: 'adm-card adm-help' },
      h('h2', {}, 'Как это работает'),
      h('ul', {},
        h('li', {}, 'Ссылка блогера ведёт на сайт, сайт запоминает код и показывает его у цен. Покупатель вводит код на странице оплаты Dodo.'),
        h('li', {}, 'Скидка 20% — только на первый месяц Monthly Pro и только один раз на покупателя. Годовой план без скидки.'),
        h('li', {}, 'Покупки, продления, возвраты и отмены приходят из Dodo сами (уведомления + проверка при открытии этой страницы).'),
        h('li', {}, 'Кодом, которым уже пользовались, нельзя «переписать» на другого блогера.')));
  }

  // ---------------------------------------------------------------- dialogs
  function openDialog(title, fields, onSave) {
    dlg.textContent = '';
    var err = h('div', { class: 'adm-err' });
    var save = h('button', { class: 'btn primary sm', type: 'submit' }, 'Сохранить');
    var form = h('form', { method: 'dialog', novalidate: true, onsubmit: async function (e) {
      e.preventDefault();
      err.textContent = '';
      busy(save, true, 'Сохраняю…');
      var msg = await onSave();
      busy(save, false);
      if (msg) { err.textContent = msg; return; }
      dlg.close();
    } }, fields, err, h('div', { class: 'actions' },
      h('button', { class: 'btn ghost sm', type: 'button', onclick: function () { dlg.close(); } }, 'Отмена'), save));
    add(dlg, h('h3', {}, title), form);
    dlg.showModal();
    var first = dlg.querySelector('input');
    if (first) first.focus();
  }

  function rateDialog(c) {
    var rate = h('input', { class: 'adm-input', type: 'number', min: '0', max: '100', step: '0.5', value: String(c.rate_bps / 100) });
    var agreed = h('input', { type: 'checkbox', checked: c.rate_agreed });
    openDialog('Ставка для ' + c.code, [
      h('label', { class: 'adm-field' }, h('span', {}, 'Ставка, %'), rate),
      h('label', { class: 'adm-check' }, agreed, 'Ставка согласована с партнёром'),
    ], async function () {
      var r = await api({ action: 'set_rate', code: c.code, rate_percent: rate.value, agreed: agreed.checked });
      if (!r) return '';
      if (!r.ok) return r.data.error || 'Не получилось';
      toast('Ставка сохранена');
      load(false);
      return '';
    });
  }

  function payoutDialog(p) {
    var amount = h('input', { class: 'adm-input', inputmode: 'decimal', value: n(p.to_pay) > 0 ? String(n(p.to_pay)) : '' });
    var cur = h('input', { class: 'adm-input mono', maxlength: '3', value: p.currency || 'EUR' });
    var date = h('input', { class: 'adm-input', type: 'date', value: today() });
    var note = h('input', { class: 'adm-input', maxlength: '200', placeholder: 'например, за декабрь' });
    openDialog('Выплата: ' + p.partner, [
      h('label', { class: 'adm-field' }, h('span', {}, 'Сумма'), amount),
      h('label', { class: 'adm-field' }, h('span', {}, 'Валюта'), cur),
      h('label', { class: 'adm-field' }, h('span', {}, 'Дата выплаты'), date),
      h('label', { class: 'adm-field' }, h('span', {}, 'Заметка'), note),
    ], async function () {
      var r = await api({ action: 'payout', partner: p.partner, amount: amount.value, currency: cur.value, paid_on: date.value, note: note.value });
      if (!r) return '';
      if (!r.ok) return r.data.error || 'Не получилось';
      toast('Выплата отмечена');
      load(false);
      return '';
    });
  }

  async function downloadCsv(e) {
    var btn = e && e.currentTarget;
    busy(btn, true, 'Готовлю…');
    var r = await api({ action: 'csv' });
    busy(btn, false);
    if (!r) return;
    if (!r.res) return notice((r.data && r.data.error) || 'Не получилось', true);
    var blob = await r.res.blob();
    var m = (r.res.headers.get('content-disposition') || '').match(/filename="([^"]+)"/);
    var a = h('a', { href: URL.createObjectURL(blob), download: m ? m[1] : 'hushblock-partners.csv' });
    document.body.append(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  // ---------------------------------------------------------------- start
  (async function () {
    if (!S.supabaseUrl || !window.supabase) { notice('Не загрузилась настройка сайта.', true); return; }
    var s = await session();
    if (!s) return signInView();
    setWho(s.user.email);
    load(false);
  })();
})();
