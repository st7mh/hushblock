(function () {
  const S = window.SITE || {};
  const all = (sel) => document.querySelectorAll(sel);
  const RU = document.documentElement.lang === 'ru';
  const t = (en, ru) => (RU ? ru : en);
  all('.js-store').forEach((a) => {
    if (S.storeUrl) {
      a.href = S.storeUrl;
      a.target = '_blank';
      a.rel = 'noopener';
    } else {
      a.href = '#pricing';
    }
  });
  if (!S.storeUrl) all('.js-store-label').forEach((el) => (el.textContent = 'Coming soon to the Chrome Web Store'));
  // Windows download buttons go straight to the installer.
  const D = S.desktop || {};
  if (D.windowsUrl) all('.js-dl-win').forEach((a) => { a.href = D.windowsUrl; a.setAttribute('download', ''); });
  const M = D.mac || {};
  if (M.url) all('.js-dl-mac').forEach((a) => { a.href = M.url; a.setAttribute('download', ''); });
  // Mac visitors get the Mac download as the main button and card.
  // An iPad calls itself a Mac, but has a touch screen.
  const macLike = /Mac/i.test(navigator.platform || '');
  const onIOS = /iPhone|iPod|iPad/.test(navigator.userAgent) || (macLike && navigator.maxTouchPoints > 1);
  const onMac = macLike && !onIOS;
  if (onMac && M.url) {
    all('.js-hero-dl').forEach((a) => {
      a.href = M.url;
      a.setAttribute('download', '');
      const span = a.querySelector('span');
      if (span) span.textContent = t('Download free for Mac', 'Скачать бесплатно для Mac');
      const svg = document.querySelector('.js-mac-card .get-ic svg');
      const old = a.querySelector('svg');
      if (svg && old) old.replaceWith(svg.cloneNode(true));
    });
    const grid = document.querySelector('.get-grid');
    const card = document.querySelector('.js-mac-card');
    if (grid && card) {
      grid.insertBefore(card, grid.firstChild);
      grid.querySelectorAll('.get-card').forEach((c, i) => c.classList.toggle('main', i === 0));
    }
  }
  // iPhone and iPad app: App Store links everywhere, and visitors on them get it as the main button and card.
  const IOS = (S.ios || {}).url;
  if (IOS) {
    all('.js-ios').forEach((a) => { a.href = IOS; a.target = '_blank'; a.rel = 'noopener'; });
    if (onIOS) {
      const toStore = (a, label) => {
        a.href = IOS;
        a.removeAttribute('download');
        a.target = '_blank';
        a.rel = 'noopener';
        const span = a.querySelector('span');
        if (span) span.textContent = label; else a.textContent = label;
        const svg = document.querySelector('.js-ios-card .get-ic svg');
        const old = a.querySelector('svg');
        if (svg && old) old.replaceWith(svg.cloneNode(true));
      };
      all('.js-hero-dl').forEach((a) => toStore(a, t('Get it free on the App Store', 'Скачать бесплатно в App Store')));
      all('.js-final-dl').forEach((a) => toStore(a, t('Get it on the App Store', 'Открыть в App Store')));
      const grid = document.querySelector('.get-grid');
      const card = document.querySelector('.js-ios-card');
      if (grid && card) {
        grid.insertBefore(card, grid.firstChild);
        grid.querySelectorAll('.get-card').forEach((c, i) => c.classList.toggle('main', i === 0));
      }
    }
  }
  // Browser stores: show the ones that are live.
  const stores = S.stores || {};
  const names = { chrome: 'Chrome', edge: 'Edge', firefox: 'Firefox' };
  const live = Object.keys(names).filter((k) => stores[k]);
  all('.js-stores').forEach((box) => {
    live.forEach((k) => {
      const a = document.createElement('a');
      a.className = 'btn ghost sm';
      a.href = stores[k];
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = t('Add to ', 'Добавить в ') + names[k];
      box.append(a);
    });
  });
  all('.js-ext-tag').forEach((el) => (el.textContent = live.length ? t('Available now', 'Уже доступно') : t('In review', 'На проверке')));
  all('.js-ext-note').forEach((el) => (el.textContent = stores.chrome ? t('Works in Brave, Arc and Opera too.', 'Работает и в Brave, Arc, Opera.') : 'Chrome Web Store version is coming soon.'));
  ['edge', 'firefox', 'chrome'].forEach((k) => all('.js-store-' + k).forEach((a) => {
    if (stores[k]) { a.href = stores[k]; a.target = '_blank'; a.rel = 'noopener'; }
  }));
  // Signed in on the account page? Show that in the header instead of "Sign in".
  try {
    const ref = (S.supabaseUrl || '').replace(/^https:\/\//, '').split('.')[0];
    const raw = ref && localStorage.getItem('sb-' + ref + '-auth-token');
    const email = raw && (JSON.parse(raw).user || {}).email;
    if (email) {
      all('.nav-signin').forEach((a) => { a.textContent = t('Your account', 'Мой аккаунт'); a.title = email; });
      all('.js-acct-text').forEach((el) => { el.innerHTML = ''; const b = document.createElement('b'); b.textContent = t('Signed in as ', 'Ты вошёл как ') + email + '.'; el.append(b, t(' Open your account to turn on Pro in every app.', ' Открой аккаунт, чтобы включить Pro во всех приложениях.')); });
      all('.js-acct-btn').forEach((a) => (a.textContent = t('Your account', 'Мой аккаунт')));
    }
  } catch (e) { /* storage blocked: keep "Sign in" */ }
  all('.js-notify-mac').forEach((a) => S.email && (a.href = 'mailto:' + S.email + '?subject=' + encodeURIComponent('Notify me: Hushblock for Mac') + '&body=' + encodeURIComponent('Please email me when Hushblock for Mac is available.')));
  all('.js-email').forEach((a) => {
    if (S.email) {
      a.href = 'mailto:' + S.email;
      if (a.dataset.show !== undefined) a.textContent = S.email;
    } else a.removeAttribute('href');
  });
  all('.js-owner').forEach((el) => (el.textContent = S.owner || 'the Hushblock developer'));
  all('.js-price-month').forEach((el) => (el.textContent = S.priceMonth || el.textContent));
  all('.js-price-year').forEach((el) => (el.textContent = S.priceYear || el.textContent));
  all('.js-price-year-mo').forEach((el) => (el.textContent = S.priceYearPerMonth || el.textContent));
  all('.js-buy-month').forEach((a) => S.checkoutMonthly && (a.href = S.checkoutMonthly));
  all('.js-buy-year').forEach((a) => S.checkoutYearly && (a.href = S.checkoutYearly));
  all('.js-portal').forEach((a) => S.portalUrl && (a.href = S.portalUrl));
  all('.js-year').forEach((el) => (el.textContent = String(new Date().getFullYear())));

  // Partner links: hushblock.app/?code=HB-NAME-20. The code is remembered in this browser for
  // 30 days and shown next to the prices; the visit and a click on "Get Pro monthly" are counted
  // for that code (only the code and the day — no IP address, cookie or account).
  (function partnerCode() {
    const RX = /^HB-[A-Z0-9]{2,10}-20$/;
    const KEY = 'hb-partner-code';
    const TRACK = S.supabaseUrl ? S.supabaseUrl + '/functions/v1/partner-track' : '';
    const day = new Date().toISOString().slice(0, 10);
    const ping = (code, event) => {
      if (!TRACK) return;
      const k = 'hb-pc-' + event + '-' + code;
      try { if (localStorage.getItem(k) === day) return; localStorage.setItem(k, day); } catch (e) { /* storage blocked */ }
      try {
        // text/plain keeps this a simple request (no preflight); the server reads it as JSON.
        fetch(TRACK, { method: 'POST', mode: 'cors', keepalive: true, headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ code, event }) }).catch(() => {});
      } catch (e) { /* old browser */ }
    };
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { saved = null; }
    let fromUrl = '';
    try {
      const q = new URLSearchParams(location.search);
      fromUrl = (q.get('code') || q.get('ref') || '').trim().toUpperCase();
    } catch (e) { fromUrl = ''; }
    if (fromUrl && RX.test(fromUrl) && fromUrl.length <= 16) {
      saved = { code: fromUrl, at: Date.now() };
      try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch (e) { /* storage blocked */ }
      ping(fromUrl, 'visit');
    }
    if (!saved || !RX.test(saved.code || '') || Date.now() - (saved.at || 0) > 30 * 864e5) return;
    const code = saved.code;

    // Show the code above the prices, with a copy button.
    const prices = document.querySelector('#pricing .prices');
    if (prices && !document.querySelector('.js-partner-note')) {
      const note = document.createElement('div');
      note.className = 'js-partner-note';
      note.setAttribute('role', 'note');
      note.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:10px;margin:0 auto 18px;max-width:760px;padding:12px 16px;border-radius:14px;background:var(--brand-soft);color:var(--ink);border:1px solid color-mix(in srgb, var(--brand) 30%, transparent);font-size:15px;text-align:center';
      const text = document.createElement('span');
      const b = document.createElement('b');
      b.textContent = code;
      b.style.cssText = 'font-family:ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.02em';
      text.append(t('Your promo code ', 'Твой промокод '), b, t(' gives 20% off your first month of Pro monthly. Enter it at checkout under “Have a discount code?”.', ' даёт скидку 20% на первый месяц Pro. Введи его при оплате в поле для промокода.'));
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn ghost sm';
      btn.textContent = t('Copy code', 'Скопировать');
      btn.addEventListener('click', () => {
        const done = () => { btn.textContent = t('Copied', 'Скопировано'); setTimeout(() => (btn.textContent = t('Copy code', 'Скопировать')), 1800); };
        if (navigator.clipboard) navigator.clipboard.writeText(code).then(done, () => window.prompt(t('Copy your code:', 'Скопируй код:'), code));
        else window.prompt(t('Copy your code:', 'Скопируй код:'), code);
      });
      note.append(text, btn);
      prices.parentNode.insertBefore(note, prices);
    }
    all('.js-buy-month').forEach((a) => a.addEventListener('click', () => {
      ping(code, 'checkout');
      if (navigator.clipboard) navigator.clipboard.writeText(code).catch(() => {});
    }));
  })();
})();
