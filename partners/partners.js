/* Hushblock partner report (owner only). The data comes from the partner-report Edge
   Function, which checks the signed-in account against OWNER_EMAILS. Nothing private is
   in this page itself. DOM is built from text nodes only. */
(function () {
  'use strict';
  var S = window.SITE || {};
  var sb = window.supabase.createClient(S.supabaseUrl, S.supabaseKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
  });
  var $ = function (id) { return document.getElementById(id); };
  var LABELS = {
    partner: 'Партнёр', code: 'Код', code_status: 'Статус кода', rate_status: 'Ставка',
    currency: 'Валюта', first_paid_subscriptions: 'Первые оплаты', payments_total: 'Оплачено',
    taxes: 'Налоги', refunds_and_chargebacks: 'Возвраты и списания', commission_base: 'База',
    commission: 'Комиссия', commission_status: 'Статус', renewals: 'Продления',
    renewals_total: 'Сумма продлений', paid_out: 'Выплачено',
    adjustment_after_last_payout: 'Корректировка после выплаты', last_payout_on: 'Последняя выплата',
    to_pay: 'К выплате',
  };
  var COLS = Object.keys(LABELS);

  function msg(t) { $('msg').textContent = t; $('msg').hidden = !t; }

  async function token() {
    var s = (await sb.auth.getSession()).data.session;
    return s ? s.access_token : null;
  }

  async function call(format) {
    var t = await token();
    if (!t) {
      msg('');
      var p = $('msg');
      p.hidden = false;
      p.textContent = 'Войдите в аккаунт владельца: ';
      var a = document.createElement('a');
      a.href = '../account/';
      a.textContent = 'hushblock.app/account';
      p.append(a);
      return null;
    }
    var url = S.supabaseUrl + '/functions/v1/partner-report?env=' + encodeURIComponent($('env').value) + (format ? '&format=' + format : '');
    var r = await fetch(url, { headers: { Authorization: 'Bearer ' + t, apikey: S.supabaseKey } });
    if (!r.ok) {
      var e = {};
      try { e = await r.json(); } catch (x) { /* not JSON */ }
      msg(r.status === 403 ? 'Этот отчёт доступен только владельцу.' : (e.error || 'Ошибка ' + r.status));
      return null;
    }
    return r;
  }

  function cellText(row, c) {
    var v = row[c];
    if (v === null || v === undefined) return '';
    if (c === 'rate_status') return (row.rate_percent != null ? row.rate_percent + '% ' : '') + (v === 'agreed' ? 'согласована' : 'предварительная');
    if (c === 'commission_status') return v === 'final' ? 'итог' : v === 'preliminary' ? 'предварительно' : 'без партнёра';
    return String(v);
  }

  async function load() {
    msg('Загрузка…');
    var r = await call('');
    if (!r) return;
    var data = await r.json();
    var table = $('table');
    table.textContent = '';
    var head = table.createTHead().insertRow();
    COLS.forEach(function (c) { var th = document.createElement('th'); th.textContent = LABELS[c]; head.append(th); });
    var body = table.createTBody();
    data.rows.forEach(function (row) {
      var tr = body.insertRow();
      if (row.row_type === 'partner_total') tr.className = 'total';
      COLS.forEach(function (c) {
        var td = tr.insertCell();
        td.textContent = row.row_type === 'partner_total' && c === 'code' ? 'Итого' : cellText(row, c);
        if (c === 'commission' && row.commission_status === 'preliminary') td.className = 'pre';
      });
    });
    table.hidden = false;
    msg(data.rows.length ? '' : 'Продаж по кодам пока нет.');
  }

  async function downloadCsv() {
    var r = await call('csv');
    if (!r) return;
    var blob = await r.blob();
    var name = (r.headers.get('content-disposition') || '').match(/filename="([^"]+)"/);
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name ? name[1] : 'hushblock-partners.csv';
    document.body.append(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  $('reload').addEventListener('click', load);
  $('env').addEventListener('change', load);
  $('csv').addEventListener('click', downloadCsv);
  load();
})();
