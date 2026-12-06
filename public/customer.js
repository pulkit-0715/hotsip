(() => {
  const slug = location.pathname.split('/')[2];
  const $ = (id) => document.getElementById(id);
  const money = (p) => '₹' + (p / 100).toFixed(p % 100 ? 2 : 0);
  const h = (tag, attrs = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') el.className = v; else if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v);
    }
    for (const kid of kids.flat()) if (kid != null) el.append(kid.nodeType ? kid : document.createTextNode(kid));
    return el;
  };

  let cafe, items = [], cart = {}, step = 'menu', busy = false, hasDiscounts = false, offers = [], disc = null; // disc = { code, paise }

  // ---- save to home screen: a small dismissible prompt (Android: one-tap install; iPhone: how-to)
  { const mf = document.createElement('link'); mf.rel = 'manifest'; mf.href = `/c/${slug}/manifest.webmanifest`; document.head.append(mf); }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  let installEv = null;
  const isInstalled = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  function showInstall() {
    if (!cafe || cafe.not_live || $('a2hs') || isInstalled()) return;
    const key = 'a2hs_' + slug;
    try { if (Date.now() - Number(localStorage.getItem(key) || 0) < 30 * 864e5) return; } catch { /* storage blocked */ }
    const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
    if (!installEv && !ios) return;
    const bar = h('div', { class: 'banner a2hs', id: 'a2hs' },
      h('span', {}, ios ? 'Order faster next time: tap Share, then "Add to Home Screen".' : `Add ${cafe.name} to your home screen for quick ordering.`),
      installEv ? h('button', { class: 'btn sm', onclick: async () => { installEv.prompt(); await installEv.userChoice.catch(() => {}); installEv = null; bar.remove(); } }, 'Add') : null,
      h('button', { class: 'linkbtn', 'aria-label': 'Dismiss', onclick: () => { try { localStorage.setItem(key, String(Date.now())); } catch { /* ignore */ } bar.remove(); } }, '✕'));
    $('banners').append(bar);
  }
  addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEv = e; setTimeout(showInstall, 2500); });

  async function load() {
    const r = await fetch(`/api/c/${slug}/menu`);
    if (!r.ok) { $('cafeName').textContent = 'Cafe not found'; $('barM').textContent = 'Not available'; return; }
    const j = await r.json();
    cafe = j.cafe; items = j.items; hasDiscounts = !!j.has_discounts; offers = j.offers || [];
    document.title = `${cafe.name} - Order ahead`;
    $('cafeName').textContent = cafe.name;
    if (cafe.logo) { const lg = $('logo'); lg.src = cafe.logo; lg.alt = cafe.name + ' logo'; lg.hidden = false; }
    window.legalFooter($('legal'), slug, j.built_by, cafe.instagram);
    if (cafe.not_live) { // a cafe still in demo mode: customers never see its menu
      $('chips').replaceChildren(); $('menu').replaceChildren(h('div', { class: 'card', style: 'text-align:center;padding:30px 18px' }, h('div', { style: 'font-size:40px' }, '☕'), h('h2', { style: 'margin:8px 0' }, 'Opening soon'), h('p', { class: 'mute' }, 'This cafe is not taking online orders yet. Please check back soon.')));
      return;
    }
    setTimeout(showInstall, 3000);
    const chips = $('chips');
    chips.append(h('span', { class: 'chip' + (cafe.is_open ? '' : ' closed') }, h('span', { class: 'dot' }), cafe.is_open ? 'Taking orders' : 'Closed right now'),
      h('span', { class: 'chip' }, `⏱ ready in ~${cafe.prep_minutes} min`), h('span', { class: 'chip' }, 'Pay online'),
      ...(cafe.map ? [h('a', { class: 'chip', href: cafe.map, target: '_blank', rel: 'noopener', style: 'text-decoration:none;color:#fff' }, '📍 Directions')] : []));
    const b = $('banners');
    if (!cafe.is_open) b.append(h('div', { class: 'banner closed' }, cafe.paused ? 'This cafe is temporarily unavailable for online orders.' : 'The cafe is not taking online orders right now.'));
    if (cafe.mode === 'demo') b.append(h('div', { class: 'banner demo' }, 'Demo mode: no real money is charged.'));
    if (cafe.mode === 'test') b.append(h('div', { class: 'banner demo' }, 'Test mode: use Cashfree test payments only.'));
    try { // an order still in progress? link back to it
      const last = localStorage.getItem('cafe_last_order');
      if (last) {
        const o = await (await fetch(`/api/orders/${last}`)).json();
        if (o && o.cafe_slug === slug && ['new', 'preparing', 'ready'].includes(o.status)) {
          const label = { new: 'received', preparing: 'being prepared', ready: 'ready for pickup' }[o.status];
          b.append(h('a', { href: `/o/${last}`, class: 'banner live', style: 'display:block;text-decoration:none' }, `Your order #${o.display_no} is ${label}. Tap to view →`));
        }
      }
    } catch {}
    offers.filter((o) => o.auto_apply).forEach((o) => b.append(h('div', { class: 'banner live' }, '🏷️ ', h('b', {}, offerText(o)), ' on your order. Applied automatically at checkout.' + (o.ends_at ? ' Ends ' + endText(o.ends_at) + '.' : ''))));
    if (codeOffers().length) b.append(h('div', { class: 'banner live' }, '🏷️ Offers: ', codeOffers().map((o, i) => [i ? ' · ' : '', h('b', {}, o.code), ' ' + offerText(o)]).flat(), ' (apply at checkout)'));
    $('phone').value = localStorage.getItem('cafe_phone') || '';
    $('name').value = localStorage.getItem('cafe_name') || '';
    const sb = h('input', { type: 'search', id: 'search', placeholder: '🔍 Search the menu', 'aria-label': 'Search the menu', style: 'margin:10px 0' });
    sb.addEventListener('input', () => { query = sb.value; buildCats(); renderMenu(); });
    $('menu').before(sb);
    buildCats(); renderMenu(); update();
  }

  let query = '';
  const shown = () => { const t = query.trim().toLowerCase(); return t ? items.filter((i) => (i.name + ' ' + i.category).toLowerCase().includes(t)) : items; };
  const codeOffers = () => offers.filter((o) => !o.auto_apply);
  const endText = (iso) => { const d = new Date(iso), n = new Date(), same = d.toDateString() === n.toDateString(); return (same ? 'today at ' : 'on ' + d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) + ' at ') + d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }); };
  const offerText = (o) => (o.kind === 'percent' ? `${o.value}% off` : `${money(o.value)} off`) + (o.min_order_paise ? `, min ${money(o.min_order_paise)}` : '');
  const cats = () => [...new Set(shown().map((i) => i.category))];
  function buildCats() {
    const list = cats(), nav = $('cats'); nav.replaceChildren();
    $('catsNav').hidden = list.length < 2;
    list.forEach((c, i) => nav.append(h('button', { class: i === 0 ? 'on' : '', 'data-i': i, onclick: () => { const el = $('cat-' + i); if (el) el.scrollIntoView({ behavior: 'smooth' }); } }, c)));
  }
  window.addEventListener('scroll', () => {
    if (step !== 'menu') return;
    let cur = 0;
    cats().forEach((_, i) => { const el = $('cat-' + i); if (el && el.getBoundingClientRect().top < 140) cur = i; });
    document.querySelectorAll('#cats button').forEach((b, i) => { const on = i === cur; if (on !== b.classList.contains('on')) { b.classList.toggle('on', on); if (on) b.scrollIntoView({ inline: 'center', block: 'nearest' }); } });
  }, { passive: true });

  function thumb(it) {
    const box = h('div', { class: 'thumb' });
    if (it.has_image) {
      const img = h('img', { src: `/img/${it.id}?v=${it.image_rev}`, alt: it.name, loading: 'lazy' });
      img.onerror = () => { box.replaceChildren(window.emojiFor(it.name, it.category)); };
      box.append(img);
    } else box.append(window.emojiFor(it.name, it.category));
    return box;
  }

  function renderMenu() {
    const root = $('menu'); root.replaceChildren();
    if (!shown().length) root.append(h('p', { class: 'mute', style: 'text-align:center;padding:24px 0' }, 'No items match your search.'));
    cats().forEach((c, i) => {
      root.append(h('h2', { class: 'cat', id: 'cat-' + i }, c));
      for (const it of shown().filter((x) => x.category === c)) {
        const q = cart[it.id] || 0;
        const ctl = !it.available ? h('span', { class: 'tag soldout' }, 'Sold out')
          : q === 0 ? h('button', { class: 'btn-add', onclick: () => change(it.id, 1) }, 'Add')
          : h('div', { class: 'qty' }, h('button', { onclick: () => change(it.id, -1), 'aria-label': 'Remove one' }, '−'), h('span', {}, q), h('button', { onclick: () => change(it.id, 1), 'aria-label': 'Add one' }, '+'));
        root.append(h('div', { class: 'item' + (it.available ? '' : ' out') }, thumb(it),
          h('div', { class: 'info' }, h('div', { class: 'nm' }, it.name, it.is_fresh && it.available ? h('span', { class: 'tag' }, 'made fresh') : null), h('div', { class: 'pr' }, money(it.price_paise))),
          ctl));
      }
    });
  }

  const lines = () => items.filter((i) => cart[i.id]).map((i) => ({ ...i, qty: cart[i.id] }));
  const total = () => lines().reduce((s, l) => s + l.qty * l.price_paise, 0);
  const count = () => lines().reduce((s, l) => s + l.qty, 0);
  // online payment fee: the server works out the real figure again; this is the same maths, shown before paying
  // automatic offers are worked out here for display; the server works out the real figure again
  const autoBest = () => { const t = total(); let best = null; for (const o of offers) { if (!o.auto_apply || t < o.min_order_paise) continue; const p = Math.max(0, Math.min(o.kind === 'percent' ? Math.round((t * o.value) / 100) : o.value, t - 100)); if (p > 0 && (!best || p > best.paise)) best = { code: o.code, paise: p, auto: true }; } return best; };
  const curDisc = () => { const a = autoBest(); return disc && (!a || disc.paise >= a.paise) ? disc : a; };
  const discAmt = () => { const d = curDisc(); return d ? Math.min(d.paise, Math.max(0, total() - 100)) : 0; };
  const fee = () => Math.round(((total() - discAmt()) * (cafe.fee_bps || 0)) / 10000);
  const feePct = () => String(Number(((cafe.fee_bps || 0) / 100).toFixed(2)));

  function change(id, d) {
    cart[id] = Math.max(0, Math.min(20, (cart[id] || 0) + d));
    if (!cart[id]) delete cart[id];
    disc = null; renderMenu(); update();
  }

  function update() {
    const btn = $('mainBtn');
    btn.disabled = busy || !cafe || !cafe.is_open || (step === 'menu' && !count());
    if (step === 'menu') {
      $('barL').textContent = count() ? `${count()} item${count() > 1 ? 's' : ''}` : '';
      $('barM').textContent = count() ? 'View order' : 'Add items to start';
      $('barR').textContent = count() ? money(total()) : '';
    } else {
      $('barL').textContent = '';
      $('barM').textContent = busy ? 'Please wait…' : 'Pay now';
      $('barR').textContent = busy ? '' : money(total() - discAmt() + fee());
    }
    if (step === 'checkout') {
      const s = $('summary'); s.replaceChildren();
      for (const l of lines()) s.append(h('div', { class: 'sum' }, h('span', {}, `${l.qty} × ${l.name}`), h('span', {}, money(l.qty * l.price_paise))));
      if (discAmt() > 0) s.append(h('div', { class: 'sum sub' }, h('span', {}, curDisc().auto ? 'Offer applied' : `Discount (${disc.code})`), h('span', {}, '−' + money(discAmt()))));
      if (fee() > 0) s.append(h('div', { class: 'sum sub' }, h('span', {}, `Online payment fee (${feePct()}%)`), h('span', {}, money(fee()))));
      s.append(h('div', { class: 'sum tot' }, h('span', {}, 'Total to pay'), h('span', {}, money(total() - discAmt() + fee()))));
      codeBox();
      if ($('codeRm')) $('codeRm').classList.toggle('hide', !disc);
      document.querySelectorAll('.offer').forEach((e) => e.classList.toggle('on', !!disc && disc.code === e.dataset.code));
    }
  }

  // discount code entry (built once, under the bill summary)
  function codeBox() {
    if (!hasDiscounts || $('codeBox')) return;
    const inp = h('input', { type: 'text', id: 'codeIn', placeholder: 'Discount code', maxlength: 20, autocapitalize: 'characters', style: 'text-transform:uppercase' });
    const msg = h('div', { class: 'mute', id: 'codeMsg', style: 'font-size:13px;margin-top:4px' });
    const applyCode = async (code) => {
      msg.textContent = ''; disc = null;
      if (code.trim()) {
        const r = await fetch(`/api/c/${slug}/discount`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, items: lines().map((l) => ({ id: l.id, qty: l.qty })) }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) msg.textContent = j.error || 'Could not check that code.';
        else if (j.auto) { msg.textContent = 'Our automatic offer already gives you a better discount, so it is applied.'; }
        else { disc = { code: j.code, paise: j.discount_paise }; msg.textContent = `Code applied: you save ${money(j.discount_paise)}`; }
      }
      update();
    };
    const btn = h('button', { class: 'btn sm sec', style: 'flex:none', onclick: () => applyCode(inp.value) }, 'Apply');
    const rm = h('button', { class: 'linkbtn hide', id: 'codeRm', type: 'button', onclick: () => { disc = null; inp.value = ''; msg.textContent = 'Code removed.'; update(); } }, 'Remove code');
    const chips = codeOffers().length ? h('div', { class: 'offers' }, codeOffers().map((o) => h('button', { class: 'offer', type: 'button', 'data-code': o.code, onclick: () => { inp.value = o.code; applyCode(o.code); } }, o.code, h('small', {}, offerText(o))))) : null;
    $('summary').after(h('div', { id: 'codeBox', style: 'margin:10px 0' }, chips, h('div', { class: 'row' }, inp, btn), msg, rm));
  }

  function minTime() {
    const d = new Date(Date.now() + cafe.prep_minutes * 60000);
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }
  function pickHint() {
    const asap = document.querySelector('input[name=pk]:checked').value === 'asap';
    $('timeBox').hidden = asap;
    if (!asap && !$('pickTime').value) $('pickTime').value = minTime();
    $('pickHint').textContent = asap
      ? `Usually ready in about ${cafe.prep_minutes} minutes. Fresh items like chai are made when you order.`
      : `Earliest possible is about ${minTime()}. We will have it ready by then.`;
  }
  document.querySelectorAll('input[name=pk]').forEach((r) => r.addEventListener('change', pickHint));

  const fail = (m) => { $('err').textContent = m || ''; };

  async function submit() {
    fail('');
    const name = $('name').value.trim(), phone = $('phone').value.trim();
    const asap = document.querySelector('input[name=pk]:checked').value === 'asap';
    const pickup = asap ? 'asap' : $('pickTime').value;
    if (!name) return fail('Please enter your name.');
    if (!/^[0-9+ -]{8,15}$/.test(phone)) return fail('Please enter a valid phone number.');
    if (!asap) {
      if (!pickup) return fail('Please choose a pickup time.');
      if (pickup < minTime() && minTime() > '00:30') return fail(`Pick a time after ${minTime()} so we have time to prepare it.`);
    }
    localStorage.setItem('cafe_phone', phone); localStorage.setItem('cafe_name', name);
    busy = true; update();
    try {
      const r = await fetch(`/api/c/${slug}/orders`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name, phone, pickup, code: disc ? disc.code : '', note: $('note').value, items: lines().map((l) => ({ id: l.id, qty: l.qty })) }),
      });
      const j = await r.json();
      if (!r.ok) { fail(j.error); busy = false; if (r.status === 409) { await refreshMenu(); } return update(); }
      if (j.demo) {
        const p = await fetch(`/api/orders/${j.orderId}/demo-pay`, { method: 'POST' });
        if (!p.ok) throw new Error('Demo payment failed');
        location.href = `/o/${j.orderId}`; return;
      }
      await pay(j);
    } catch (e) { fail(e.message || 'Something went wrong. Please try again.'); busy = false; update(); }
  }

  async function refreshMenu() { // after "sold out" etc., reload items but keep the cart
    const r = await fetch(`/api/c/${slug}/menu`); if (!r.ok) return;
    items = (await r.json()).items;
    for (const id of Object.keys(cart)) { const it = items.find((i) => i.id === Number(id)); if (!it || !it.available) delete cart[id]; }
    renderMenu();
  }

  function loadCashfree() {
    return new Promise((ok, no) => {
      if (window.Cashfree) return ok();
      const sc = document.createElement('script');
      sc.src = 'https://sdk.cashfree.com/js/v3/cashfree.js'; sc.onload = ok; sc.onerror = () => no(new Error('Could not load the payment window. Check your internet.'));
      document.head.append(sc);
    });
  }
  async function pay(j) {
    await loadCashfree();
    const cf = window.Cashfree({ mode: j.env === 'production' ? 'production' : 'sandbox' });
    const r = await cf.checkout({ paymentSessionId: j.paymentSessionId, redirectTarget: '_modal' });
    if (r && r.error) { fail(r.error.message || 'Payment failed. You can try again.'); busy = false; update(); return; }
    // the paid check happens on our server, which asks Cashfree directly
    try { await fetch(`/api/orders/${j.orderId}/verify`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }); } catch { /* status page keeps checking; the webhook can still confirm it */ }
    location.href = `/o/${j.orderId}`;
  }

  function show(which) {
    step = which;
    if ($('search')) $('search').hidden = which !== 'menu';
    $('menu').hidden = which !== 'menu'; $('checkout').hidden = which !== 'checkout';
    if ($('catsNav')) $('catsNav').style.display = which === 'menu' ? '' : 'none';
    if (which === 'checkout') pickHint();
    update(); window.scrollTo(0, 0);
  }
  $('mainBtn').addEventListener('click', () => { if (step === 'menu') show('checkout'); else submit(); });
  $('backBtn').addEventListener('click', () => { fail(''); show('menu'); });
  load();
})();
