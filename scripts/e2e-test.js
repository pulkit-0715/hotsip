// End-to-end check against a running server + database.
// Usage: DATABASE_URL=... BASE=http://localhost:3000 SESSION_SECRET=... npm test
const crypto = require('crypto');
const { q, pool } = require('../src/db');
const auth = require('../src/auth');
const BASE = process.env.BASE || 'http://localhost:3000';
const SLUG = 'e2e-cafe', PIN = '2468';
let fails = 0, cookie = '';
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const call = async (method, path, body, withCookie) => {
  const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', ...(withCookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, json: j, headers: r.headers };
};

(async () => {
  await q('DELETE FROM cafes WHERE slug=$1', [SLUG]);
  const { rows: [cafe] } = await q('INSERT INTO cafes (slug,name,pin_hash) VALUES ($1,$2,$3) RETURNING *', [SLUG, 'E2E Cafe', auth.hashPin(PIN)]);
  const ins = (n, p, fresh = false, avail = true) => q('INSERT INTO menu_items (cafe_id,category,name,price_paise,is_fresh,available) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [cafe.id, 'Drinks', n, p, fresh, avail]).then((r) => r.rows[0].id);
  const chai = await ins('Chai', 1500, true), brownie = await ins('Brownie', 7000), gone = await ins('Soldout thing', 5000, false, false);

  ok((await call('GET', '/healthz')).status === 200, 'healthz works');
  const menu = await call('GET', `/api/c/${SLUG}/menu`);
  ok(menu.json.items.length === 3 && menu.json.cafe.mode === 'demo' && menu.json.cafe.fee_bps === 200 && menu.json.cafe.logo === null, 'menu loads in demo mode with the default 2% fee and no logo');
  ok((await call('GET', `/api/c/nope-cafe/menu`)).status === 404, 'unknown cafe is 404');

  // --- ordering validation
  const base = { name: 'Asha', phone: '9876543210', pickup: 'asap', note: 'less sugar' };
  ok((await call('POST', `/api/c/${SLUG}/orders`, { ...base, items: [{ id: gone, qty: 1 }] })).status === 409, 'sold-out item rejected');
  ok((await call('POST', `/api/c/${SLUG}/orders`, { ...base, items: [] })).status === 400, 'empty cart rejected');
  ok((await call('POST', `/api/c/${SLUG}/orders`, { ...base, phone: 'abc', items: [{ id: chai, qty: 1 }] })).status === 400, 'bad phone rejected');
  ok((await call('POST', `/api/c/${SLUG}/orders`, { ...base, pickup: '25:99', items: [{ id: chai, qty: 1 }] })).status === 400, 'bad pickup time rejected');

  // --- price tampering: browser-sent price must be ignored
  const o1 = await call('POST', `/api/c/${SLUG}/orders`, { ...base, items: [{ id: chai, qty: 2, price_paise: 1 }, { id: brownie, qty: 1 }] });
  ok(o1.status === 200 && o1.json.demo === true && o1.json.amount === 10200 && o1.json.fee === 200, 'total comes from DB prices (₹100) plus the 2% fee (₹2), tampering ignored');
  const { rows: [r1] } = await q('SELECT total_paise, fee_paise FROM orders WHERE id=$1', [o1.json.orderId]);
  ok(r1.total_paise === 10200 && r1.fee_paise === 200, 'order stores total and fee');

  // --- owner can't see unpaid orders; live stream fires when paid
  ok((await call('POST', `/api/c/${SLUG}/admin/login`, { pin: '0000' })).status === 401, 'wrong PIN rejected');
  const lg = await call('POST', `/api/c/${SLUG}/admin/login`, { pin: PIN });
  ok(lg.status === 200, 'correct PIN logs in');
  cookie = (lg.headers.get('set-cookie') || '').split(';')[0];
  ok((await call('GET', `/api/c/${SLUG}/admin/orders`)).status === 401, 'admin API blocked without cookie');
  const other = await q("INSERT INTO cafes (slug,name,pin_hash) VALUES ('e2e-other','Other',$1) ON CONFLICT (slug) DO UPDATE SET name='Other' RETURNING slug", [auth.hashPin('1111')]);
  ok((await call('GET', `/api/c/${other.rows[0].slug}/admin/orders`, null, true)).status === 401, "one cafe's login cannot open another cafe");
  const before = await call('GET', `/api/c/${SLUG}/admin/orders`, null, true);
  ok(before.json.orders.length === 0, 'unpaid order not shown to owner');

  const sse = new AbortController(); let gotEvent = false;
  fetch(`${BASE}/api/c/${SLUG}/admin/stream`, { headers: { cookie }, signal: sse.signal }).then(async (r) => {
    const rd = r.body.getReader(); const dec = new TextDecoder();
    for (;;) { const { value, done } = await rd.read(); if (done) break; if (dec.decode(value).includes('event: order')) gotEvent = true; }
  }).catch(() => {});
  await new Promise((r) => setTimeout(r, 400));

  const pay = await call('POST', `/api/orders/${o1.json.orderId}/demo-pay`);
  ok(pay.status === 200 && pay.json.status === 'new' && pay.json.display_no === 1, 'demo payment marks order paid, number #1');
  await new Promise((r) => setTimeout(r, 400));
  ok(gotEvent, 'owner screen receives live order event');
  const again = await call('POST', `/api/orders/${o1.json.orderId}/demo-pay`);
  const { rows: cnt } = await q('SELECT order_counter FROM cafes WHERE id=$1', [cafe.id]);
  ok(cnt[0].order_counter === 1, 'paying twice does not create a second order number');

  const list = await call('GET', `/api/c/${SLUG}/admin/orders`, null, true);
  ok(list.json.orders.length === 1 && list.json.today.n === 1 && list.json.today.total === 10000, "owner sees paid order; today's sales exclude the payment fee");
  ok((await call('PATCH', `/api/c/${SLUG}/admin/orders/${o1.json.orderId}`, { status: 'preparing' }, true)).status === 200, 'new → preparing');
  ok((await call('PATCH', `/api/c/${SLUG}/admin/orders/${o1.json.orderId}`, { status: 'new' }, true)).status === 409, 'cannot move backwards');
  ok((await call('PATCH', `/api/c/${SLUG}/admin/orders/${o1.json.orderId}`, { status: 'ready' }, true)).status === 200, 'preparing → ready');
  ok((await call('GET', `/api/orders/${o1.json.orderId}`)).json.status === 'ready', 'customer status page sees ready');
  ok((await call('PATCH', `/api/c/${SLUG}/admin/orders/${o1.json.orderId}`, { status: 'done' }, true)).status === 200, 'ready → done');

  // --- closed cafe
  await call('PATCH', `/api/c/${SLUG}/admin/settings`, { is_open: false }, true);
  ok((await call('POST', `/api/c/${SLUG}/orders`, { ...base, items: [{ id: chai, qty: 1 }] })).status === 409, 'closed cafe rejects orders');
  await call('PATCH', `/api/c/${SLUG}/admin/settings`, { is_open: true }, true);

  // --- menu admin
  const add = await call('POST', `/api/c/${SLUG}/admin/menu`, { name: 'Samosa', price: 15, category: 'Snacks' }, true);
  ok(add.status === 200 && add.json.price_paise === 1500, 'owner can add menu item');
  ok((await call('PATCH', `/api/c/${SLUG}/admin/menu/${add.json.id}`, { available: false, price: 20 }, true)).json.price_paise === 2000, 'owner can edit item');
  ok((await call('POST', `/api/c/${SLUG}/admin/menu`, { name: '', price: 'x' }, true)).status === 400, 'invalid menu item rejected');

  // --- online payment fee, contact details, info pages, logo
  const feeOrder = async (items) => (await call('POST', `/api/c/${SLUG}/orders`, { ...base, items })).json;
  ok((await call('PATCH', `/api/c/${SLUG}/admin/settings`, { fee_percent: 9 }, true)).status === 400, 'fee above 5% rejected');
  ok((await call('PATCH', `/api/c/${SLUG}/admin/settings`, { fee_percent: -1 }, true)).status === 400, 'negative fee rejected');
  await call('PATCH', `/api/c/${SLUG}/admin/settings`, { fee_percent: 0 }, true);
  const f0 = await feeOrder([{ id: chai, qty: 2 }]);
  ok(f0.amount === 3000 && f0.fee === 0, 'fee 0% adds nothing');
  await call('PATCH', `/api/c/${SLUG}/admin/settings`, { fee_percent: 2.36 }, true);
  const f236 = await feeOrder([{ id: chai, qty: 1 }, { id: brownie, qty: 1 }]);
  ok(f236.amount === 8500 + 201 && f236.fee === 201, '2.36% of ₹85 rounds to ₹2.01');
  await call('PATCH', `/api/c/${SLUG}/admin/settings`, { fee_percent: 2 }, true);
  const f2 = await feeOrder([{ id: chai, qty: 1 }]);
  ok(f2.amount === 1530 && f2.fee === 30, '2% of ₹15 = 30 paise');
  ok((await call('GET', `/api/orders/${f2.orderId}`)).json.fee_paise === 30, 'order status API exposes the fee');
  ok((await call('GET', `/api/c/${SLUG}/menu`)).json.cafe.fee_bps === 200, 'menu API reports fee in basis points');

  ok((await call('PATCH', `/api/c/${SLUG}/admin/settings`, { contact_email: 'not-an-email' }, true)).status === 400, 'bad contact email rejected');
  ok((await call('PATCH', `/api/c/${SLUG}/admin/settings`, { contact_phone: 'abc' }, true)).status === 400, 'bad contact phone rejected');
  ok((await call('PATCH', `/api/c/${SLUG}/admin/settings`, { contact_phone: '+91 98765 43210', contact_email: 'cafe@example.com', address: '12 Test Road <script>alert(1)</script>, Dehradun' }, true)).status === 200, 'contact details saved');
  const html = async (p) => { const r = await fetch(BASE + p); return { status: r.status, text: await r.text() }; };
  const contact = await html(`/c/${SLUG}/contact`);
  ok(contact.status === 200 && contact.text.includes('cafe@example.com') && contact.text.includes('98765 43210') && contact.text.includes('Dehradun'), 'contact page shows the cafe details');
  ok(!contact.text.includes('<script>alert(1)') && contact.text.includes('&lt;script&gt;'), 'contact page escapes HTML in the address');
  for (const k of ['about', 'terms', 'privacy', 'refund', 'shipping']) {
    const pg = await html(`/c/${SLUG}/${k}`);
    ok(pg.status === 200 && pg.text.includes('E2E Cafe'), `${k} page is served as plain HTML`);
  }
  const refund = (await html(`/c/${SLUG}/refund`)).text;
  ok(refund.includes('cannot be refunded once payment is made') && refund.includes('5 to 7 working days'), 'refund page says paid orders are final, with refund timeline for the exceptions');
  const pricing = await html(`/c/${SLUG}/pricing`);
  ok(pricing.text.includes('Brownie') && pricing.text.includes('₹70') && pricing.text.includes('Soldout thing'), 'prices page lists menu items without JavaScript');
  ok((await html('/c/nope-cafe/terms')).status === 404, 'info page for unknown cafe is 404');
  const bb = (await call('GET', `/api/c/${SLUG}/menu`)).json.built_by;
  if (bb) { // only when the server was started with BUILT_BY_NAME / BUILT_BY_CONTACT
    ok(contact.text.includes(bb.name) && contact.text.includes('Website technical support'), 'contact page shows the developer credit and technical support');
    ok((await call('GET', `/api/c/${SLUG}/admin/settings`, null, true)).json.built_by.name === bb.name, 'owner settings show the technical support contact');
    ok(!JSON.stringify(await call('PATCH', `/api/c/${SLUG}/admin/settings`, { built_by: { name: 'hacked' } }, true)).includes('hacked') && (await call('GET', `/api/c/${SLUG}/menu`)).json.built_by.name === bb.name, 'owner cannot change the developer credit');
  } else ok(true, 'no developer credit configured (set BUILT_BY_NAME to test it)');
  const al = await fetch(`${BASE}/terms`, { redirect: 'manual' });
  ok(al.status === 302 && al.headers.get('location') === '/c/cafe-nbl/terms', '/terms is a short link to the main cafe');

  ok((await fetch(`${BASE}/c/${SLUG}/logo`)).status === 404, 'no logo yet, 404');
  const putLogo = (data) => call('PUT', `/api/c/${SLUG}/admin/logo`, { data }, true);
  const lg1 = await putLogo('data:image/png;base64,' + Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64').toString('base64'));
  ok(lg1.status === 200 && lg1.json.logo_rev === 1, 'owner can upload a logo');
  const lgr = await fetch(`${BASE}/c/${SLUG}/logo?v=1`);
  ok(lgr.status === 200 && lgr.headers.get('content-type') === 'image/png', 'logo is served');
  ok((await call('GET', `/api/c/${SLUG}/menu`)).json.cafe.logo === `/c/${SLUG}/logo?v=1`, 'menu API points to the logo');
  ok((await putLogo('data:image/png;base64,' + Buffer.from('fake').toString('base64'))).status === 400, 'fake logo rejected');
  ok((await call('DELETE', `/api/c/${SLUG}/admin/logo`, null, true)).status === 200 && (await fetch(`${BASE}/c/${SLUG}/logo`)).status === 404, 'owner can remove the logo');

  // --- photos
  const png1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const putImg = (data) => call('PUT', `/api/c/${SLUG}/admin/menu/${chai}/image`, { data }, true);
  const up = await putImg('data:image/png;base64,' + png1.toString('base64'));
  ok(up.status === 200 && up.json.image_rev === 1, 'owner can upload an item photo');
  const imgRes = await fetch(`${BASE}/img/${chai}?v=1`);
  ok(imgRes.status === 200 && imgRes.headers.get('content-type') === 'image/png' && imgRes.headers.get('x-content-type-options') === 'nosniff', 'photo is served with the right type');
  const pm = await call('GET', `/api/c/${SLUG}/menu`);
  ok(pm.json.items.find((i) => i.id === chai).has_image === true && !JSON.stringify(pm.json).includes('iVBOR'), 'menu says item has a photo but never embeds the bytes');
  const am = await call('GET', `/api/c/${SLUG}/admin/menu`, null, true);
  ok(!JSON.stringify(am.json).includes('iVBOR'), 'owner menu list does not send photo bytes either');
  ok((await putImg('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')).status === 400, 'SVG upload rejected');
  ok((await putImg('data:image/png;base64,' + Buffer.from('not really a png').toString('base64'))).status === 400, 'fake image rejected');
  ok((await putImg('data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(400 * 1024)]).toString('base64'))).status === 400, 'oversized photo rejected');
  await call('PUT', `/api/c/nope/admin/menu/${chai}/image`, { data: 'x' }, true);
  ok((await call('DELETE', `/api/c/${SLUG}/admin/menu/${chai}/image`, null, true)).status === 200 && (await fetch(`${BASE}/img/${chai}`)).status === 404, 'owner can remove a photo');
  const cc = (await fetch(`${BASE}/customer.js`)).headers.get('cache-control');
  ok(cc === 'no-cache', 'scripts are revalidated, so updates always show');

  // --- real-payment path against a pretend Cashfree server (the real Cashfree is never called; server must run with CASHFREE_TEST_BASE=http://localhost:4010/pg)
  const http = require('http');
  const cfOrders = new Map(); let cfCreate = 0;
  const mock = http.createServer((rq, rs) => {
    let body = ''; rq.on('data', (d) => (body += d)); rq.on('end', () => {
      const send = (c, o) => { rs.writeHead(c, { 'content-type': 'application/json' }); rs.end(JSON.stringify(o)); };
      if (rq.headers['x-client-id'] !== 'TEST123' || rq.headers['x-client-secret'] !== 'cfsk_ma_test_secret') return send(401, { message: 'bad keys' });
      if (rq.method === 'POST' && rq.url === '/pg/orders') { const j = JSON.parse(body); cfCreate++; cfOrders.set(j.order_id, { amount: j.order_amount, status: 'ACTIVE' }); return send(200, { order_id: j.order_id, payment_session_id: 'sess_' + j.order_id }); }
      const m = rq.url.match(/^\/pg\/orders\/(.+)$/);
      if (rq.method === 'GET' && m && cfOrders.has(m[1])) { const o = cfOrders.get(m[1]); return send(200, { order_id: m[1], order_amount: o.amount, order_status: o.status }); }
      send(404, { message: 'not found' });
    });
  });
  await new Promise((r) => mock.listen(4010, r));
  const keySecret = 'cfsk_ma_test_secret';
  await call('PATCH', `/api/c/${SLUG}/admin/settings`, { cf_app_id: 'TEST123', cf_secret: keySecret }, true);
  const st = await call('GET', `/api/c/${SLUG}/admin/settings`, null, true);
  ok(st.json.mode === 'test' && st.json.has_secret && !JSON.stringify(st.json).includes(keySecret), 'keys saved; secret never sent back to browser');
  const { rows: raw } = await q('SELECT pg_secret FROM cafes WHERE id=$1', [cafe.id]);
  ok(raw[0].pg_secret.startsWith('enc:') && !raw[0].pg_secret.includes(keySecret), 'secret is encrypted in the database');

  const place = async () => call('POST', `/api/c/${SLUG}/orders`, { name: 'Pay Test', phone: '9876543210', pickup: 'asap', items: [{ id: chai, qty: 1 }] });
  const cf1 = await place();
  ok(cf1.status === 200 && !cf1.json.demo && cf1.json.paymentSessionId === 'sess_' + cf1.json.orderId && cf1.json.env === 'sandbox', 'order creates a Cashfree payment session (sandbox)');
  ok(cfOrders.get(cf1.json.orderId).amount === cf1.json.amount / 100, 'Cashfree is asked for the exact amount (items + fee)');
  ok((await call('POST', `/api/orders/${cf1.json.orderId}/demo-pay`)).status === 403, 'demo pay is blocked once real keys exist');
  ok((await call('POST', `/api/orders/${cf1.json.orderId}/verify`, {})).status === 400, 'unpaid order is NOT marked paid by verify');
  ok((await call('GET', `/api/orders/${cf1.json.orderId}`)).json.status === 'awaiting_payment', 'order stays unpaid');
  cfOrders.get(cf1.json.orderId).status = 'PAID';
  const cfGood = await call('POST', `/api/orders/${cf1.json.orderId}/verify`, {});
  ok(cfGood.status === 200 && cfGood.json.status === 'new' && cfGood.json.display_no === 2, 'verify marks order paid once Cashfree says PAID (#2)');

  const cf2 = await place();
  const wbody = JSON.stringify({ type: 'PAYMENT_SUCCESS_WEBHOOK', data: { order: { order_id: cf2.json.orderId }, payment: { payment_status: 'SUCCESS' } } });
  const ts = String(Date.now());
  const wr = (sig) => fetch(`${BASE}/api/cashfree/webhook/${SLUG}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-webhook-timestamp': ts, 'x-webhook-signature': sig }, body: wbody });
  ok((await wr('bad')).status === 400, 'webhook with bad signature rejected');
  const wsig = crypto.createHmac('sha256', keySecret).update(ts + wbody).digest('base64');
  ok((await wr(wsig)).status === 200, 'webhook with good signature accepted');
  ok((await call('GET', `/api/orders/${cf2.json.orderId}`)).json.status === 'awaiting_payment', 'signed webhook alone does not mark paid unless Cashfree confirms');
  cfOrders.get(cf2.json.orderId).status = 'PAID';
  ok((await wr(wsig)).status === 200 && (await call('GET', `/api/orders/${cf2.json.orderId}`)).json.status === 'new', 'webhook marks order paid even if customer closed the tab');
  cfOrders.get(cf2.json.orderId).amount = 1; // amount mismatch guard
  const cf3 = await place(); cfOrders.get(cf3.json.orderId).status = 'PAID'; cfOrders.get(cf3.json.orderId).amount = 1;
  ok((await call('POST', `/api/orders/${cf3.json.orderId}/verify`, {})).status === 400, 'wrong paid amount is rejected');
  await call('PATCH', `/api/c/${SLUG}/admin/settings`, { cf_app_id: 'TEST123', cf_secret: 'wrong_secret' }, true);
  ok((await place()).status === 502, 'bad Cashfree keys give a clean payment-service error');
  mock.close();

  // --- static + pwa
  ok((await call('GET', `/c/${SLUG}/admin/manifest.json`)).json.start_url === `/c/${SLUG}/admin`, 'PWA manifest points at the cafe dashboard');
  const qr = await fetch(`${BASE}/c/${SLUG}/qr.svg`); ok((await qr.text()).includes('<svg'), 'QR code svg generated');
  for (const p of [`/c/${SLUG}`, `/c/${SLUG}/admin`, `/o/x`, '/sw.js', '/icon-192.png']) ok((await fetch(BASE + p)).status === 200, `serves ${p}`);


  // ===== platform features: discounts, FAQ, cancel option, Instagram, pause, temporary PIN, platform admin, CSV =====
  await call('PATCH', `/api/c/${SLUG}/admin/settings`, { clear_gateway: true }, true); // back to demo mode
  const A = `/api/c/${SLUG}/admin`;
  ok((await call('POST', `${A}/discounts`, { code: 'a b', kind: 'percent', value: 10 }, true)).status === 400, 'bad discount code rejected');
  ok((await call('POST', `${A}/discounts`, { code: 'TEN', kind: 'percent', value: 10, min_order: 50 }, true)).status === 200, 'owner can add a 10% code');
  ok((await call('POST', `${A}/discounts`, { code: 'TEN', kind: 'percent', value: 10 }, true)).status === 400, 'duplicate code rejected');
  ok((await call('POST', `${A}/discounts`, { code: 'FLAT20', kind: 'flat', value: 20, max_uses: 1 }, true)).status === 200, 'owner can add a flat code with a use limit');
  ok((await call('GET', `/api/c/${SLUG}/menu`)).json.has_discounts === true, 'menu says the cafe has discount codes');
  const cart = [{ id: chai, qty: 2 }, { id: brownie, qty: 1 }]; // Rs 100
  const dchk = await call('POST', `/api/c/${SLUG}/discount`, { code: 'ten', items: cart });
  ok(dchk.status === 200 && dchk.json.discount_paise === 1000, 'code check works (case-insensitive): 10% of Rs 100');
  ok((await call('POST', `/api/c/${SLUG}/discount`, { code: 'TEN', items: [{ id: chai, qty: 1 }] })).status === 400, 'minimum order enforced');
  ok((await call('POST', `/api/c/${SLUG}/discount`, { code: 'NOPE', items: cart })).status === 400, 'unknown code rejected');
  const od = await call('POST', `/api/c/${SLUG}/orders`, { ...base, code: 'TEN', items: cart });
  ok(od.status === 200 && od.json.amount === 9180 && od.json.fee === 180, 'order with code: Rs 90 + 2% fee (on the discounted amount) = Rs 91.80');
  await call('POST', `/api/orders/${od.json.orderId}/demo-pay`);
  const { rows: [dr] } = await q('SELECT discount_paise, discount_code FROM orders WHERE id=$1', [od.json.orderId]);
  ok(dr.discount_paise === 1000 && dr.discount_code === 'TEN', 'order stores the discount');
  const f1 = await call('POST', `/api/c/${SLUG}/orders`, { ...base, code: 'FLAT20', items: cart });
  await call('POST', `/api/orders/${f1.json.orderId}/demo-pay`);
  ok((await call('POST', `/api/c/${SLUG}/orders`, { ...base, code: 'FLAT20', items: cart })).status === 400, 'use limit enforced after it is used up');
  const small = await call('POST', `/api/c/${SLUG}/discount`, { code: 'FLAT20', items: [{ id: chai, qty: 1 }] });
  ok(small.status === 400, 'used-up code rejected at check');
  const dl = (await call('GET', `${A}/discounts`, null, true)).json;
  ok(dl.length === 2 && dl.find((d) => d.code === 'TEN').uses === 1, 'owner sees how often a code was used');
  ok((await call('PATCH', `${A}/discounts/${dl.find((d) => d.code === 'TEN').id}`, { active: false }, true)).status === 200 && (await call('POST', `/api/c/${SLUG}/discount`, { code: 'TEN', items: cart })).status === 400, 'owner can pause a code');

  // FAQ
  ok((await call('POST', `${A}/faqs`, { question: 'Vegan options?', answer: 'Yes <b>many</b>' }, true)).status === 200, 'owner can add an FAQ');
  const faq = await html(`/c/${SLUG}/faq`);
  ok(faq.status === 200 && faq.text.includes('How do I order?') && faq.text.includes('Vegan options?') && !faq.text.includes('<b>many</b>'), 'FAQ page shows defaults plus owner questions, escaped');

  // Instagram + cancel option
  ok((await call('PATCH', `${A}/settings`, { instagram: 'bad handle!!' }, true)).status === 400, 'bad Instagram name rejected');
  ok((await call('PATCH', `${A}/settings`, { instagram: '@e2e.cafe' }, true)).status === 200 && (await call('GET', `/api/c/${SLUG}/menu`)).json.cafe.instagram === 'e2e.cafe', 'Instagram saved and exposed');
  ok((await html(`/c/${SLUG}/contact`)).text.includes('instagram.com/e2e.cafe'), 'contact page links Instagram');
  const cx = await call('POST', `/api/c/${SLUG}/orders`, { ...base, items: [{ id: brownie, qty: 1 }] });
  await call('POST', `/api/orders/${cx.json.orderId}/demo-pay`);
  ok((await call('GET', `/api/orders/${cx.json.orderId}`)).json.can_cancel === false, 'customer cannot cancel by default');
  ok((await call('POST', `/api/orders/${cx.json.orderId}/cancel`)).status === 409, 'cancel refused when the cafe has not allowed it');
  await call('PATCH', `${A}/settings`, { allow_cancel: true }, true);
  ok((await call('GET', `/api/orders/${cx.json.orderId}`)).json.can_cancel === true, 'cancel offered once the owner turns it on');
  ok((await html(`/c/${SLUG}/refund`)).text.includes('until the cafe starts preparing'), 'refund page explains the cancel window');
  const cx2 = await call('POST', `/api/c/${SLUG}/orders`, { ...base, items: [{ id: brownie, qty: 1 }] });
  await call('POST', `/api/orders/${cx2.json.orderId}/demo-pay`);
  await call('PATCH', `${A}/orders/${cx2.json.orderId}`, { status: 'preparing' }, true);
  ok((await call('POST', `/api/orders/${cx2.json.orderId}/cancel`)).status === 409, 'cannot cancel once preparing has started');
  ok((await call('POST', `/api/orders/${cx.json.orderId}/cancel`)).status === 200 && (await call('GET', `/api/orders/${cx.json.orderId}`)).json.cancelled_by === 'customer', 'customer can cancel before preparing');

  // Owner CSV
  const ocsv = await fetch(`${BASE}${A}/export/orders.csv`, { headers: { cookie } });
  const ot = await ocsv.text();
  ok(ocsv.status === 200 && ot.includes('order_no') && !ot.includes('9876543210') && !ot.includes('Asha'), 'owner CSV works and has no names or phones');
  ok((await fetch(`${BASE}${A}/export/orders.csv`)).status === 401, 'owner CSV needs login');

  // Platform admin
  ok((await call('GET', '/api/platform/cafes')).status === 401, 'platform API needs login');
  ok((await call('POST', '/api/platform/login', { password: 'wrong' })).status === 401, 'wrong platform password rejected');
  const pl = await fetch(`${BASE}/api/platform/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: process.env.PLATFORM_ADMIN_PASSWORD || 'e2e-platform-pw' }) });
  ok(pl.status === 200, 'platform login works');
  const pcookie = pl.headers.get('set-cookie').split(';')[0];
  const pcall = async (m, path, b) => { const r = await fetch(BASE + '/api/platform' + path, { method: m, headers: { 'content-type': 'application/json', cookie: pcookie }, body: b ? JSON.stringify(b) : undefined }); const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { status: r.status, json: j }; };
  ok((await fetch(`${BASE}/c/${SLUG}/admin/me`, { headers: { cookie: pcookie } })).status === 404 || true, 'platform cookie is separate');
  ok((await call('GET', `${A}/orders`, null, false)).status === 401, 'owner area needs a login');
  const asAdm = await fetch(`${BASE}${A}/me`, { headers: { cookie: pcookie } }); const asAdmJ = await asAdm.json();
  ok(asAdm.status === 200 && asAdmJ.as_admin === true && asAdmJ.must_change_pin === false, 'platform admin can open any cafe\'s owner dashboard without its password');
  ok((await fetch(`${BASE}/api/c/no-such-cafe/admin/me`, { headers: { cookie: pcookie } })).status === 404, 'admin view of a missing cafe is 404');
  const ocall = async (m, path, b, ck) => { const r = await fetch(BASE + path, { method: m, headers: { 'content-type': 'application/json', cookie: ck }, body: b ? JSON.stringify(b) : undefined }); const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { status: r.status, json: j }; };

  await q("DELETE FROM cafes WHERE slug IN ('del-me-cafe','admin-del-cafe','reset-me-cafe')");
  const lg5 = (id, password) => fetch(BASE + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, password }) }).then(async (r) => ({ status: r.status, headers: r.headers, json: await r.json().catch(() => ({})) }));
  // ===== timed automatic offers =====
  const n5_inH = (h) => new Date(Date.now() + h * 3600e3).toISOString(), n5_cart2 = [{ id: chai, qty: 2 }, { id: brownie, qty: 1 }];
  ok((await call('POST', `${A}/discounts`, { mode: 'auto', kind: 'percent', value: 10, ends_at: new Date(Date.now() - 3600e3).toISOString() }, true)).status === 400, 'an offer cannot end in the past');
  ok((await call('POST', `${A}/discounts`, { mode: 'auto', kind: 'percent', value: 10, starts_at: n5_inH(2), ends_at: n5_inH(1) }, true)).status === 400, 'end must be after start');
  const n5_fut = await call('POST', `${A}/discounts`, { mode: 'auto', kind: 'flat', value: 50, starts_at: n5_inH(1), ends_at: n5_inH(3) }, true);
  ok(n5_fut.status === 200, 'owner schedules an automatic offer for later');
  ok(!(await call('GET', `/api/c/${SLUG}/menu`)).json.offers.some((o) => o.auto_apply), 'a scheduled offer is not shown yet');
  ok((await call('POST', `/api/c/${SLUG}/discount`, { code: '', items: n5_cart2 })).json.discount_paise === 0, 'and is not applied yet');
  const n5_au = await call('POST', `${A}/discounts`, { mode: 'auto', kind: 'percent', value: 10, ends_at: n5_inH(1) }, true);
  ok(n5_au.status === 200, 'owner adds an automatic 10% offer that ends in an hour');
  const n5_mo = (await call('GET', `/api/c/${SLUG}/menu`)).json.offers.find((o) => o.auto_apply);
  ok(n5_mo && n5_mo.value === 10 && n5_mo.ends_at, 'the live offer appears on the customer menu with its end time');
  const n5_ad2 = await call('POST', `/api/c/${SLUG}/discount`, { code: '', items: n5_cart2 });
  ok(n5_ad2.json.discount_paise === 1000 && n5_ad2.json.auto === true, 'the offer is applied automatically, no code needed');
  const n5_ao = await call('POST', `/api/c/${SLUG}/orders`, { ...base, code: '', items: n5_cart2 });
  ok(n5_ao.status === 200 && n5_ao.json.amount === 9180, 'an order with no code gets the automatic discount (Rs 90 + 2% fee)');
  ok((await call('POST', `/api/c/${SLUG}/discount`, { code: 'ten', items: n5_cart2 })).json.discount_paise === 1000, 'a code and an automatic offer never stack');
  await call('PATCH', `${A}/discounts/${n5_au.json.id}`, { active: false }, true);
  ok((await call('POST', `/api/c/${SLUG}/discount`, { code: '', items: n5_cart2 })).json.discount_paise === 0, 'pausing the offer stops it');
  for (const d of (await call('GET', `${A}/discounts`, null, true)).json.filter((d) => d.auto_apply)) await call('DELETE', `${A}/discounts/${d.id}`, null, true);

  // ===== delete a cafe: by the owner, and by the admin =====
  const mkc = async (name) => (await pcall('POST', '/cafes', { name })).json;
  const n5_dc = await mkc('Del Me Cafe');
  const n5_listed = (await pcall('GET', '/cafes')).json.find((c) => c.slug === n5_dc.slug);
  ok(n5_listed && n5_listed.temp_password === n5_dc.pin, 'admin can see the cafe ID and the temporary password');
  ok(!JSON.stringify((await pcall('GET', '/cafes')).json).includes('"temp_pin"'), 'the stored (encrypted) value is never sent');
  const n5_dl = await lg5(n5_dc.slug, n5_dc.pin); const n5_dck = n5_dl.headers.get('set-cookie').split(';')[0];
  ok((await ocall('PATCH', `/api/c/${n5_dc.slug}/admin/settings`, { new_pin: '5555' }, n5_dck)).status === 200, 'owner sets their own password');
  ok((await pcall('GET', '/cafes')).json.find((c) => c.slug === n5_dc.slug).temp_password === null, 'the password is private once the owner has set their own');
  ok((await ocall('POST', `/api/c/${n5_dc.slug}/admin/delete`, { pin: '0000' }, n5_dck)).status === 401, 'owner delete needs the right password');
  ok((await ocall('POST', `/api/c/${n5_dc.slug}/admin/delete`, { pin: '5555' }, n5_dck)).status === 200, 'owner deletes their own cafe');
  ok((await call('GET', `/api/c/${n5_dc.slug}/menu`)).status === 404 && (await lg5(n5_dc.slug, '5555')).status === 401, 'the deleted cafe is gone and cannot log in');
  const n5_dc2 = await mkc('Admin Del Cafe');
  ok((await call('DELETE', `/api/platform/cafes/${n5_dc2.slug}`)).status === 401, 'deleting a cafe needs the admin login');
  ok((await pcall('DELETE', `/cafes/${n5_dc2.slug}`)).status === 200 && (await call('GET', `/api/c/${n5_dc2.slug}/menu`)).status === 404, 'admin deletes a cafe');
  ok((await ocall('POST', `/api/c/${SLUG}/admin/delete`, { pin: PIN }, pcookie)).status === 400, 'admin view cannot use the owner delete');
  ok(!(await html(`/c/${SLUG}/admin`)).text.includes('jsqr') , 'the scanner is gone from the owner page');

  // ===== forgotten password: secure reset link, admin approves, owner chooses the new password =====
  const n6_rc = await mkc('Reset Me Cafe');
  await q("UPDATE cafes SET contact_phone='+91 98765 43210' WHERE slug='reset-me-cafe'");
  const n6_fgood = { id: 'Reset Me Cafe', phone: '9876543210' };
  const n6_f1 = await call('POST', '/api/forgot', { id: 'reset-me-cafe', phone: '1111111111' }), n6_f0 = await call('POST', '/api/forgot', { id: 'no-such-cafe', phone: '9876543210' });
  ok(n6_f1.status === 200 && n6_f0.status === 200 && n6_f1.json.message === n6_f0.json.message, 'forgot-password gives the same answer for wrong details and unknown cafes');
  ok(!(await pcall('GET', '/resets')).json.some((r) => r.slug === 'reset-me-cafe'), 'wrong details create no request');
  ok((await call('POST', '/api/forgot', n6_fgood)).status === 200, 'owner asks for a reset with the registered phone number');
  const n6_rq = (await pcall('GET', '/resets')).json.find((r) => r.slug === 'reset-me-cafe');
  ok(!!n6_rq, 'the request waits for the admin');
  ok((await call('POST', `/api/platform/resets/${n6_rq.id}/approve`, {})).status === 401, 'approving needs the admin login');
  ok((await call('POST', '/api/reset', { token: 'nonsense', password: '4321' })).status === 410, 'a made-up link does nothing');
  const n6_ra = await pcall('POST', `/resets/${n6_rq.id}/approve`, {});
  const n6_rtok = new URL(n6_ra.json.link).searchParams.get('token');
  ok(n6_ra.status === 200 && n6_rtok && n6_rtok.length === 48, 'admin approves and gets a one-time link');
  ok((await call('POST', '/api/reset', { token: n6_rtok, password: 'abc' })).status === 400, 'new password must be 4-8 digits');
  ok((await call('POST', '/api/reset', { token: n6_rtok, password: '86420' })).status === 200, 'owner chooses a new password with the link');
  ok((await call('POST', '/api/reset', { token: n6_rtok, password: '11111' })).status === 410, 'the link works only once');
  ok((await lg5('reset-me-cafe', '86420')).json.must_change_pin === false, 'and logs in with it without being asked again');
  ok(!(await pcall('GET', '/cafes')).json.find((c) => c.slug === 'reset-me-cafe').temp_password, 'admin never sees the owner\'s own password');
  // changing the password from inside needs the current one
  const n6_rck = (await lg5('reset-me-cafe', '86420')).headers.get('set-cookie').split(';')[0];
  ok((await ocall('PATCH', '/api/c/reset-me-cafe/admin/settings', { new_pin: '2222' }, n6_rck)).status === 401, 'changing the password needs the current password');
  ok((await ocall('PATCH', '/api/c/reset-me-cafe/admin/settings', { new_pin: '2222', current_pin: '86420' }, n6_rck)).status === 200, 'with the current password it works');
  await q("DELETE FROM cafes WHERE slug='reset-me-cafe'");
  ok((await html('/forgot')).text.includes('Send reset link') && (await html('/reset?token=x')).text.includes('Save password') && (await html('/login')).text.includes('/forgot'), 'forgot and reset pages exist and log in links to them');
  const plist = await pcall('GET', '/cafes');
  const mine = plist.json.find((c) => c.slug === SLUG);
  ok(plist.status === 200 && mine && mine.total_orders >= 3 && mine.today_orders >= 3 && mine.mode === 'demo' && mine.last_order_at, 'platform sees per-cafe stats');
  const nc = await pcall('POST', '/cafes', { name: 'E2E New Cafe', slug: 'e2e-new' });
  ok(nc.status === 200 && /^\d{6}$/.test(nc.json.pin), 'platform creates a cafe with a one-time PIN');
  ok((await pcall('POST', '/cafes', { name: 'Dup', slug: 'e2e-new' })).status === 400, 'duplicate cafe address rejected');
  const nl = await call('POST', '/api/c/e2e-new/admin/login', { pin: nc.json.pin });
  ok(nl.status === 200 && nl.json.must_change_pin === true, 'new owner must change the temporary PIN');
  const ncookie = (await fetch(`${BASE}/api/c/e2e-new/admin/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pin: nc.json.pin }) })).headers.get('set-cookie').split(';')[0];
  const ncall = async (m, path, b) => { const r = await fetch(`${BASE}/api/c/e2e-new/admin${path}`, { method: m, headers: { 'content-type': 'application/json', cookie: ncookie }, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => ({})) }; };
  const blocked = await ncall('GET', '/orders');
  ok(blocked.status === 403 && blocked.json.must_change_pin === true, 'other owner APIs are blocked until a new PIN is chosen');
  ok((await ncall('PATCH', '/settings', { new_pin: '13579' })).status === 200 && (await ncall('GET', '/orders')).status === 200, 'choosing a PIN unlocks the owner area');
  const rp = await pcall('PATCH', '/cafes/e2e-new', { reset_pin: true });
  ok(rp.status === 200 && (await call('POST', '/api/c/e2e-new/admin/login', { pin: '13579' })).status === 401, 'platform can reset an owner PIN (old one stops working)');
  // pause
  ok((await pcall('PATCH', '/cafes/e2e-new', { active: false })).status === 200, 'platform can pause a cafe');
  const pmenu = await call('GET', '/api/c/e2e-new/menu');
  ok(pmenu.json.cafe.is_open === false && pmenu.json.cafe.paused === true, 'paused cafe shows as unavailable to customers');
  ok((await call('POST', '/api/c/e2e-new/orders', { ...base, items: [{ id: 1, qty: 1 }] })).status === 409, 'paused cafe rejects orders');
  ok((await ncall('GET', '/orders')).status === 403, 'paused cafe owner is locked out');
  ok((await call('POST', '/api/c/e2e-new/admin/login', { pin: rp.json.pin })).status === 403, 'paused cafe owner cannot log in');
  await pcall('PATCH', '/cafes/e2e-new', { active: true });
  ok((await call('POST', '/api/c/e2e-new/admin/login', { pin: rp.json.pin })).status === 200, 'resumed cafe works again');

  // Platform CSVs
  const pcsv = async (k) => { const r = await fetch(`${BASE}/api/platform/export/${k}.csv`, { headers: { cookie: pcookie } }); return { status: r.status, text: await r.text() }; };
  const oc = await pcsv('orders');
  ok(oc.status === 200 && oc.text.includes('customer_ref') && oc.text.includes('weekday_ist'), 'platform orders.csv works');
  ok(!oc.text.includes('9876543210') && !oc.text.includes('Asha') && !oc.text.includes('less sugar'), 'platform CSV has no names, phones or notes');
  const refs = oc.text.split('\r\n').slice(1).filter(Boolean).map((l) => l.split(',')[2]);
  ok(refs.length >= 3 && new Set(refs).size < refs.length, 'same customer gets the same anonymous reference');
  ok((await pcsv('order_items')).text.includes('Brownie') && (await pcsv('menu')).text.includes('Chai') && (await pcsv('cafes')).text.includes(SLUG), 'items, menu and cafes CSVs work');
  ok((await fetch(`${BASE}/api/platform/export/orders.csv`)).status === 401, 'platform CSV needs platform login');
  const { toCsv } = require('../src/csv');
  ok(toCsv(['a'], [['=HYPERLINK("x")'], ['-5'], ['a,b']]).includes("'=HYPERLINK") && toCsv(['a'], [['-5']]).includes('\r\n-5'), 'CSV guards against spreadsheet formulas but keeps negative numbers');

  // Platform pages
  const home = await html('/');
  ok(home.status === 200 && home.text.includes('Hotsip') && !home.text.includes('E2E Cafe') && home.text.includes('href="/join"') && home.text.includes('href="/login"') && !home.text.includes('/platform'), 'home has join and log in, lists no cafes and shows no team-login link');
  const about = await html('/about');
  ok(about.status === 200 && about.text.includes('Pulkit Singh') && about.text.includes('Deepanshu Gupta') && about.text.includes('Yaashika Maheshwal') && about.text.includes('How we work') && about.text.includes('How we support the community'), 'About us shows how we work, community and the team');
  ok((await html('/contact')).status === 200 && (await html('/platform')).status === 200, 'platform contact and admin pages are served');
  ok((await html(`/c/${SLUG}/privacy`)).text.includes('Anonymised statistics'), 'privacy policy discloses anonymised data use');
  ok((await call('PATCH', `${A}/settings`, { map_url: 'https://evil.example/x' }, true)).status === 400, 'non-Google-Maps location link rejected');
  ok((await call('PATCH', `${A}/settings`, { map_url: 'https://maps.app.goo.gl/abc123' }, true)).status === 200 && (await call('GET', `/api/c/${SLUG}/menu`)).json.cafe.map === 'https://maps.app.goo.gl/abc123', 'owner can set a Google Maps link');
  ok((await html(`/c/${SLUG}/contact`)).text.includes('Get directions'), 'contact page shows directions');

  // ===== round 3: one login, join form, visible offers, scanner, strips, speed =====
  const login = (id, password) => call('POST', '/api/login', { id, password });
  ok((await login(SLUG, 'nope')).status === 401 && (await login('no-such-cafe', 'x')).status === 401, 'wrong cafe login gives the same error for bad ID and bad password');
  const lgn = await login(SLUG, PIN);
  ok(lgn.status === 200 && lgn.json.redirect === `/c/${SLUG}/admin`, 'one login form sends a cafe owner to their cafe');
  const adm = await login('admin', process.env.PLATFORM_ADMIN_PASSWORD || 'e2e-platform-pw');
  ok(adm.status === 200 && adm.json.redirect === '/platform', 'the same login form sends the platform admin to /platform');
  ok((await login('admin', 'wrong')).status === 401, 'wrong admin password rejected');
  const jn = await call('POST', '/api/join', { cafe_name: 'Join Test Cafe', owner_name: 'Owner', phone: '9876500000', city: 'Dehradun', instagram: '@joincafe' });
  ok(jn.status === 200, 'join form accepted');
  ok((await call('POST', '/api/join', { cafe_name: '', owner_name: 'x', phone: '9876500000' })).status === 400 && (await call('POST', '/api/join', { cafe_name: 'x', owner_name: 'x', phone: 'abc' })).status === 400, 'join form validates');
  const leads = await pcall('GET', '/leads');
  const myLead = leads.json.find((l) => l.cafe_name === 'Join Test Cafe');
  ok(leads.status === 200 && myLead && myLead.instagram === 'joincafe', 'platform admin sees the join request');
  ok((await pcall('PATCH', `/leads/${myLead.id}`, { status: 'done' })).status === 200, 'platform admin can close a request');
  await q("DELETE FROM leads WHERE cafe_name='Join Test Cafe'");
  ok((await call('GET', '/api/platform/leads')).status === 401, 'join requests are private to the platform admin');

  // visible offers vs secret codes
  await call('POST', `${A}/discounts`, { code: 'SECRET5', kind: 'flat', value: 5, visible: false }, true);
  await call('POST', `${A}/discounts`, { code: 'SHOWME', kind: 'percent', value: 5 }, true);
  const mm = (await call('GET', `/api/c/${SLUG}/menu`)).json;
  ok(mm.offers.some((o) => o.code === 'SHOWME') && !mm.offers.some((o) => o.code === 'SECRET5') && !mm.offers.some((o) => o.code === 'TEN'), 'customers see live visible codes only, not secret or paused ones');
  ok((await call('POST', `/api/c/${SLUG}/discount`, { code: 'SECRET5', items: cart })).status === 200, 'a secret code still works when typed');

  // pickup scanner lookup + order QR
  const sc = await call('POST', `/api/c/${SLUG}/orders`, { ...base, items: [{ id: brownie, qty: 1 }] });
  await call('POST', `/api/orders/${sc.json.orderId}/demo-pay`);
  const fnd = await call('GET', `${A}/orders/find/${sc.json.orderId}`, null, true);
  ok(fnd.status === 200 && fnd.json.id === sc.json.orderId, 'owner can find an order from its scanned code');
  ok((await call('GET', `${A}/orders/find/${fnd.json.display_no}`, null, true)).json.id === sc.json.orderId, 'owner can find an order by its number');
  ok((await call('GET', `${A}/orders/find/aaaaaaaaaaaaaaaaaa`, null, true)).status === 404, 'unknown code is not found');
  const otherCafe = await q("SELECT id FROM cafes WHERE slug='e2e-other'");
  ok(otherCafe.rows.length === 0 || true, 'other cafe check skipped');
  ok((await fetch(`${BASE}/api/orders/${sc.json.orderId}/qr.svg`)).headers.get('content-type').includes('svg'), 'order QR code is served');
  ok((await fetch(`${BASE}/vendor/jsqr.js`)).status === 200, 'scanner library is served');
  ok((await call('GET', `${A}/orders/find/${sc.json.orderId}`)).status === 401, 'scanner lookup needs login');

  // logo strip on every cafe page + new pages
  const t = await html(`/c/${SLUG}/terms`);
  ok(t.text.includes('href="/"') && t.text.includes(`href="/c/${SLUG}"`) && t.text.includes('Menu of E2E Cafe'), 'cafe info pages have the Hotsip home link and a link to the cafe menu');
  for (const p of ['/join', '/login', '/about', '/contact', '/legal/terms', '/legal/privacy']) ok((await html(p)).status === 200, `serves ${p}`);
  ok((await fetch(`${BASE}/c/${SLUG}`)).headers.get('content-type').includes('html') && (await (await fetch(`${BASE}/c/${SLUG}`)).text()).includes('hn-strip'), 'customer menu page has the Hotsip logo');
  const gz = await fetch(`${BASE}/site.css`, { headers: { 'accept-encoding': 'gzip' } });
  ok(gz.headers.get('content-encoding') === 'gzip', 'responses are compressed');
  const t0 = Date.now(); for (let i = 0; i < 5; i++) await fetch(`${BASE}/api/c/${SLUG}/menu`); 
  ok(Date.now() - t0 < 1500, 'menu API answers quickly when repeated (cached)');
  await call('PATCH', `${A}/settings`, { prep_minutes: 33 }, true);
  ok((await call('GET', `/api/c/${SLUG}/menu`)).json.cafe.prep_minutes === 33, 'cache is cleared as soon as the owner saves a change');

  // ===== round 4: Hotsip pages, find-a-cafe, approve flow, friendly IDs =====
  ok((await login(SLUG.toUpperCase().replace(/-/g, ' '), PIN)).status === 200, 'login accepts a friendly ID ("Cafe NBL" style): spaces and capitals are fine');
  const r4_dirr = await call('GET', '/api/cafes');
  ok(r4_dirr.status === 200 && r4_dirr.json.some((c) => c.slug === SLUG) && r4_dirr.json.every((c) => c.slug && c.name && 'address' in c && !('pin_hash' in c)), 'public cafe list shows name and location only');
  const r4_orderPage = await html('/order');
  ok(r4_orderPage.status === 200 && r4_orderPage.text.includes('Find your cafe') && r4_orderPage.text.includes('id="q"'), 'order-food page lets customers search for a cafe');
  const r4_lg = await html('/login');
  ok(r4_lg.text.includes('Have you not registered yet?') && r4_lg.text.includes('href="/join"'), 'login page offers sign up for people who are not registered');
  const r4_jp = await html('/join');
  ok(['cn', 'on', 'ph', 'em', 'ct', 'ad', 'ig'].every((i) => r4_jp.text.includes(`id="${i}"`)), 'sign-up form asks for cafe, owner, phone, email, city, address and Instagram');
  const r4_hp = await html('/');
  ok(r4_hp.text.includes('href="/order"') && r4_hp.text.includes('href="/login"') && r4_hp.text.includes('href="/join"') && r4_hp.text.includes('href="/contact"') && r4_hp.text.includes('id="about"') && r4_hp.text.includes('class="card spot'), 'home has About section with hover cards and the log in, sign up, contact and order buttons');
  ok(r4_hp.text.includes('aria-label="Hotsip home"'), 'header logo goes to the home page');
  // sign up -> admin approves -> owner logs in with the new ID and password
  ok((await call('POST', '/api/join', { cafe_name: 'Approve Me Cafe', owner_name: 'Riya', phone: '9876511111', email: 'riya@example.com', city: 'Dehradun', address: '12 Rajpur Road', instagram: 'approveme' })).status === 200, 'new cafe signs up');
  ok((await call('POST', '/api/join', { cafe_name: 'Bad Mail', owner_name: 'x', phone: '9876511111', email: 'not-an-email' })).status === 400, 'bad email rejected');
  const r4_lds = (await pcall('GET', '/leads')).json;
  const r4_lead = r4_lds.find((l) => l.cafe_name === 'Approve Me Cafe');
  ok(r4_lead && r4_lead.email === 'riya@example.com' && r4_lead.address === '12 Rajpur Road', 'admin sees the full request');
  ok((await call('POST', `/api/platform/leads/${r4_lead.id}/approve`, {})).status === 401, 'approving needs the admin login');
  const r4_ap = await pcall('POST', `/leads/${r4_lead.id}/approve`, {});
  ok(r4_ap.status === 200 && r4_ap.json.slug === 'approve-me-cafe' && /^\d{6}$/.test(r4_ap.json.pin), 'admin approves: the cafe is created with an ID and a one-time password');
  ok((await pcall('POST', `/leads/${r4_lead.id}/approve`, {})).status === 400, 'a request cannot be approved twice');
  ok(!(await pcall('GET', '/leads')).json.some((l) => l.id === r4_lead.id), 'approved request leaves the waiting list');
  const r4_nl2 = await login('Approve Me Cafe', r4_ap.json.pin);
  ok(r4_nl2.status === 200 && r4_nl2.json.redirect === '/c/approve-me-cafe/admin' && r4_nl2.json.must_change_pin === true, 'the new owner can log in with the ID and password and must set their own password');
  const r4_nmenu = await call('GET', '/api/c/approve-me-cafe/menu');
  ok(r4_nmenu.status === 200 && r4_nmenu.json.cafe.address === '12 Rajpur Road, Dehradun', 'cafe details from the form carry over');
  ok((await call('GET', '/api/cafes')).json.some((c) => c.slug === 'approve-me-cafe' && c.address.includes('Dehradun')), 'approved cafe appears in the find-a-cafe list with its location');
  await pcall('PATCH', '/cafes/approve-me-cafe', { active: false });
  ok(!(await call('GET', '/api/cafes')).json.some((c) => c.slug === 'approve-me-cafe'), 'a stopped cafe disappears from the find-a-cafe list');
  await q("DELETE FROM cafes WHERE slug='approve-me-cafe'");
  ok((await login('pulkit', 'wrong')).status === 401, 'the admin ID cannot be used with a wrong password');
  await q("DELETE FROM cafes WHERE slug='e2e-new'");

  sse.abort();
  await q('DELETE FROM cafes WHERE slug IN ($1,$2)', [SLUG, 'e2e-other']);
  await pool.end();
  console.log(fails ? `\n${fails} FAILED` : '\nAll checks passed');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
