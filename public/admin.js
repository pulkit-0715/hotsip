(() => {
  const slug = location.pathname.split('/')[2];
  const API = `/api/c/${slug}/admin`;
  const $ = (id) => document.getElementById(id);
  const money = (p) => '₹' + (p / 100).toFixed(p % 100 ? 2 : 0);
  const h = (tag, attrs = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') el.className = v; else if (k === 'value') el.value = v; else if (k === 'checked') el.checked = !!v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(kid));
    return el;
  };
  async function api(path, method = 'GET', body) {
    const r = await fetch(API + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    if (r.status === 401) { showLogin(); throw new Error('login'); }
    const j = await r.json().catch(() => ({}));
    if (r.status === 403 && j.must_change_pin) { showSetPin(); throw new Error('login'); }
    if (r.status === 403) { showLogin(j.error); throw new Error('login'); }
    if (!r.ok) throw new Error(j.error || 'Something went wrong');
    return j;
  }
  const safe = (fn) => (...a) => Promise.resolve(fn(...a)).catch((e) => { if (e.message !== 'login') alert(e.message); });

  // ---------- PWA + login ----------
  $('mf').href = `/c/${slug}/admin/manifest.json`;
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  let installEvt = null;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; if (settings) renderSettings(); });

  function showLogin(msg) { if (!msg) { location.href = '/login'; return; } $('app').classList.add('hide'); $('setpin').classList.add('hide'); $('login').classList.remove('hide'); if (msg) $('lerr').textContent = msg; $('pin').focus(); closeStream(); }
  function showSetPin() { $('app').classList.add('hide'); $('login').classList.add('hide'); $('setpin').classList.remove('hide'); $('spin').focus(); closeStream(); }
  $('sbtn').onclick = async () => {
    $('serr').textContent = '';
    const r = await fetch(`${API}/settings`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ new_pin: $('spin').value }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { $('serr').textContent = j.error || 'Could not save'; return; }
    $('spin').value = ''; $('setpin').classList.add('hide'); start();
  };
  $('spin').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('sbtn').click(); });
  $('lbtn').onclick = async () => {
    $('lerr').textContent = '';
    const r = await fetch(`${API}/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pin: $('pin').value }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { $('lerr').textContent = j.error || 'Login failed'; return; }
    $('pin').value = ''; if (j.must_change_pin) showSetPin(); else start();
  };
  $('pin').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('lbtn').click(); });

  // ---------- tabs ----------
  document.querySelectorAll('.tabs button').forEach((b) => b.onclick = () => {
    document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('on', x === b));
    for (const t of ['orders', 'menu', 'offers', 'insights', 'settings']) $('t-' + t).classList.toggle('hide', t !== b.dataset.t);
    if (b.dataset.t === 'menu') loadMenu(); if (b.dataset.t === 'settings') loadSettings(); if (b.dataset.t === 'offers') loadOffers(); if (b.dataset.t === 'insights') loadInsights();
  });

  // ---------- sound + wake lock ----------
  let audio = null, soundOn = false, wake = null;
  function beep() {
    if (!audio) return;
    [0, 0.25, 0.5].forEach((t) => {
      const o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = 880; o.connect(g); g.connect(audio.destination);
      g.gain.setValueAtTime(0.0001, audio.currentTime + t); g.gain.exponentialRampToValueAtTime(0.6, audio.currentTime + t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + t + 0.2);
      o.start(audio.currentTime + t); o.stop(audio.currentTime + t + 0.22);
    });
  }
  async function keepAwake() { try { if ('wakeLock' in navigator) wake = await navigator.wakeLock.request('screen'); } catch {} }
  $('soundBtn').onclick = () => {
    soundOn = !soundOn;
    if (soundOn) { audio = audio || new (window.AudioContext || window.webkitAudioContext)(); audio.resume(); beep(); keepAwake(); }
    $('soundBtn').textContent = soundOn ? '🔔 Sound on' : '🔕 Sound off';
  };
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { if (soundOn) keepAwake(); refreshOrders(); } });
  // keep ringing every 8s while any order is still waiting to be started
  setInterval(() => { if (soundOn && orders.some((o) => o.status === 'new')) beep(); }, 8000);

  // ---------- live stream ----------
  let es = null;
  function closeStream() { if (es) { es.close(); es = null; } }
  function openStream() {
    closeStream();
    es = new EventSource(`${API}/stream`);
    es.onopen = () => { $('conn').textContent = 'live'; };
    es.onerror = () => { $('conn').textContent = 'reconnecting…'; };
    es.addEventListener('order', () => { refreshOrders().then(() => { if (soundOn) beep(); }); });
  }
  setInterval(() => { if (!$('app').classList.contains('hide') && !document.hidden) refreshOrders(); }, 10000);

  // ---------- orders ----------
  let orders = [], today = { n: 0, total: 0 };
  const ago = (iso) => { const m = Math.max(0, Math.round((Date.now() - new Date(iso)) / 60000)); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)}h ${m % 60}m ago`; };
  async function refreshOrders() {
    try { const j = await api('/orders'); orders = j.orders; today = j.today; renderOrders(); } catch {}
  }
  const setStatus = safe(async (id, status) => { await api(`/orders/${id}`, 'PATCH', { status }); await refreshOrders(); });

  function card(o) {
    const acts = [];
    if (o.status === 'new') acts.push(h('button', { class: 'btn sm warn', onclick: () => setStatus(o.id, 'preparing') }, 'Start preparing'), h('button', { class: 'btn sm ok', onclick: () => setStatus(o.id, 'ready') }, 'Ready'));
    if (o.status === 'preparing') acts.push(h('button', { class: 'btn sm ok', onclick: () => setStatus(o.id, 'ready') }, 'Ready for pickup'));
    if (o.status === 'ready') acts.push(h('button', { class: 'btn sm', onclick: () => setStatus(o.id, 'done') }, 'Picked up'));
    if (o.status === 'new') acts.push(h('button', { class: 'btn sm bad', onclick: () => { if (confirm(`Cancel order #${o.display_no}? Refund the customer from your Cashfree dashboard.`)) setStatus(o.id, 'cancelled'); } }, 'Cancel'));
    return h('div', { class: `card ord ${o.status}` },
      h('div', { class: 'row' }, h('div', { class: 'no' }, '#' + o.display_no), h('div', { style: 'text-align:right' }, h('b', {}, money(o.total_paise - (o.fee_paise || 0))), h('div', { class: 'meta' }, ago(o.paid_at)),
        o.fee_paise > 0 ? h('div', { class: 'meta' }, `customer paid ${money(o.total_paise)} incl. ${money(o.fee_paise)} fee`) : null,
        o.discount_paise > 0 ? h('div', { class: 'meta' }, `code ${o.discount_code}: −${money(o.discount_paise)}`) : null)),
      h('div', {}, h('b', {}, o.customer_name), ' · ', h('a', { href: 'tel:' + o.phone }, o.phone)),
      h('div', { class: 'meta' }, o.pickup === 'asap' ? 'Pickup: as soon as ready' : `Pickup at ${o.pickup}`),
      h('ul', {}, o.items.map((i) => h('li', {}, `${i.qty} × ${i.name}`))),
      o.note ? h('div', { class: 'note' }, 'Note: ' + o.note) : null,
      o.status === 'cancelled' ? h('div', { class: 'note' }, `CANCELLED${o.cancelled_by === 'customer' ? ' by the customer' : ''}. Refund ${money(o.total_paise)} from your Cashfree dashboard.`)
        : o.status === 'done' ? h('div', { class: 'meta' }, 'DONE') : h('div', { class: 'acts' }, acts));
  }
  function renderOrders() {
    const root = $('t-orders'); root.replaceChildren();
    root.append(h('div', { class: 'stat' }, h('span', {}, `Today: ${today.n} order${today.n === 1 ? '' : 's'}`), h('span', {}, money(today.total))));
    const active = orders.filter((o) => ['new', 'preparing', 'ready'].includes(o.status)).sort((a, b) => new Date(a.paid_at) - new Date(b.paid_at));
    const recent = orders.filter((o) => ['done', 'cancelled'].includes(o.status));
    if (!active.length) root.append(h('div', { class: 'card center mute' }, 'No active orders. New orders appear here with a beep.'));
    active.forEach((o) => root.append(card(o)));
    if (recent.length) { root.append(h('h2', { class: 'cat' }, 'Finished (last 12 hours)')); recent.forEach((o) => root.append(card(o))); }
  }

  // ---------- menu ----------
  function resizeImage(file, max = 480, type = 'image/jpeg') {
    return new Promise((ok, no) => {
      const img = new Image(), url = URL.createObjectURL(file);
      img.onload = () => {
        const r = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement('canvas'); c.width = Math.round(img.width * r); c.height = Math.round(img.height * r);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
        ok(type === 'image/png' ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.78));
      };
      img.onerror = () => no(new Error('Could not read that photo. Try a JPG or PNG.'));
      img.src = url;
    });
  }
  let menu = [];
  const loadMenu = safe(async () => { menu = await api('/menu'); if (window.__feePct === undefined) { try { window.__feePct = (await api('/settings')).fee_percent; } catch (e) { window.__feePct = 0; } } renderMenu(); });
  const patchItem = safe(async (id, body) => { await api(`/menu/${id}`, 'PATCH', body); });
  function renderMenu() {
    const root = $('t-menu'); root.replaceChildren();
    const cats = [...new Set(menu.map((m) => m.category))];
    const nm = h('input', { type: 'text', placeholder: 'Item name', maxlength: 80 });
    const pr = h('input', { type: 'number', placeholder: '₹', min: 0, step: '0.5', inputmode: 'decimal' });
    const cat = h('input', { type: 'text', placeholder: 'Category (e.g. Snacks)', list: 'cats', maxlength: 40 });
    const fresh = h('input', { type: 'checkbox' });
    const feePct = (window.__feePct || 0);
    const prev = h('div', { class: 'mute', style: 'font-size:12px;margin-top:4px' });
    pr.placeholder = 'Final MRP ₹';
    pr.addEventListener('input', () => { const v = Number(pr.value); prev.textContent = v > 0 ? `Customer pays ₹${(v * (1 + feePct / 100)).toFixed(2)} (MRP ₹${v} + ${feePct}% fee, added automatically)` : ''; });
    root.append(h('div', { class: 'card' }, h('b', {}, 'Add an item'),
      h('div', { class: 'mute', style: 'font-size:12px' }, 'Enter the final MRP, the price on your menu. The % fee is added at checkout automatically.'),
      h('div', { class: 'mrow', style: 'margin-top:8px' }, nm, pr), prev, cat, h('datalist', { id: 'cats' }, cats.map((c) => h('option', { value: c }))),
      h('label', { style: 'font-weight:500;display:flex;gap:6px;align-items:center' }, fresh, 'Made fresh when ordered (like chai)'),
      h('button', { class: 'btn', style: 'margin-top:10px', onclick: safe(async () => {
        await api('/menu', 'POST', { name: nm.value, price: pr.value, category: cat.value, is_fresh: fresh.checked }); await loadMenu();
      }) }, 'Add item')));
    for (const c of cats) {
      root.append(h('h2', { class: 'cat' }, c));
      const box = h('div', { class: 'card' });
      menu.filter((m) => m.category === c).forEach((m) => {
        const file = h('input', { type: 'file', accept: 'image/*', class: 'hide', onchange: safe(async (e) => {
          const f = e.target.files[0]; if (!f) return;
          const data = await resizeImage(f);
          await api(`/menu/${m.id}/image`, 'PUT', { data }); await loadMenu();
        }) });
        const thumb = h('div', { class: 'mthumb', title: 'Tap to add or change the photo', onclick: () => file.click() },
          m.has_image ? h('img', { src: `/img/${m.id}?v=${m.image_rev}`, alt: m.name }) : window.emojiFor(m.name, m.category), h('span', { class: 'cam' }, '📷'));
        box.append(h('div', { class: 'mitem' }, thumb, file, h('div', { class: 'mcol' },
          h('div', { class: 'mrow' },
            h('input', { type: 'text', value: m.name, maxlength: 80, onchange: (e) => patchItem(m.id, { name: e.target.value }) }),
            h('input', { type: 'number', value: (m.price_paise / 100), min: 0, step: '0.5', inputmode: 'decimal', onchange: (e) => patchItem(m.id, { price: e.target.value }) })),
          h('div', { class: 'mrow2' },
            (() => { const t = h('span', {}, m.available ? 'In stock' : 'Sold out'); return h('label', { class: 'sw', title: 'Switch off when this item runs out' }, h('input', { type: 'checkbox', checked: m.available, onchange: (e) => { t.textContent = e.target.checked ? 'In stock' : 'Sold out'; patchItem(m.id, { available: e.target.checked }); } }), h('i'), t); })(),
            h('label', {}, h('input', { type: 'checkbox', checked: m.is_fresh, onchange: (e) => patchItem(m.id, { is_fresh: e.target.checked }) }), 'Fresh'),
            m.has_image ? h('button', { class: 'linkbtn', onclick: safe(async () => { await api(`/menu/${m.id}/image`, 'DELETE'); await loadMenu(); }) }, 'Remove photo') : null,
            h('button', { class: 'btn sm bad', style: 'margin-left:auto', onclick: safe(async () => { if (confirm(`Delete ${m.name}?`)) { await api(`/menu/${m.id}`, 'DELETE'); await loadMenu(); } }) }, 'Delete')))));
      });
      root.append(box);
    }
  }

  // ---------- settings ----------
  let settings = null, isAdminView = false;
  const loadSettings = safe(async () => { settings = await api('/settings'); window.__feePct = settings.fee_percent; renderSettings(); });
  const save = safe(async (body, msg) => { await api('/settings', 'PATCH', body); if (msg) alert(msg); await loadSettings(); if (body.name) $('cname').textContent = body.name; });
  function renderSettings() {
    const s = settings, root = $('t-settings'); root.replaceChildren();
    const open = h('input', { type: 'checkbox', checked: s.is_open, onchange: (e) => save({ is_open: e.target.checked }) });
    const prep = h('input', { type: 'number', value: s.prep_minutes, min: 5, max: 120 });
    const name = h('input', { type: 'text', value: s.name, maxlength: 60 });
    root.append(h('div', { class: 'card' },
      h('label', { style: 'display:flex;gap:8px;align-items:center;margin:0' }, open, 'Accepting online orders'),
      h('label', {}, 'Cafe name'), name,
      h('label', {}, 'Usual preparation time (minutes)'), prep,
      h('button', { class: 'btn sm', style: 'margin-top:12px', onclick: () => save({ name: name.value, prep_minutes: Number(prep.value) }, 'Saved') }, 'Save')));

    // shop details: online payment fee, contact details for the website pages, logo
    const fee = h('input', { type: 'number', value: s.fee_percent, min: 0, max: 5, step: '0.1', inputmode: 'decimal' });
    const ph = h('input', { type: 'tel', value: s.contact_phone, placeholder: 'Cafe phone number', maxlength: 15 });
    const em = h('input', { type: 'text', value: s.contact_email, placeholder: 'Cafe email address', maxlength: 120, autocapitalize: 'off' });
    const ad = h('textarea', { rows: 3, maxlength: 300, placeholder: 'Full cafe address (street, area, city, PIN code)' }, s.address);
    const ig = h('input', { type: 'text', value: s.instagram, placeholder: 'mycafe', maxlength: 60, autocapitalize: 'off' });
    const ac = h('input', { type: 'checkbox', checked: s.allow_cancel });
    const mp = h('input', { type: 'text', value: s.map_url, placeholder: 'Paste Google Maps link (optional)', maxlength: 300, autocapitalize: 'off' });
    const lf = h('input', { type: 'file', accept: 'image/*', class: 'hide', onchange: safe(async (e) => {
      const f = e.target.files[0]; if (!f) return;
      await api('/logo', 'PUT', { data: await resizeImage(f, 256, 'image/png') }); await loadSettings();
    }) });
    root.append(h('div', { class: 'card' }, h('b', {}, 'Online payment fee'),
      h('p', { class: 'mute', style: 'font-size:13px;margin:6px 0' }, 'You only enter each item\'s final MRP (the price on your menu). Hotsip works out this % itself and adds it on a separate line at checkout, so you never calculate anything and you receive the full MRP. The payment gateway (Cashfree) charges its own fee, so check your Cashfree plan and set a % that covers it. Use 0 for no fee.'),
      h('div', { class: 'row' }, fee, h('span', {}, '%')),
      h('label', {}, 'Contact details (shown on the Contact us page; Cashfree checks these)'), ph, em, ad,
      h('label', {}, 'Logo'),
      h('div', { class: 'row', style: 'justify-content:flex-start' }, s.logo ? h('img', { src: s.logo, alt: 'logo', style: 'width:56px;height:56px;border-radius:50%;flex:none' }) : null,
        lf, h('button', { class: 'btn sm sec', style: 'flex:none', onclick: () => lf.click() }, s.logo ? 'Change logo' : 'Upload logo'),
        s.logo ? h('button', { class: 'linkbtn', style: 'flex:none', onclick: safe(async () => { await api('/logo', 'DELETE'); await loadSettings(); }) }, 'Remove') : null),
      h('label', {}, 'Location link (Google Maps → your cafe → Share → Copy link). If empty, we link to your address.'), mp,
      h('label', {}, 'Instagram username (optional, shown to customers)'), ig,
      h('label', { style: 'display:flex;gap:8px;align-items:center;font-weight:500' }, ac, 'Let customers cancel their order until you start preparing it (you refund them yourself)'),
      h('button', { class: 'btn sm', style: 'margin-top:12px', onclick: () => save({ fee_percent: Number(fee.value), contact_phone: ph.value, contact_email: em.value, address: ad.value, instagram: ig.value, map_url: mp.value, allow_cancel: ac.checked }, 'Saved') }, 'Save'),
      h('p', { style: 'font-size:13px;margin:12px 0 0' }, 'Pages for Cashfree website verification: ',
        ['about', 'contact', 'pricing', 'terms', 'privacy', 'refund', 'shipping'].map((k, i) => [i ? ', ' : '', h('a', { href: `/c/${slug}/${k}`, target: '_blank' }, k)]).flat())));

    root.append(h('div', { class: 'card qrcard' }, h('b', {}, 'Your cafe\'s QR code'),
      h('p', { class: 'mute', style: 'font-size:13px;margin:6px 0' }, 'Print this and place it on your tables or counter. Customers scan it to open your menu and order.'),
      h('img', { src: `/c/${slug}/qr.svg`, alt: 'Cafe QR code' }),
      h('div', { class: 'acts', style: 'justify-content:center' }, h('a', { class: 'btn sm', href: `/c/${slug}/qr`, target: '_blank', style: 'text-decoration:none' }, 'Open printable poster'),
        h('a', { class: 'btn sm sec', href: `/c/${slug}/qr.svg`, download: `${slug}-qr.svg`, style: 'text-decoration:none' }, 'Download QR'))));

    if (s.built_by) root.append(h('div', { class: 'card' }, h('b', {}, 'Technical support'),
      h('p', { style: 'margin:6px 0 0;font-size:14px' }, `This website was built and is looked after by ${s.built_by.name}.`),
      s.built_by.contact ? h('p', { style: 'margin:6px 0 0;font-size:14px' }, 'For website problems, contact: ', h('b', {}, s.built_by.contact)) : null,
      h('p', { class: 'mute', style: 'margin:6px 0 0;font-size:13px' }, 'Orders, payments and menu questions go to the cafe, not here.')));

    root.append(h('div', { class: 'card' }, h('b', {}, 'Your data'),
      h('p', { class: 'mute', style: 'font-size:14px;margin:6px 0' }, 'Download all your orders as a spreadsheet file (no customer names or phone numbers).'),
      h('a', { class: 'btn sm sec', style: 'text-decoration:none;display:inline-block', href: `${API}/export/orders.csv` }, 'Download orders (CSV)')));

    // install
    const inst = h('div', { class: 'card' }, h('b', {}, 'Use this like an app'));
    if (installEvt) inst.append(h('button', { class: 'btn sm', style: 'margin-top:8px', onclick: () => { installEvt.prompt(); installEvt = null; } }, 'Install on this phone'));
    inst.append(h('p', { class: 'mute', style: 'font-size:14px' }, 'Android Chrome: menu ⋮ → "Add to Home screen". iPhone Safari: Share → "Add to Home Screen". Then turn Sound on at the top and keep the screen awake while open.'));
    inst.append(h('a', { href: `/c/${slug}/qr`, target: '_blank' }, 'Open printable QR poster'));
    root.append(inst);

    // payments
    const kid = h('input', { type: 'text', value: s.cf_app_id, placeholder: 'Cashfree App ID', autocapitalize: 'off' });
    const ksec = h('input', { type: 'password', placeholder: s.has_secret ? '•••••• saved (type to replace)' : 'Cashfree Secret Key' });
    root.append(h('div', { class: 'card' }, h('b', {}, 'Online payments (Cashfree): '), h('b', { style: 'color:' + (s.mode === 'live' ? 'var(--ok)' : 'var(--warn)') }, s.mode === 'live' ? 'LIVE' : s.mode === 'test' ? 'TEST MODE' : 'DEMO (no real payments)'),
      h('label', {}, 'Cashfree App ID'), kid, h('label', {}, 'Cashfree Secret Key'), ksec,
      h('p', { class: 'mute', style: 'font-size:13px;word-break:break-all' }, 'Cashfree webhook URL (event: Payment Success, optional but recommended): ' + s.webhook_url),
      h('div', { class: 'acts' },
        h('button', { class: 'btn sm', onclick: () => save({ cf_app_id: kid.value, cf_secret: ksec.value }, 'Payment settings saved') }, 'Save payment settings'),
        s.cf_app_id ? h('button', { class: 'btn sm bad', onclick: () => confirm('Remove payment keys and go back to demo mode?') && save({ clear_gateway: true }) }, 'Remove keys') : null)));

    if (s.telegram_available) {
      const tg = h('input', { type: 'text', value: s.telegram_chat_id, placeholder: 'Telegram chat id' });
      root.append(h('div', { class: 'card' }, h('b', {}, 'Telegram backup alerts'), h('label', {}, 'Chat id'), tg,
        h('button', { class: 'btn sm', style: 'margin-top:10px', onclick: () => save({ telegram_chat_id: tg.value }, 'Saved') }, 'Save')));
    }
    const cp = h('input', { type: 'password', inputmode: 'numeric', maxlength: 8, placeholder: 'Current password', autocomplete: 'current-password' });
    const np = h('input', { type: 'password', inputmode: 'numeric', maxlength: 8, placeholder: 'New password (4-8 digits)', autocomplete: 'new-password' });
    if (isAdminView) {
      const ai = s.admin_info || {};
      root.append(h('div', { class: 'card' }, h('b', {}, 'Owner login (admin view)'),
        h('p', { style: 'margin:8px 0;font-size:16px' }, 'Cafe ID: ', h('b', {}, ai.slug || slug), h('br'),
          ai.temp_password ? ['Password: ', h('b', {}, ai.temp_password), h('span', { class: 'mute', style: 'font-size:13px' }, ' (temporary: the owner has not set their own yet)')]
            : h('span', { class: 'mute', style: 'font-size:14px' }, 'Password: chosen by the owner, so it is private. Reset it below if they need a new one.')),
        h('div', { class: 'acts' },
          h('button', { class: 'btn sm', onclick: safe(async () => {
            if (!confirm('Reset this cafe\'s password? The old one stops working.')) return;
            const r = await fetch(`/api/platform/cafes/${slug}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reset_pin: true }) });
            const j = await r.json(); if (!r.ok) throw new Error(j.error || 'Could not reset');
            prompt(`New temporary password for ${slug}. Copy it and send it to the owner (they will choose their own at first login):`, j.pin); await loadSettings();
          }) }, 'Reset password'),
          h('button', { class: 'btn sm bad', onclick: safe(async () => {
            const t = prompt(`Permanently delete this cafe with its menu and orders?\n\nType the cafe ID (${slug}) to confirm:`);
            if (t === null) return; if (t.trim().toLowerCase() !== slug) return alert('That did not match, so nothing was deleted.');
            const r = await fetch(`/api/platform/cafes/${slug}`, { method: 'DELETE' }); if (!r.ok) throw new Error('Could not delete');
            location.href = '/platform';
          }) }, 'Delete cafe'))),
        h('div', { class: 'card' }, h('b', {}, 'Payments (admin)'), h('p', { class: 'mute', style: 'font-size:13px;margin:6px 0' }, 'Enter the cafe\'s Cashfree keys in the "Online payments" card above and save. Real payments start straight away and demo mode ends.')));
      return;
    }
    root.append(h('div', { class: 'card' }, h('b', {}, 'Change password'), h('p', { class: 'mute', style: 'font-size:13px;margin:6px 0' }, 'Forgot it? Log out and use "Forgot your password?" on the log in page.'), cp, np,
      h('button', { class: 'btn sm', style: 'margin-top:10px', onclick: () => save({ current_pin: cp.value, new_pin: np.value }, 'Password changed') }, 'Change password'),
      h('button', { class: 'btn sm sec', style: 'margin:10px 0 0 8px', onclick: async () => { await fetch(`${API}/logout`, { method: 'POST' }); showLogin(); } }, 'Log out')));
    const dp = h('input', { type: 'password', placeholder: 'Enter your password to confirm', autocomplete: 'current-password' });
    root.append(h('div', { class: 'card danger' }, h('b', {}, 'Delete this cafe'),
      h('p', { class: 'mute', style: 'font-size:13px;margin:6px 0' }, 'This permanently deletes your cafe, menu, offers and order history, and your QR code stops working. It cannot be undone.'), dp,
      h('button', { class: 'btn sm bad', style: 'margin-top:10px', onclick: safe(async () => {
        if (!dp.value) return alert('Please enter your password first.');
        if (!confirm(`Permanently delete ${s.name}? This cannot be undone.`)) return;
        await api('/delete', 'POST', { pin: dp.value }); alert('Your cafe has been deleted.'); location.href = '/';
      }) }, 'Delete my cafe')));
  }

  // ---------- offers & FAQ ----------
  const loadOffers = safe(async () => {
    const [codes, faqs] = await Promise.all([api('/discounts'), api('/faqs')]);
    const root = $('t-offers'); root.replaceChildren();
    const mode = h('select', {}, h('option', { value: 'auto' }, 'Automatic: applied to every order'), h('option', { value: 'code' }, 'Code: customer types it at checkout'));
    const code = h('input', { type: 'text', placeholder: 'Code, e.g. WELCOME10', maxlength: 20, autocapitalize: 'characters' });
    const kind = h('select', {}, h('option', { value: 'percent' }, '% off'), h('option', { value: 'flat' }, '₹ off'));
    const val = h('input', { type: 'number', placeholder: 'Amount', min: 1, inputmode: 'decimal' });
    const min = h('input', { type: 'number', placeholder: 'Minimum order ₹ (optional)', min: 0, inputmode: 'decimal' });
    const max = h('input', { type: 'number', placeholder: 'Max uses (optional)', min: 1, inputmode: 'numeric' });
    const st = h('input', { type: 'datetime-local' }), en = h('input', { type: 'datetime-local' });
    const vis = h('input', { type: 'checkbox', checked: true });
    const codeBits = h('div', { class: 'hide' }, code, h('label', { style: 'display:flex;gap:8px;align-items:center;font-weight:500;margin-top:8px' }, vis, 'Show this code to customers (they can tap it at checkout)'));
    mode.onchange = () => codeBits.classList.toggle('hide', mode.value === 'auto');
    const iso = (v) => (v ? new Date(v).toISOString() : '');
    root.append(h('div', { class: 'card' }, h('b', {}, 'Offers and discounts'),
      h('p', { class: 'mute', style: 'font-size:13px;margin:6px 0' }, 'An automatic offer shows on your customers\' menu and is applied to their order by itself, for as long as you set. A code is typed in by the customer. Only the best single discount applies. The online payment fee is worked out after the discount.'),
      mode, codeBits, h('div', { class: 'mrow', style: 'margin-top:8px;grid-template-columns:110px 1fr' }, kind, val), min, max,
      h('label', {}, 'Starts (leave empty to start now)'), st, h('label', {}, 'Ends (leave empty to run until you stop it)'), en,
      h('button', { class: 'btn sm', style: 'margin-top:10px', onclick: safe(async () => { await api('/discounts', 'POST', { mode: mode.value, code: code.value, kind: kind.value, value: val.value, min_order: min.value, max_uses: max.value, visible: vis.checked, starts_at: iso(st.value), ends_at: iso(en.value) }); await loadOffers(); }) }, 'Add offer')));
    const fmt = (iso) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
    codes.forEach((c) => {
      const now = Date.now(), notYet = c.starts_at && new Date(c.starts_at) > now, over = c.ends_at && new Date(c.ends_at) <= now;
      const state = !c.active ? 'PAUSED' : over ? 'ENDED' : notYet ? 'SCHEDULED' : 'LIVE';
      root.append(h('div', { class: 'card' },
        h('div', { class: 'row' }, h('b', {}, c.auto_apply ? 'Automatic offer' : c.code), h('span', {}, c.kind === 'percent' ? `${c.value}% off` : `${money(c.value)} off`)),
        h('div', { class: 'meta mute', style: 'font-size:13px' }, `${state} · ${c.auto_apply ? 'applied automatically' : c.visible ? 'code shown to customers' : 'secret code'} · used ${c.uses}${c.max_uses ? ' of ' + c.max_uses : ''} times${c.min_order_paise ? ' · min order ' + money(c.min_order_paise) : ''}${c.starts_at ? ' · from ' + fmt(c.starts_at) : ''}${c.ends_at ? ' · until ' + fmt(c.ends_at) : ''}`),
        h('div', { class: 'acts' },
          h('button', { class: 'btn sm sec', onclick: safe(async () => { await api(`/discounts/${c.id}`, 'PATCH', { active: !c.active }); await loadOffers(); }) }, c.active ? 'Pause' : 'Turn on'),
          c.auto_apply ? null : h('button', { class: 'btn sm sec', onclick: safe(async () => { await api(`/discounts/${c.id}`, 'PATCH', { visible: !c.visible }); await loadOffers(); }) }, c.visible ? 'Hide from customers' : 'Show to customers'),
          h('button', { class: 'btn sm bad', onclick: safe(async () => { if (confirm('Delete this offer?')) { await api(`/discounts/${c.id}`, 'DELETE'); await loadOffers(); } }) }, 'Delete'))));
    });

    const fq = h('input', { type: 'text', placeholder: 'Question, e.g. Do you have vegan options?', maxlength: 150 });
    const fa = h('textarea', { rows: 3, placeholder: 'Answer', maxlength: 600 });
    root.append(h('h2', { class: 'cat' }, 'Customer FAQ'),
      h('div', { class: 'card' }, h('p', { class: 'mute', style: 'font-size:13px;margin:0 0 8px' }, 'Common questions (how to order, pickup, payment, who to contact) are already answered for you. Add your own below. Customers see them on your FAQ page.'),
        fq, fa, h('button', { class: 'btn sm', style: 'margin-top:10px', onclick: safe(async () => { await api('/faqs', 'POST', { question: fq.value, answer: fa.value }); await loadOffers(); }) }, 'Add question'),
        h('p', { style: 'font-size:13px;margin:10px 0 0' }, h('a', { href: `/c/${slug}/faq`, target: '_blank' }, 'See your FAQ page'))));
    faqs.forEach((f) => root.append(h('div', { class: 'card' }, h('b', {}, f.question), h('p', { style: 'margin:6px 0' }, f.answer),
      h('button', { class: 'btn sm bad', onclick: safe(async () => { await api(`/faqs/${f.id}`, 'DELETE'); await loadOffers(); }) }, 'Delete'))));
  });

  // ---------- insights (paid add-on) ----------
  const loadInsights = safe(async () => {
    const root = $('t-insights'); root.replaceChildren();
    const me = await api('/me');
    if (!me.insights.enabled && !isAdminView) {
      root.append(h('div', { class: 'card' }, h('h2', { style: 'font-size:22px;margin:0 0 6px' }, 'Insights'),
        h('p', { class: 'mute', style: 'font-size:14px' }, 'See how your cafe is doing: daily sales, your best-selling items, your busiest hours, repeat customers and the effect of your offers.'),
        h('p', { class: 'mute', style: 'font-size:14px' }, 'Insights is a paid add-on. Send a request and the Hotsip team will contact you about it.'),
        me.insights.requested
          ? h('div', { class: 'banner live', style: 'margin-top:10px' }, '✓ Request sent. We will contact you soon.')
          : h('button', { class: 'btn', style: 'margin-top:10px', onclick: safe(async () => { await api('/insights/request', 'POST'); await loadInsights(); }) }, 'Request access')));
      return;
    }
    const d = await api('/insights');
    const inr = (p) => '₹' + Math.round(p / 100).toLocaleString('en-IN');
    const hr = (n) => `${n % 12 || 12}${n < 12 ? 'am' : 'pm'}`;
    const DOW = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const kpi = (l, v) => h('div', { class: 'kpi' }, h('small', {}, l), h('b', {}, v));
    if (!me.insights.enabled) root.append(h('div', { class: 'banner demo' }, 'This add-on is not unlocked for the cafe (you are seeing it as admin).'));
    const max = Math.max(1, ...d.daily.map((x) => x.paise));
    const topH = [...d.hours].sort((a, b) => b.n - a.n).slice(0, 3), topD = [...d.weekdays].sort((a, b) => b.n - a.n)[0];
    root.append(
      h('div', { class: 'kpis' }, kpi('Today', `${inr(d.t_paise)} · ${d.t_orders} orders`), kpi('Last 7 days', `${inr(d.w_paise)} · ${d.w_orders} orders`),
        kpi('Last 30 days', `${inr(d.m_paise)} · ${d.m_orders} orders`), kpi('Average order', d.m_orders ? inr(d.m_paise / d.m_orders) : '–'),
        kpi('Returning customers', d.customers ? `${Math.round((d.returning / d.customers) * 100)}% (${d.returning} of ${d.customers})` : '–'), kpi('Discounts given', `${inr(d.m_disc)} on ${d.m_disc_orders} orders`)),
      h('div', { class: 'card', style: 'margin-top:12px' }, h('b', {}, 'Sales, last 14 days'),
        h('div', { class: 'bars' }, d.daily.map((x) => h('div', { title: `${x.day}: ${inr(x.paise)} (${x.orders} orders)`, style: `height:${Math.max(2, Math.round((x.paise / max) * 100))}%` }))),
        h('div', { class: 'bars-l' }, d.daily.map((x) => h('span', {}, x.day.slice(8))))),
      h('div', { class: 'card' }, h('b', {}, 'Best sellers (30 days)'),
        d.top.length ? h('ol', { style: 'margin:8px 0 0;padding-left:20px' }, d.top.map((t) => h('li', {}, `${t.name} (${t.qty})`))) : h('p', { class: 'mute' }, 'No orders yet.')),
      h('div', { class: 'card' }, h('b', {}, 'Busiest times (30 days)'),
        h('p', { style: 'margin:8px 0 0' }, topH.length ? `Peak hours: ${topH.map((x) => `${hr(x.hr)} to ${hr((x.hr + 1) % 24)}`).join(', ')}` : 'Not enough orders yet.'),
        topD ? h('p', { style: 'margin:4px 0 0' }, `Busiest day: ${DOW[topD.dow]}`) : null),
      h('p', { class: 'mute', style: 'font-size:12px' }, 'Sales are the cafe\'s share: they leave out the online payment fee paid by customers. Figures use paid orders only.'));
  });

  // ---------- boot ----------
  async function start() {
    try {
      const me = await api('/me');
      $('login').classList.add('hide'); $('app').classList.remove('hide');
      isAdminView = !!me.as_admin;
      if (isAdminView && !$('abar')) $('app').prepend(h('div', { class: 'adminbar', id: 'abar' }, h('span', {}, 'Viewing as Hotsip admin'), h('a', { href: '/platform' }, '← Back to admin dashboard')));
      $('cname').textContent = me.name; document.title = `${me.name} - Orders`;
      await refreshOrders(); openStream();
    } catch { /* showLogin already called on 401 */ }
  }
  start().then(() => { if (location.hash === '#settings') document.querySelector('[data-t=settings]').click(); });
})();
