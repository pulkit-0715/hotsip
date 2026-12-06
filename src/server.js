require('./env');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const QRCode = require('qrcode');
const { q, migrate } = require('./db');
const auth = require('./auth');

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
// keep the raw body for Cashfree webhook signature checks
// gzip everything except the live order stream (it must not be buffered)
app.use(require('compression')({ filter: (req, res) => (/\/stream$/.test(req.path) ? false : require('compression').filter(req, res)) }));
app.use(express.json({ limit: '600kb', verify: (req, _res, buf) => { req.rawBody = buf; } }));

const PUB = path.join(__dirname, '..', 'public');
const TZ = process.env.TZ_NAME || 'Asia/Kolkata';
const SLUG_RE = /^[a-z0-9-]{2,40}$/;
const PHONE_RE = /^[0-9+ -]{8,15}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

// ------------------------------------------------------------ helpers
const rupees = (p) => '₹' + (p / 100).toFixed(p % 100 ? 2 : 0);
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });

const CAFE_COLS = `id, slug, name, pin_hash, is_open, prep_minutes, pg_app_id, pg_secret,
  telegram_chat_id, order_counter, fee_bps, contact_phone, contact_email, address, logo_mime, logo_rev, (logo IS NOT NULL) AS has_logo,
  active, must_change_pin, instagram, allow_cancel, map_url, temp_pin, insights_enabled, insights_requested`;
// Small in-memory caches make pages much faster (fewer round trips to the database). Any change made by an owner or by
// the platform admin clears them straight away; otherwise they expire after a few seconds.
const cafeCache = new Map(), menuCache = new Map();
let dirCache;
const clearCaches = () => { cafeCache.clear(); menuCache.clear(); if (dirCache) dirCache.t = 0; };
const clearOnWrite = (req, res, next) => { if (req.method !== 'GET') { clearCaches(); res.on('finish', clearCaches); } next(); };
async function getCafe(slug) {
  if (!SLUG_RE.test(slug)) return null;
  const hit = cafeCache.get(slug);
  if (hit && hit.t > Date.now()) return hit.row;
  const { rows } = await q(`SELECT ${CAFE_COLS} FROM cafes WHERE slug=$1`, [slug]);
  if (rows[0]) cafeCache.set(slug, { row: rows[0], t: Date.now() + 20000 });
  return rows[0] || null;
}
// Online payment fee, in basis points (200 = 2%). Always worked out here on the server, never trusted from the browser.
const feeFor = (subtotalPaise, bps) => Math.round((subtotalPaise * bps) / 10000);
const pct = (bps) => String(Number((bps / 100).toFixed(2)));
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const HOME_CAFE = process.env.HOME_CAFE || 'cafe-nbl';
// "Website by ..." credit and technical-support contact. Set on the server (Render environment variables), so only the developer can change it.
const PLATFORM = require('./platform');
const csv = require('./csv');
const BUILT_BY = process.env.BUILT_BY_NAME ? { name: process.env.BUILT_BY_NAME.slice(0, 60), contact: (process.env.BUILT_BY_CONTACT || '').slice(0, 120) } : null;
// Payments go through Cashfree. Each cafe saves its own App ID + Secret Key (the secret is encrypted in the database).
// Cashfree test (sandbox) keys have a TEST App ID / "_test_" secret; anything else is treated as live.
function gateway(cafe) {
  const appId = cafe.pg_app_id;
  const secret = auth.decrypt(cafe.pg_secret);
  if (!appId || !secret) return null;
  const test = /^TEST/i.test(appId) || /_test_/i.test(secret);
  const base = process.env.CASHFREE_TEST_BASE || (test ? 'https://sandbox.cashfree.com/pg' : 'https://api.cashfree.com/pg'); // CASHFREE_TEST_BASE is only for automated tests
  return { appId, secret, env: test ? 'sandbox' : 'production', mode: test ? 'test' : 'live', base };
}
const cfHeaders = (gw) => ({ 'content-type': 'application/json', 'x-client-id': gw.appId, 'x-client-secret': gw.secret, 'x-api-version': '2023-08-01' });
// Ask Cashfree directly whether an order is paid. This is the only thing we trust (not the browser, not the webhook body).
async function cfIsPaid(gw, orderId, totalPaise) {
  try {
    const r = await fetch(`${gw.base}/orders/${encodeURIComponent(orderId)}`, { headers: cfHeaders(gw) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { console.error('cashfree status check failed', r.status, j && j.message); return false; }
    return j.order_status === 'PAID' && Math.round(Number(j.order_amount) * 100) === totalPaise;
  } catch (e) { console.error('cashfree status check error', e.message); return false; }
}
// Discounts. A cafe can have codes (typed by the customer) and automatic offers (applied to every order while they run).
// An offer can have a start and end time. The best single discount wins; they never stack. Always worked out on the server.
const LIVE_SQL = "active AND (starts_at IS NULL OR starts_at <= now()) AND (ends_at IS NULL OR ends_at > now()) AND (max_uses IS NULL OR uses < max_uses)";
const discPaise = (d, subtotal) => Math.max(0, Math.min(d.kind === 'percent' ? Math.round((subtotal * d.value) / 100) : d.value, subtotal - 100)); // customer always pays at least ₹1 for items
async function discountFor(cafeId, rawCode, subtotal) {
  const code = String(rawCode || '').trim().toUpperCase().slice(0, 20);
  let best = null, error = null;
  if (code) {
    const { rows } = await q('SELECT * FROM discounts WHERE cafe_id=$1 AND code=$2 AND NOT auto_apply', [cafeId, code]);
    const d = rows[0];
    if (!d || !d.active) error = 'That code is not valid.';
    else if (d.starts_at && new Date(d.starts_at) > new Date()) error = 'That code is not active yet.';
    else if (d.ends_at && new Date(d.ends_at) <= new Date()) error = 'That code has expired.';
    else if (d.max_uses != null && d.uses >= d.max_uses) error = 'That code has been fully used.';
    else if (subtotal < d.min_order_paise) error = `This code needs an order of at least ${rupees(d.min_order_paise)}.`;
    else best = { id: d.id, code: d.code, paise: discPaise(d, subtotal), auto: false };
  }
  const { rows: autos } = await q(`SELECT * FROM discounts WHERE cafe_id=$1 AND auto_apply AND ${LIVE_SQL} AND min_order_paise <= $2`, [cafeId, subtotal]);
  for (const d of autos) { const paise = discPaise(d, subtotal); if (paise > 0 && (!best || paise > best.paise)) best = { id: d.id, code: d.code, paise, auto: true }; }
  if (error && !best) return { error };
  return { d: best };
}
// Directions link: the owner's own Google Maps link if given, otherwise a search for the address.
const mapLink = (c) => c.map_url || (c.address ? 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(c.address) : '');
const MAP_RE = /^https:\/\/(www\.)?(google\.[a-z.]+\/maps|maps\.google\.[a-z.]+|maps\.app\.goo\.gl|goo\.gl\/maps)(\/|\?|$)/i;
const igHandle = (v) => { const h = String(v || '').trim().replace(/^@/, '').replace(/^https?:\/\/(www\.)?instagram\.com\//i, '').replace(/[/?].*$/, ''); return /^[A-Za-z0-9._]{1,30}$/.test(h) ? h : ''; };
const baseUrl = (req) => process.env.BASE_URL || `${req.protocol}://${req.get('host')}`;

// ---- live updates to the owner's screen (Server-Sent Events) ----
const streams = new Map(); // slug -> Set<res>
function broadcast(slug, event, data) {
  for (const res of streams.get(slug) || []) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}
setInterval(() => { for (const set of streams.values()) for (const r of set) r.write(': ping\n\n'); }, 25000).unref();

// ---- optional Telegram backup alert (free) ----
function telegram(cafe, order) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token || !cafe.telegram_chat_id) return;
  const lines = order.items.map((i) => `${i.qty} x ${i.name}`).join('\n');
  const text = `New order #${order.display_no} - ${rupees(order.total_paise)} (paid)\n${order.customer_name} ${order.phone}\nPickup: ${order.pickup === 'asap' ? 'ASAP' : order.pickup}\n${lines}${order.note ? '\nNote: ' + order.note : ''}`;
  fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: cafe.telegram_chat_id, text }),
  }).catch((e) => console.error('telegram failed', e.message));
}

// Mark an order paid exactly once; returns the order, or null if already handled.
async function markPaid(orderId, paymentId) {
  const { rows } = await q(`
    WITH o AS (SELECT id, cafe_id FROM orders WHERE id=$1 AND status='awaiting_payment' FOR UPDATE),
    c AS (UPDATE cafes SET order_counter = order_counter + 1 WHERE id = (SELECT cafe_id FROM o) RETURNING order_counter)
    UPDATE orders SET status='new', paid_at=now(), updated_at=now(), gw_payment_id=$2,
      display_no=(SELECT order_counter FROM c)
    WHERE id=(SELECT id FROM o) RETURNING *`, [orderId, paymentId || null]);
  const order = rows[0];
  if (!order) return null;
  if (order.discount_code) q('UPDATE discounts SET uses=uses+1 WHERE cafe_id=$1 AND code=$2', [order.cafe_id, order.discount_code]).catch(() => {});
  const { rows: cr } = await q(`SELECT ${CAFE_COLS} FROM cafes WHERE id=$1`, [order.cafe_id]);
  const cafe = cr[0];
  broadcast(cafe.slug, 'order', { id: order.id, display_no: order.display_no });
  telegram(cafe, order);
  return order;
}

const publicOrder = (o) => ({
  id: o.id, display_no: o.display_no, status: o.status, pickup: o.pickup, items: o.items,
  total_paise: o.total_paise, fee_paise: o.fee_paise || 0, discount_paise: o.discount_paise || 0, discount_code: o.discount_code || null, customer_name: o.customer_name, note: o.note,
});

// ------------------------------------------------------------ pages
// Every page load links its CSS/JS with a version that changes whenever the server restarts.
// A browser can then never keep showing an old stylesheet or script next to a new page.
const fs = require('fs');
const BUILD = Date.now().toString(36);
const htmlCache = new Map();
const page = (file) => (_req, res) => {
  let html = htmlCache.get(file);
  if (!html) {
    html = fs.readFileSync(path.join(PUB, file), 'utf8').replace(/(src|href)="(\/[^"?]+\.(?:js|css))"/g, `$1="$2?v=${BUILD}"`);
    htmlCache.set(file, html);
  }
  res.set('Cache-Control', 'no-store').type('html').send(html);
};
app.get('/healthz', (_req, res) => res.send('ok')); // deliberately does NOT touch the DB (lets Neon sleep)
// Who is logged in as platform admin? The main admin (from the server settings) or an admin added from the dashboard.
// A removed or switched-off admin loses access at once, even if their cookie has not expired.
async function platformOk(req) {
  const w = auth.platformWho(req);
  if (!w) return null;
  if (w.super) return { super: true, username: ADMIN_IDS[0], name: 'Main admin' };
  const { rows } = await q('SELECT id, username, name FROM admins WHERE id=$1 AND active', [w.id]);
  return rows[0] ? { super: false, ...rows[0] } : null;
}
// Cafes without payment keys are in demo mode. Customers never see them; the cafe's owner and the admins do.
const ALLOW_DEMO = process.env.ALLOW_DEMO_PUBLIC === '1'; // for local testing only
async function isStaff(req, slug) {
  if (await platformOk(req)) return true;
  const s = auth.readSession(auth.parseCookies(req.headers.cookie)[auth.COOKIE]);
  return !!s && s.slug === slug;
}
const slugReserved = async (slug) => ['platform', 'admin', 'api', ...ADMIN_IDS].includes(slug) || (await q('SELECT 1 FROM admins WHERE username=$1', [slug])).rows.length > 0;
const pwOk = (given) => {
  if (!PLATFORM_PW_FN()) return false;
  const h = (t) => Buffer.from(crypto.createHash('sha256').update(String(t)).digest('hex'));
  return crypto.timingSafeEqual(h(given), h(PLATFORM_PW_FN()));
};
const PLATFORM_PW_FN = () => process.env.PLATFORM_ADMIN_PASSWORD || '';
require('./pages')(app, { q, getCafe, esc, pct, BUILD, HOME_CAFE, BUILT_BY, PLATFORM, igHandle, mapLink });
require('./site')(app, { esc, BUILD, BUILT_BY, PLATFORM, igHandle });
app.get('/platform', page('platform.html'));
app.get('/c/:slug', page('customer.html', true));
app.get('/c/:slug/admin', page('admin.html', true));
app.get('/o/:id', page('order.html', true));
app.get('/favicon.ico', (_req, res) => res.sendFile(path.join(PUB, 'icon-192.png')));
app.get('/sw.js', (_req, res) => { res.set('Cache-Control', 'no-store'); res.sendFile(path.join(PUB, 'sw.js')); });

app.get('/c/:slug/admin/manifest.json', async (req, res) => {
  const cafe = await getCafe(req.params.slug);
  if (!cafe) return res.status(404).end();
  res.json({
    name: `${cafe.name} Orders`, short_name: 'Orders',
    start_url: `/c/${cafe.slug}/admin`, scope: '/', display: 'standalone',
    background_color: '#fffaf3', theme_color: '#8a4b14',
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any maskable' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
    ],
  });
});

app.get('/c/:slug/manifest.webmanifest', async (req, res) => {
  const cafe = await getCafe(req.params.slug);
  if (!cafe) return res.status(404).end();
  res.type('application/manifest+json').json({
    name: cafe.name, short_name: cafe.name.slice(0, 12), description: `Order ahead from ${cafe.name}`,
    start_url: `/c/${cafe.slug}`, scope: `/c/${cafe.slug}`, display: 'standalone',
    background_color: '#fffaf3', theme_color: '#5a2f16',
    icons: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any maskable' }, { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' }],
  });
});

// QR code (svg) + printable poster
app.get('/c/:slug/qr.svg', async (req, res) => {
  const cafe = await getCafe(req.params.slug);
  if (!cafe) return res.status(404).end();
  const svg = await QRCode.toString(`${baseUrl(req)}/c/${cafe.slug}`, { type: 'svg', margin: 1, width: 600 });
  res.type('image/svg+xml').send(svg);
});
app.get('/c/:slug/qr', async (req, res) => {
  const cafe = await getCafe(req.params.slug);
  if (!cafe) return res.status(404).send('Not found');
  const url = `${baseUrl(req)}/c/${cafe.slug}`;
  const svg = await QRCode.toString(url, { type: 'svg', margin: 1, width: 520 });
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  res.send(`<!doctype html><meta charset="utf-8"><title>${esc(cafe.name)} QR</title>
<style>body{font-family:system-ui,sans-serif;text-align:center;margin:0;padding:24px;color:#2b1a0a}
h1{font-size:44px;margin:8px 0}p{font-size:24px;margin:6px 0}svg{width:420px;max-width:90vw;height:auto}
small{color:#777;font-size:14px;word-break:break-all}@media print{.np{display:none}}</style>
<h1>${esc(cafe.name)}</h1><p><b>Scan. Order. Pay. Pick up.</b></p>${svg}
<p>No more waiting in line</p><small>${esc(url)}</small>
<p class="np"><button onclick="print()" style="font-size:18px;padding:10px 20px">Print this poster</button></p>`);
});

// ------------------------------------------------------------ public API
app.get('/api/c/:slug/menu', async (req, res) => {
  const cafe = await getCafe(req.params.slug);
  if (!cafe) return bad(res, 'Cafe not found', 404);
  const send = async (body) => {
    if (body.cafe.mode === 'demo' && !ALLOW_DEMO && !(await isStaff(req, cafe.slug))) {
      return res.set('Cache-Control', 'no-cache').json({ ...body, cafe: { ...body.cafe, is_open: false, not_live: true }, has_discounts: false, offers: [], items: [] });
    }
    res.set('Cache-Control', 'no-cache').json(body);
  };
  const hit = menuCache.get(cafe.slug);
  if (hit && hit.t > Date.now()) return send(hit.body);
  const gw = gateway(cafe);
  const [{ rows }, { rows: offers }, { rows: anyc }] = await Promise.all([
    q('SELECT id, category, name, price_paise, is_fresh, available, (image IS NOT NULL) AS has_image, image_rev FROM menu_items WHERE cafe_id=$1 ORDER BY sort, id', [cafe.id]),
    q(`SELECT code, kind, value, min_order_paise, auto_apply, ends_at FROM discounts WHERE cafe_id=$1 AND ${LIVE_SQL} AND (visible OR auto_apply) ORDER BY id`, [cafe.id]),
    q('SELECT 1 FROM discounts WHERE cafe_id=$1 AND active AND NOT auto_apply LIMIT 1', [cafe.id]),
  ]);
  const body = {
    cafe: { name: cafe.name, is_open: cafe.is_open && cafe.active, paused: !cafe.active, instagram: igHandle(cafe.instagram), map: mapLink(cafe), address: cafe.address || '', prep_minutes: cafe.prep_minutes, mode: gw ? gw.mode : 'demo', fee_bps: cafe.fee_bps,
      logo: cafe.has_logo ? `/c/${cafe.slug}/logo?v=${cafe.logo_rev}` : null },
    built_by: BUILT_BY,
    has_discounts: !!anyc[0],
    offers,
    items: rows,
  };
  menuCache.set(cafe.slug, { body, t: Date.now() + 5000 });
  send(body);
});

// QR code for an order (the owner's scanner reads it at pickup)
app.get('/api/orders/:id/qr.svg', async (req, res) => {
  if (!/^[a-f0-9]{18}$/.test(req.params.id)) return res.status(404).end();
  const svg = await QRCode.toString(`${baseUrl(req)}/o/${req.params.id}`, { type: 'svg', margin: 1, width: 260 });
  res.set('Cache-Control', 'public, max-age=86400').type('image/svg+xml').send(svg);
});

app.post('/api/c/:slug/discount', async (req, res) => {
  const cafe = await getCafe(req.params.slug);
  if (!cafe || !cafe.active) return bad(res, 'Cafe not found', 404);
  const b = req.body || {};
  const ids = (Array.isArray(b.items) ? b.items : []).slice(0, 30);
  const { rows } = await q('SELECT id, price_paise FROM menu_items WHERE cafe_id=$1 AND id = ANY($2)', [cafe.id, ids.map((i) => Number(i.id) || 0)]);
  const price = new Map(rows.map((r) => [r.id, r.price_paise]));
  const sub = ids.reduce((t, i) => t + (price.get(Number(i.id)) || 0) * Math.max(0, Math.min(20, Number(i.qty) || 0)), 0);
  const r = await discountFor(cafe.id, b.code, sub);
  if (r.error) return bad(res, r.error);
  res.json({ code: r.d ? r.d.code : null, discount_paise: r.d ? r.d.paise : 0, auto: !!(r.d && r.d.auto) });
});

app.post('/api/c/:slug/orders', async (req, res) => {
  const cafe = await getCafe(req.params.slug);
  if (!cafe) return bad(res, 'Cafe not found', 404);
  if (!cafe.active) return bad(res, 'This cafe is temporarily unavailable.', 409);
  if (!cafe.is_open) return bad(res, 'Sorry, the cafe is not taking orders right now.', 409);
  if (!gateway(cafe) && !ALLOW_DEMO && !(await isStaff(req, cafe.slug))) return bad(res, 'This cafe is not taking online orders yet.', 409);

  const b = req.body || {};
  const name = String(b.name || '').trim().slice(0, 60);
  const phone = String(b.phone || '').trim();
  const note = String(b.note || '').trim().slice(0, 200);
  const pickup = b.pickup === 'asap' ? 'asap' : String(b.pickup || '');
  if (!name) return bad(res, 'Please enter your name.');
  if (!PHONE_RE.test(phone)) return bad(res, 'Please enter a valid phone number.');
  if (pickup !== 'asap' && !TIME_RE.test(pickup)) return bad(res, 'Invalid pickup time.');
  if (!Array.isArray(b.items) || !b.items.length || b.items.length > 30) return bad(res, 'Your cart is empty.');

  const want = new Map();
  for (const it of b.items) {
    const id = Number(it.id), qty = Number(it.qty);
    if (!Number.isInteger(id) || !Number.isInteger(qty) || qty < 1 || qty > 20) return bad(res, 'Invalid cart.');
    want.set(id, (want.get(id) || 0) + qty);
  }
  const { rows: menu } = await q(
    'SELECT id, name, price_paise, available FROM menu_items WHERE cafe_id=$1 AND id = ANY($2)', [cafe.id, [...want.keys()]]);
  if (menu.length !== want.size) return bad(res, 'Some items are no longer on the menu. Please refresh.', 409);
  const lines = [];
  let total = 0;
  for (const m of menu) {
    if (!m.available) return bad(res, `${m.name} is sold out. Please remove it.`, 409);
    const qty = want.get(m.id);
    lines.push({ id: m.id, name: m.name, qty, price_paise: m.price_paise });
    total += qty * m.price_paise; // price always comes from the DB, never from the browser
  }
  if (total < 100) return bad(res, 'Order total is too small.');
  const dres = await discountFor(cafe.id, b.code, total);
  if (dres.error) return bad(res, dres.error);
  const disc = dres.d ? dres.d.paise : 0;
  total -= disc;
  const fee = feeFor(total, cafe.fee_bps); // fee is charged on the amount after discount
  total += fee; // what the customer actually pays = items + online payment fee

  const id = crypto.randomBytes(9).toString('hex');
  const gw = gateway(cafe);
  let sessionId = null;
  if (gw) {
    const digits = String(phone).replace(/\D/g, '').slice(-10);
    const r = await fetch(`${gw.base}/orders`, {
      method: 'POST', headers: cfHeaders(gw),
      body: JSON.stringify({
        order_id: id, order_amount: Number((total / 100).toFixed(2)), order_currency: 'INR',
        customer_details: { customer_id: `c${digits}`, customer_phone: digits, customer_name: String(name).slice(0, 50) },
        order_note: `${cafe.slug} order`,
      }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.payment_session_id) { console.error('cashfree order failed', r.status, j); return bad(res, 'Payment service error. Please try again.', 502); }
    sessionId = j.payment_session_id;
  }
  await q(`INSERT INTO orders (id, cafe_id, customer_name, phone, note, pickup, items, total_paise, fee_paise, gw_order_id, discount_paise, discount_code)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, [id, cafe.id, name, phone, note, pickup, JSON.stringify(lines), total, fee, gw ? id : null, disc, dres.d ? dres.d.code : null]);

  res.json(gw
    ? { orderId: id, demo: false, paymentSessionId: sessionId, env: gw.env, amount: total, fee, cafeName: cafe.name }
    : { orderId: id, demo: true, amount: total, fee, cafeName: cafe.name });
});

// Browser tells us the payment finished. We do not take its word: we ask Cashfree directly.
app.post('/api/orders/:id/verify', async (req, res) => {
  const { rows } = await q('SELECT o.*, c.pg_app_id, c.pg_secret FROM orders o JOIN cafes c ON c.id=o.cafe_id WHERE o.id=$1', [req.params.id]);
  const o = rows[0];
  if (!o) return bad(res, 'Order not found', 404);
  const gw = gateway(o);
  if (!gw || !o.gw_order_id) return bad(res, 'Invalid payment data');
  if (o.status === 'awaiting_payment') {
    if (!(await cfIsPaid(gw, o.gw_order_id, o.total_paise))) return bad(res, 'Payment is not confirmed yet', 400);
    await markPaid(o.id, 'cashfree');
  }
  const { rows: fresh } = await q('SELECT * FROM orders WHERE id=$1', [o.id]);
  res.json(publicOrder(fresh[0]));
});

// Demo mode: only works while the cafe has NO payment keys saved (for testing / sales demos).
app.post('/api/orders/:id/demo-pay', async (req, res) => {
  const { rows } = await q('SELECT o.id, c.pg_app_id, c.pg_secret FROM orders o JOIN cafes c ON c.id=o.cafe_id WHERE o.id=$1', [req.params.id]);
  if (!rows[0]) return bad(res, 'Order not found', 404);
  if (rows[0].pg_app_id || rows[0].pg_secret) return bad(res, 'Demo payments are disabled for this cafe', 403);
  await markPaid(rows[0].id, 'demo');
  const { rows: fresh } = await q('SELECT * FROM orders WHERE id=$1', [rows[0].id]);
  res.json(publicOrder(fresh[0]));
});

// Safety net: if the customer closes the tab right after paying, Cashfree still tells us.
// Signed with the cafe's own Secret Key: base64(HMAC-SHA256(timestamp + raw body)). We then re-check the order with Cashfree anyway.
app.post('/api/cashfree/webhook/:slug', async (req, res) => {
  const cafe = await getCafe(req.params.slug);
  const gw = cafe && gateway(cafe);
  if (!gw) return res.status(404).end();
  const ts = String(req.get('x-webhook-timestamp') || ''), got = String(req.get('x-webhook-signature') || '');
  const raw = req.rawBody ? req.rawBody.toString('utf8') : '';
  const good = (sep) => { const e = crypto.createHmac('sha256', gw.secret).update(ts + sep + raw).digest('base64'); return e.length === got.length && crypto.timingSafeEqual(Buffer.from(e), Buffer.from(got)); };
  if (!ts || !got || !(good('') || good('.'))) return res.status(400).end();
  const ev = req.body || {};
  const orderId = ev.data && ev.data.order && ev.data.order.order_id;
  if (orderId && /SUCCESS/i.test(String(ev.type || ''))) {
    const { rows } = await q("SELECT id, total_paise FROM orders WHERE gw_order_id=$1 AND cafe_id=$2 AND status='awaiting_payment'", [orderId, cafe.id]);
    if (rows[0] && (await cfIsPaid(gw, orderId, rows[0].total_paise))) await markPaid(rows[0].id, 'cashfree');
  }
  res.json({ ok: true });
});

app.get('/img/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(404).end();
  const { rows } = await q('SELECT image, image_mime FROM menu_items WHERE id=$1 AND image IS NOT NULL', [id]);
  if (!rows[0]) return res.status(404).end();
  // the page asks for /img/<id>?v=<revision>, so a changed photo gets a new URL and old copies can be cached for long
  res.set({ 'Content-Type': rows[0].image_mime, 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' }).send(rows[0].image);
});

app.get('/api/orders/:id', async (req, res) => {
  const { rows } = await q('SELECT o.*, c.name AS cafe_name, c.slug AS cafe_slug, c.allow_cancel, c.contact_phone FROM orders o JOIN cafes c ON c.id=o.cafe_id WHERE o.id=$1', [req.params.id]);
  if (!rows[0]) return bad(res, 'Order not found', 404);
  const o = rows[0];
  res.json({ ...publicOrder(o), cafe_name: o.cafe_name, cafe_slug: o.cafe_slug, built_by: BUILT_BY, cancelled_by: o.cancelled_by || null,
    can_cancel: !!o.allow_cancel && o.status === 'new', cafe_phone: o.contact_phone || '' });
});
// Customer cancellation: only if the cafe switched it on, and only before the cafe has started the order.
app.post('/api/orders/:id/cancel', async (req, res) => {
  const { rows } = await q(`UPDATE orders o SET status='cancelled', cancelled_by='customer', updated_at=now()
    FROM cafes c WHERE c.id=o.cafe_id AND o.id=$1 AND o.status='new' AND c.allow_cancel RETURNING o.id, o.cafe_id`, [req.params.id]);
  if (!rows[0]) return bad(res, 'This order can no longer be cancelled. Please contact the cafe.', 409);
  const { rows: cs } = await q('SELECT slug FROM cafes WHERE id=$1', [rows[0].cafe_id]);
  broadcast(cs[0].slug, 'order', { id: rows[0].id, cancelled: true });
  res.json({ ok: true });
});

// ------------------------------------------------------------ admin API
const attempts = new Map(); // simple brute-force guard: ip+slug -> {n, until}
app.post('/api/c/:slug/admin/login', async (req, res) => {
  const cafe = await getCafe(req.params.slug);
  if (!cafe) return bad(res, 'Cafe not found', 404);
  const key = `${req.ip}|${cafe.slug}`;
  const a = attempts.get(key) || { n: 0, until: 0 };
  if (a.until > Date.now()) return bad(res, 'Too many tries. Wait a few minutes.', 429);
  if (!auth.checkPin(String((req.body || {}).pin || ''), cafe.pin_hash)) {
    a.n += 1;
    if (a.n >= 5) { a.until = Date.now() + 10 * 60 * 1000; a.n = 0; }
    attempts.set(key, a);
    return bad(res, 'Wrong PIN', 401);
  }
  if (!cafe.active) return bad(res, `This cafe's account is paused. Please contact ${PLATFORM.name} support${BUILT_BY && BUILT_BY.contact ? ' on ' + BUILT_BY.contact : ''}.`, 403);
  attempts.delete(key);
  q('UPDATE cafes SET last_login_at=now() WHERE id=$1', [cafe.id]).catch(() => {});
  auth.setCookie(res, auth.makeSession(cafe.slug), req.secure);
  res.json({ ok: true, must_change_pin: cafe.must_change_pin });
});
app.post('/api/c/:slug/admin/logout', (_req, res) => { auth.clearCookie(res); res.json({ ok: true }); });

async function requireAdmin(req, res, next) {
  const s = auth.readSession(auth.parseCookies(req.headers.cookie)[auth.COOKIE]);
  const asPlatform = !!(await platformOk(req)); // the platform admin can view and manage any cafe without its password
  if (!asPlatform && (!s || s.slug !== req.params.slug)) return bad(res, 'Not logged in', 401);
  req.cafe = await getCafe(req.params.slug);
  if (!req.cafe) return bad(res, 'Cafe not found', 404);
  req.asPlatform = asPlatform;
  if (!req.cafe.active && !asPlatform) return bad(res, 'This cafe account is paused. Please contact support.', 403);
  // first login with a PIN set by the platform: nothing else works until the owner chooses their own PIN
  const pinOnly = req.method === 'PATCH' && req.path === '/settings' && req.body && req.body.new_pin;
  if (req.cafe.must_change_pin && !req.asPlatform && req.path !== '/me' && !pinOnly && req.path !== '/logout') return res.status(403).json({ error: 'Please choose your own PIN first.', must_change_pin: true });
  next();
}
const admin = express.Router({ mergeParams: true });
app.use('/api/c/:slug/admin', clearOnWrite, requireAdmin, admin); // login/logout are defined above, so they never reach this

admin.get('/me', (req, res) => res.json({ insights: { enabled: req.cafe.insights_enabled, requested: req.cafe.insights_requested }, name: req.cafe.name, must_change_pin: req.cafe.must_change_pin && !req.asPlatform, as_admin: !!req.asPlatform }));
// The owner can delete their own cafe for good. Needs their password as confirmation.
admin.post('/delete', async (req, res) => {
  if (req.asPlatform) return bad(res, 'Use the admin dashboard to delete a cafe.');
  if (!auth.checkPin(String((req.body || {}).pin || ''), req.cafe.pin_hash)) return bad(res, 'That password is not correct.', 401);
  await q('DELETE FROM cafes WHERE id=$1', [req.cafe.id]);
  auth.clearCookie(res);
  res.json({ ok: true });
});

admin.get('/orders', async (req, res) => {
  const { rows } = await q(`
    SELECT * FROM orders WHERE cafe_id=$1 AND (
      status IN ('new','preparing','ready')
      OR (status IN ('done','cancelled') AND updated_at > now() - interval '12 hours'))
    ORDER BY paid_at DESC NULLS LAST LIMIT 100`, [req.cafe.id]);
  const { rows: st } = await q(`
    SELECT count(*)::int AS n, COALESCE(sum(total_paise - fee_paise),0)::int AS total FROM orders
    WHERE cafe_id=$1 AND status IN ('new','preparing','ready','done')
      AND paid_at >= (date_trunc('day', now() AT TIME ZONE $2) AT TIME ZONE $2)`, [req.cafe.id, TZ]);
  res.json({ orders: rows, today: st[0] });
});

admin.get('/orders/find/:ref', async (req, res) => {
  const ref = String(req.params.ref || '').trim();
  let rows;
  if (/^[a-f0-9]{18}$/.test(ref)) ({ rows } = await q("SELECT * FROM orders WHERE id=$1 AND cafe_id=$2 AND status <> 'awaiting_payment'", [ref, req.cafe.id]));
  else if (/^\d{1,6}$/.test(ref)) ({ rows } = await q("SELECT * FROM orders WHERE display_no=$1 AND cafe_id=$2 AND status <> 'awaiting_payment' ORDER BY paid_at DESC LIMIT 1", [Number(ref), req.cafe.id]));
  if (!rows || !rows[0]) return bad(res, 'No order found with that code.', 404);
  res.json(rows[0]);
});
const NEXT = { new: ['preparing', 'ready', 'done', 'cancelled'], preparing: ['ready', 'done'], ready: ['done'] }; // an order can be cancelled only before preparation starts
admin.patch('/orders/:id', async (req, res) => {
  const to = (req.body || {}).status;
  const { rows } = await q('SELECT * FROM orders WHERE id=$1 AND cafe_id=$2', [req.params.id, req.cafe.id]);
  const o = rows[0];
  if (!o) return bad(res, 'Order not found', 404);
  if (!(NEXT[o.status] || []).includes(to)) return bad(res, `Cannot move from ${o.status} to ${to}`, 409);
  await q("UPDATE orders SET status=$1, updated_at=now(), cancelled_by=CASE WHEN $1='cancelled' THEN 'cafe' ELSE cancelled_by END WHERE id=$2", [to, o.id]);
  res.json({ ok: true });
});

admin.get('/stream', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  res.write('retry: 3000\n\n');
  const set = streams.get(req.cafe.slug) || new Set();
  set.add(res); streams.set(req.cafe.slug, set);
  req.on('close', () => set.delete(res));
});

const MENU_COLS = 'id, cafe_id, category, name, price_paise, is_fresh, available, sort, (image IS NOT NULL) AS has_image, image_rev';
const menuFields = (b) => {
  const out = {};
  if (b.name !== undefined) out.name = String(b.name).trim().slice(0, 80);
  if (b.category !== undefined) out.category = String(b.category).trim().slice(0, 40) || 'Menu';
  if (b.price !== undefined) out.price_paise = Math.round(Number(b.price) * 100);
  if (b.is_fresh !== undefined) out.is_fresh = !!b.is_fresh;
  if (b.available !== undefined) out.available = !!b.available;
  return out;
};
const validMenu = (f, full) => (!full || (f.name && Number.isFinite(f.price_paise))) && (f.price_paise === undefined || (Number.isFinite(f.price_paise) && f.price_paise >= 0 && f.price_paise <= 10000000)) && (f.name === undefined || f.name.length > 0);
admin.get('/menu', async (req, res) => {
  const { rows } = await q(`SELECT ${MENU_COLS} FROM menu_items WHERE cafe_id=$1 ORDER BY sort, id`, [req.cafe.id]);
  res.json(rows);
});
admin.post('/menu', async (req, res) => {
  const f = menuFields(req.body || {});
  if (!validMenu(f, true)) return bad(res, 'Name and a valid price are required.');
  const { rows } = await q(
    `INSERT INTO menu_items (cafe_id, category, name, price_paise, is_fresh, available, sort)
     VALUES ($1,$2,$3,$4,$5,TRUE,(SELECT COALESCE(max(sort),0)+1 FROM menu_items WHERE cafe_id=$1)) RETURNING ${MENU_COLS}`,
    [req.cafe.id, f.category || 'Menu', f.name, f.price_paise, !!f.is_fresh]);
  res.json(rows[0]);
});
admin.patch('/menu/:id', async (req, res) => {
  const f = menuFields(req.body || {});
  if (!validMenu(f, false) || !Object.keys(f).length) return bad(res, 'Nothing valid to update.');
  const keys = Object.keys(f);
  const sets = keys.map((k, i) => `${k}=$${i + 3}`).join(', '); // keys come from our own whitelist above
  const { rows } = await q(`UPDATE menu_items SET ${sets} WHERE id=$1 AND cafe_id=$2 RETURNING ${MENU_COLS}`, [req.params.id, req.cafe.id, ...keys.map((k) => f[k])]);
  if (!rows[0]) return bad(res, 'Item not found', 404);
  res.json(rows[0]);
});
// Item photo: the browser shrinks it first (about 480px JPEG); we double-check type and size here.
const looksLikeImage = (b, mime) => (mime === 'image/jpeg' && b[0] === 0xff && b[1] === 0xd8)
  || (mime === 'image/png' && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47)
  || (mime === 'image/webp' && b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP');
admin.put('/menu/:id/image', async (req, res) => {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String((req.body || {}).data || ''));
  if (!m) return bad(res, 'Please choose a JPG, PNG or WebP photo.');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 300 * 1024) return bad(res, 'That photo is too large.');
  if (!looksLikeImage(buf, m[1])) return bad(res, 'That file is not a valid photo.');
  const { rows } = await q('UPDATE menu_items SET image=$3, image_mime=$4, image_rev=image_rev+1 WHERE id=$1 AND cafe_id=$2 RETURNING image_rev',
    [req.params.id, req.cafe.id, buf, m[1]]);
  if (!rows[0]) return bad(res, 'Item not found', 404);
  res.json({ ok: true, image_rev: rows[0].image_rev });
});
admin.put('/logo', async (req, res) => {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String((req.body || {}).data || ''));
  if (!m) return bad(res, 'Please choose a JPG, PNG or WebP image.');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 200 * 1024) return bad(res, 'That logo is too large.');
  if (!looksLikeImage(buf, m[1])) return bad(res, 'That file is not a valid image.');
  const { rows } = await q('UPDATE cafes SET logo=$2, logo_mime=$3, logo_rev=logo_rev+1 WHERE id=$1 RETURNING logo_rev', [req.cafe.id, buf, m[1]]);
  res.json({ ok: true, logo_rev: rows[0].logo_rev });
});
admin.delete('/logo', async (req, res) => {
  await q('UPDATE cafes SET logo=NULL, logo_mime=NULL, logo_rev=logo_rev+1 WHERE id=$1', [req.cafe.id]);
  res.json({ ok: true });
});
admin.delete('/menu/:id/image', async (req, res) => {
  await q('UPDATE menu_items SET image=NULL, image_mime=NULL, image_rev=image_rev+1 WHERE id=$1 AND cafe_id=$2', [req.params.id, req.cafe.id]);
  res.json({ ok: true });
});
admin.delete('/menu/:id', async (req, res) => {
  await q('DELETE FROM menu_items WHERE id=$1 AND cafe_id=$2', [req.params.id, req.cafe.id]);
  res.json({ ok: true });
});

admin.get('/settings', (req, res) => {
  const c = req.cafe, gw = gateway(c);
  res.json({
    name: c.name, is_open: c.is_open, prep_minutes: c.prep_minutes, telegram_chat_id: c.telegram_chat_id || '',
    telegram_available: !!process.env.TELEGRAM_BOT_TOKEN,
    cf_app_id: c.pg_app_id || '', has_secret: !!c.pg_secret,
    mode: gw ? gw.mode : 'demo',
    webhook_url: `${baseUrl(req)}/api/cashfree/webhook/${c.slug}`,
    fee_percent: c.fee_bps / 100, contact_phone: c.contact_phone || '', contact_email: c.contact_email || '', address: c.address || '',
    logo: c.has_logo ? `/c/${c.slug}/logo?v=${c.logo_rev}` : null, site_url: baseUrl(req), built_by: BUILT_BY,
    instagram: c.instagram || '', allow_cancel: c.allow_cancel, map_url: c.map_url || '', platform_name: PLATFORM.name,
    admin_info: req.asPlatform ? { slug: c.slug, temp_password: c.must_change_pin && c.temp_pin ? auth.decrypt(c.temp_pin) : null } : null,
  });
});
admin.patch('/settings', async (req, res) => {
  const b = req.body || {}, sets = [], vals = [req.cafe.id];
  const add = (col, v) => { vals.push(v); sets.push(`${col}=$${vals.length}`); };
  if (b.name !== undefined) { const n = String(b.name).trim().slice(0, 60); if (!n) return bad(res, 'Name cannot be empty'); add('name', n); }
  if (b.is_open !== undefined) add('is_open', !!b.is_open);
  if (b.prep_minutes !== undefined) { const m = Number(b.prep_minutes); if (!Number.isInteger(m) || m < 5 || m > 120) return bad(res, 'Prep time must be 5-120 minutes'); add('prep_minutes', m); }
  if (b.fee_percent !== undefined) {
    const f = Number(b.fee_percent);
    if (!Number.isFinite(f) || f < 0 || f > 5) return bad(res, 'Online payment fee must be between 0% and 5%');
    add('fee_bps', Math.round(f * 100));
  }
  if (b.contact_phone !== undefined) {
    const v = String(b.contact_phone).trim();
    if (v && !PHONE_RE.test(v)) return bad(res, 'Please enter a valid phone number.');
    add('contact_phone', v || null);
  }
  if (b.contact_email !== undefined) {
    const v = String(b.contact_email).trim().slice(0, 120);
    if (v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return bad(res, 'Please enter a valid email address.');
    add('contact_email', v || null);
  }
  if (b.instagram !== undefined) { const v = String(b.instagram).trim(); if (v && !igHandle(v)) return bad(res, 'Enter your Instagram username, for example mycafe'); add('instagram', igHandle(v) || null); }
  if (b.map_url !== undefined) { const v = String(b.map_url).trim().slice(0, 300); if (v && !MAP_RE.test(v)) return bad(res, 'Please paste a Google Maps link (from the Share button in Google Maps).'); add('map_url', v || null); }
  if (b.allow_cancel !== undefined) add('allow_cancel', !!b.allow_cancel);
  if (b.address !== undefined) add('address', String(b.address).trim().slice(0, 300) || null);
  if (b.telegram_chat_id !== undefined) add('telegram_chat_id', String(b.telegram_chat_id).trim() || null);
  if (b.cf_app_id !== undefined) add('pg_app_id', String(b.cf_app_id).trim() || null);
  if (b.cf_secret) add('pg_secret', auth.encrypt(String(b.cf_secret).trim()));
  if (b.clear_gateway) { sets.push('pg_app_id=NULL', 'pg_secret=NULL'); }
  if (b.new_pin) {
    if (!/^\d{4,8}$/.test(String(b.new_pin))) return bad(res, 'Password must be 4-8 digits.');
    if (!req.cafe.must_change_pin && !req.asPlatform && !auth.checkPin(String(b.current_pin || ''), req.cafe.pin_hash)) return bad(res, 'Your current password is not correct.', 401);
    add('pin_hash', auth.hashPin(b.new_pin));
    sets.push('must_change_pin=FALSE', 'temp_pin=NULL');
  }
  if (!sets.length) return bad(res, 'Nothing to update');
  await q(`UPDATE cafes SET ${sets.join(', ')} WHERE id=$1`, vals);
  res.json({ ok: true });
});

// ---- owner: discount codes
admin.get('/discounts', async (req, res) => {
  const { rows } = await q('SELECT id, code, kind, value, min_order_paise, max_uses, uses, active, visible, auto_apply, starts_at, ends_at FROM discounts WHERE cafe_id=$1 ORDER BY id DESC', [req.cafe.id]);
  res.json(rows);
});
admin.post('/discounts', async (req, res) => {
  const b = req.body || {};
  const auto = b.mode === 'auto';
  let code = String(b.code || '').trim().toUpperCase();
  if (auto) code = 'AUTO' + crypto.randomBytes(3).toString('hex').toUpperCase();
  const kind = b.kind === 'flat' ? 'flat' : 'percent';
  const val = kind === 'flat' ? Math.round(Number(b.value) * 100) : Math.round(Number(b.value));
  const min = Math.round(Number(b.min_order || 0) * 100);
  const max = b.max_uses === '' || b.max_uses == null ? null : Math.round(Number(b.max_uses));
  const starts = b.starts_at ? new Date(b.starts_at) : null, ends = b.ends_at ? new Date(b.ends_at) : null;
  if ((starts && isNaN(starts)) || (ends && isNaN(ends))) return bad(res, 'The date or time is not valid.');
  if (ends && ends <= new Date()) return bad(res, 'The end time must be in the future.');
  if (starts && ends && ends <= starts) return bad(res, 'The end time must be after the start time.');
  if (!/^[A-Z0-9]{3,20}$/.test(code)) return bad(res, 'Code must be 3-20 letters or numbers, for example WELCOME10.');
  if (!Number.isFinite(val) || val < 1 || (kind === 'percent' && val > 90) || (kind === 'flat' && val > 100000)) return bad(res, kind === 'percent' ? 'Percent must be 1-90.' : 'Flat amount must be between ₹1 and ₹1000.');
  if (!Number.isFinite(min) || min < 0 || min > 1000000) return bad(res, 'Minimum order is not valid.');
  if (max !== null && (!Number.isInteger(max) || max < 1)) return bad(res, 'Maximum uses must be 1 or more.');
  try {
    const { rows } = await q('INSERT INTO discounts (cafe_id, code, kind, value, min_order_paise, max_uses, visible, auto_apply, starts_at, ends_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id',
      [req.cafe.id, code, kind, val, min, max, auto || b.visible !== false, auto, starts, ends]);
    res.json({ ok: true, id: rows[0].id });
  } catch (e) { if (e.code === '23505') return bad(res, 'You already have a code with that name.'); throw e; }
});
admin.patch('/discounts/:id', async (req, res) => {
  const b = req.body || {};
  if (b.active !== undefined) await q('UPDATE discounts SET active=$3 WHERE id=$1 AND cafe_id=$2', [Number(req.params.id) || 0, req.cafe.id, !!b.active]);
  if (b.visible !== undefined) await q('UPDATE discounts SET visible=$3 WHERE id=$1 AND cafe_id=$2', [Number(req.params.id) || 0, req.cafe.id, !!b.visible]);
  res.json({ ok: true });
});
admin.delete('/discounts/:id', async (req, res) => {
  await q('DELETE FROM discounts WHERE id=$1 AND cafe_id=$2', [Number(req.params.id) || 0, req.cafe.id]);
  res.json({ ok: true });
});

// ---- owner: FAQ (shown to customers on /c/:slug/faq)
admin.get('/faqs', async (req, res) => {
  const { rows } = await q('SELECT id, question, answer FROM faqs WHERE cafe_id=$1 ORDER BY sort, id', [req.cafe.id]);
  res.json(rows);
});
admin.post('/faqs', async (req, res) => {
  const qn = String((req.body || {}).question || '').trim().slice(0, 150), an = String((req.body || {}).answer || '').trim().slice(0, 600);
  if (!qn || !an) return bad(res, 'Please write both a question and an answer.');
  const { rows: n } = await q('SELECT count(*)::int AS n FROM faqs WHERE cafe_id=$1', [req.cafe.id]);
  if (n[0].n >= 30) return bad(res, 'You can add up to 30 questions.');
  await q('INSERT INTO faqs (cafe_id, question, answer, sort) VALUES ($1,$2,$3,(SELECT COALESCE(max(sort),0)+1 FROM faqs WHERE cafe_id=$1))', [req.cafe.id, qn, an]);
  res.json({ ok: true });
});
admin.delete('/faqs/:id', async (req, res) => {
  await q('DELETE FROM faqs WHERE id=$1 AND cafe_id=$2', [Number(req.params.id) || 0, req.cafe.id]);
  res.json({ ok: true });
});

// ---- insights: a paid add-on. The owner asks for it, the admin switches it on after the payment is confirmed.
admin.post('/insights/request', async (req, res) => {
  if (!req.cafe.insights_enabled) await q('UPDATE cafes SET insights_requested=TRUE WHERE id=$1', [req.cafe.id]);
  res.json({ ok: true });
});
admin.get('/insights', async (req, res) => {
  if (!req.cafe.insights_enabled && !req.asPlatform) return bad(res, 'Insights are not unlocked for this cafe yet.', 403);
  const PAID = "status IN ('new','preparing','ready','done')";
  const day = "(date_trunc('day', now() AT TIME ZONE $2) AT TIME ZONE $2)";
  const win = `cafe_id=$1 AND ${PAID} AND paid_at >= ${day} - interval '29 days'`;
  const [sum, daily, top, hours, dows, rep] = await Promise.all([
    q(`SELECT count(*) FILTER (WHERE paid_at >= ${day})::int AS t_orders, COALESCE(sum(total_paise-fee_paise) FILTER (WHERE paid_at >= ${day}),0)::int AS t_paise,
        count(*) FILTER (WHERE paid_at >= ${day} - interval '6 days')::int AS w_orders, COALESCE(sum(total_paise-fee_paise) FILTER (WHERE paid_at >= ${day} - interval '6 days'),0)::int AS w_paise,
        count(*)::int AS m_orders, COALESCE(sum(total_paise-fee_paise),0)::int AS m_paise,
        COALESCE(sum(discount_paise),0)::int AS m_disc, count(*) FILTER (WHERE discount_paise > 0)::int AS m_disc_orders
       FROM orders WHERE ${win}`, [req.cafe.id, TZ]),
    q(`SELECT to_char(d::date, 'YYYY-MM-DD') AS day, COALESCE(sum(o.total_paise-o.fee_paise),0)::int AS paise, count(o.id)::int AS orders
       FROM generate_series((now() AT TIME ZONE $2)::date - 13, (now() AT TIME ZONE $2)::date, '1 day') d
       LEFT JOIN orders o ON o.cafe_id=$1 AND o.${PAID} AND (o.paid_at AT TIME ZONE $2)::date = d::date
       GROUP BY d ORDER BY d`, [req.cafe.id, TZ]),
    q(`SELECT i->>'name' AS name, sum((i->>'qty')::int)::int AS qty FROM orders, jsonb_array_elements(items) i WHERE ${win} GROUP BY 1 ORDER BY qty DESC, name LIMIT 5`, [req.cafe.id, TZ]),
    q(`SELECT extract(hour from paid_at AT TIME ZONE $2)::int AS hr, count(*)::int AS n FROM orders WHERE ${win} GROUP BY 1 ORDER BY 1`, [req.cafe.id, TZ]),
    q(`SELECT extract(dow from paid_at AT TIME ZONE $2)::int AS dow, count(*)::int AS n FROM orders WHERE ${win} GROUP BY 1 ORDER BY 1`, [req.cafe.id, TZ]),
    q(`SELECT count(*)::int AS customers, count(*) FILTER (WHERE n >= 2)::int AS returning FROM (SELECT phone, count(*) AS n FROM orders WHERE ${win} GROUP BY phone) x`, [req.cafe.id, TZ]),
  ]);
  res.json({ ...sum.rows[0], daily: daily.rows, top: top.rows, hours: hours.rows, weekdays: dows.rows, ...rep.rows[0] });
});

// ---- owner: download own orders as CSV (no customer names or phone numbers)
admin.get('/export/orders.csv', async (req, res) => {
  const { rows } = await q(`SELECT display_no, status, created_at, paid_at, pickup, total_paise, fee_paise, discount_paise, discount_code, items
    FROM orders WHERE cafe_id=$1 AND status <> 'awaiting_payment' ORDER BY created_at`, [req.cafe.id]);
  const head = ['order_no', 'status', 'paid_at_ist', 'pickup', 'items', 'discount_code', 'discount_inr', 'fee_inr', 'total_paid_inr'];
  const inr = (p) => (p / 100).toFixed(2);
  const out = rows.map((o) => [o.display_no, o.status, csv.ist(o.paid_at || o.created_at, TZ), o.pickup, o.items.map((i) => `${i.qty} x ${i.name}`).join('; '), o.discount_code || '', inr(o.discount_paise), inr(o.fee_paise), inr(o.total_paise)]);
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${req.cafe.slug}-orders.csv"` }).send(csv.toCsv(head, out));
});

// ------------------------------------------------------------ forgotten password
// The owner enters their cafe ID and the phone number registered for the cafe. A one-time link is then emailed to the cafe's
// email address (if email sending is set up and an address is on file), otherwise the request waits for the admin, who approves
// it and sends the link once. Nobody ever sees or tells the new password: the owner chooses it on the link page.
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
const last10 = (v) => String(v || '').replace(/\D/g, '').slice(-10);
const forgotTries = new Map();
async function sendMail(to, subject, text) {
  if (!process.env.SMTP_HOST) return false;
  try {
    const t = require('nodemailer').createTransport({ host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT || 587), secure: Number(process.env.SMTP_PORT) === 465, auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } });
    await t.sendMail({ from: process.env.MAIL_FROM || process.env.SMTP_USER, to, subject, text });
    return true;
  } catch (e) { console.error('mail failed:', e.message); return false; }
}
app.post('/api/forgot', async (req, res) => {
  const key = `${req.ip}|forgot`;
  const t = forgotTries.get(key) || { n: 0, until: 0 };
  if (t.until > Date.now()) return bad(res, 'Too many requests. Please try again later.', 429);
  t.n += 1; if (t.n >= 6) { t.until = Date.now() + 15 * 60 * 1000; t.n = 0; } forgotTries.set(key, t);
  const id = normId((req.body || {}).id), phone = last10((req.body || {}).phone);
  if (!id || phone.length !== 10) return bad(res, 'Please enter your cafe ID and the 10-digit phone number registered for the cafe.');
  const { rows } = await q('SELECT id, slug, name, contact_phone, contact_email FROM cafes WHERE slug=$1', [id]);
  const c = rows[0];
  if (c && last10(c.contact_phone) === phone) {
    await q("DELETE FROM password_resets WHERE cafe_id=$1 AND status IN ('pending','approved','emailed')", [c.id]);
    const token = crypto.randomBytes(24).toString('hex');
    let status = 'pending';
    if (c.contact_email && await sendMail(c.contact_email, `Reset your ${PLATFORM.name} password`, `Hello,\n\nUse this link to choose a new password for ${c.name} (valid for 24 hours, one use only):\n${baseUrl(req)}/reset?token=${token}\n\nIf you did not ask for this, you can ignore this email.`)) status = 'emailed';
    await q("INSERT INTO password_resets (cafe_id, token_hash, token_enc, status, expires_at) VALUES ($1,$2,$3,$4, now() + interval '24 hours')", [c.id, sha(token), auth.encrypt(token), status]);
  }
  // the same answer whether or not the details matched, so nobody can use this form to find out which cafes exist
  res.json({ ok: true, message: 'Thank you. If the details match our records, a reset link has been emailed to the cafe, or our team will review your request and send you the link.' });
});
app.post('/api/reset', async (req, res) => {
  const key = `${req.ip}|reset`;
  const t = forgotTries.get(key) || { n: 0, until: 0 };
  if (t.until > Date.now()) return bad(res, 'Too many tries. Please wait a few minutes.', 429);
  t.n += 1; if (t.n >= 10) { t.until = Date.now() + 15 * 60 * 1000; t.n = 0; } forgotTries.set(key, t);
  const pw = String((req.body || {}).password || '');
  if (!/^\d{4,8}$/.test(pw)) return bad(res, 'Password must be 4-8 digits.');
  const { rows } = await q("SELECT id, cafe_id FROM password_resets WHERE token_hash=$1 AND status IN ('approved','emailed') AND expires_at > now()", [sha(String((req.body || {}).token || ''))]);
  if (!rows[0]) return bad(res, 'This link has expired or was already used. Please ask for a new one.', 410);
  await q('UPDATE cafes SET pin_hash=$2, must_change_pin=FALSE, temp_pin=NULL WHERE id=$1', [rows[0].cafe_id, auth.hashPin(pw)]);
  await q('DELETE FROM password_resets WHERE cafe_id=$1', [rows[0].cafe_id]);
  clearCaches();
  res.json({ ok: true });
});

// ------------------------------------------------------------ one login for everyone: cafe ID + password
// The platform admin uses the reserved ID (PLATFORM_ADMIN_ID, default "admin"); every other ID is a cafe.
const ADMIN_IDS = [(process.env.PLATFORM_ADMIN_ID || 'admin').toLowerCase(), 'admin'];
const normId = (v) => String(v || '').trim().toLowerCase().replace(/[\s_]+/g, '-'); // "Cafe NBL" -> "cafe-nbl"
const loginTries = new Map();
app.post('/api/login', async (req, res) => {
  const id = normId((req.body || {}).id);
  const pw = String((req.body || {}).password || '');
  const key = `${req.ip}|login`;
  const a = loginTries.get(key) || { n: 0, until: 0 };
  if (a.until > Date.now()) return bad(res, 'Too many tries. Please wait a few minutes.', 429);
  const wrong = () => { a.n += 1; if (a.n >= 6) { a.until = Date.now() + 10 * 60 * 1000; a.n = 0; } loginTries.set(key, a); return bad(res, 'Wrong ID or password.', 401); };
  if (ADMIN_IDS.includes(id)) {
    if (!process.env.PLATFORM_ADMIN_PASSWORD) return bad(res, 'Wrong ID or password.', 401);
    if (!pwOk(pw)) return wrong();
    loginTries.delete(key); auth.setPlatformCookie(res, req.secure, 's');
    return res.json({ ok: true, redirect: '/platform' });
  }
  const { rows: adm } = await q('SELECT id, pin_hash, active FROM admins WHERE username=$1', [id]);
  if (adm[0]) { // an admin added from the dashboard
    if (!auth.checkPin(pw, adm[0].pin_hash) || !adm[0].active) return wrong();
    loginTries.delete(key); auth.setPlatformCookie(res, req.secure, `a${adm[0].id}`);
    return res.json({ ok: true, redirect: '/platform' });
  }
  const cafe = await getCafe(id);
  if (!cafe || !auth.checkPin(pw, cafe.pin_hash)) return wrong();
  if (!cafe.active) return bad(res, `This cafe's account is paused. Please contact ${PLATFORM.name} support${BUILT_BY && BUILT_BY.contact ? ' on ' + BUILT_BY.contact : ''}.`, 403);
  loginTries.delete(key);
  q('UPDATE cafes SET last_login_at=now() WHERE id=$1', [cafe.id]).catch(() => {});
  auth.setCookie(res, auth.makeSession(cafe.slug), req.secure);
  res.json({ ok: true, redirect: `/c/${cafe.slug}/admin`, must_change_pin: cafe.must_change_pin });
});

// "Join" form on the website: stored as a lead that only the platform admin can see
const joinHits = new Map();
app.post('/api/join', async (req, res) => {
  const now = Date.now();
  const hits = (joinHits.get(req.ip) || []).filter((t) => t > now - 3600e3);
  if (hits.length >= 5) return bad(res, 'Too many requests. Please try again later.', 429);
  const b = req.body || {};
  const cafe_name = String(b.cafe_name || '').trim().slice(0, 80), owner_name = String(b.owner_name || '').trim().slice(0, 60);
  const phone = String(b.phone || '').trim(), city = String(b.city || '').trim().slice(0, 60);
  const instagram = igHandle(b.instagram), message = String(b.message || '').trim().slice(0, 300);
  const email = String(b.email || '').trim().slice(0, 120), address = String(b.address || '').trim().slice(0, 200);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return bad(res, 'Please enter a valid email address.');
  if (!cafe_name || !owner_name) return bad(res, 'Please enter your cafe name and your name.');
  if (!PHONE_RE.test(phone)) return bad(res, 'Please enter a valid phone number.');
  hits.push(now); joinHits.set(req.ip, hits);
  await q('INSERT INTO leads (cafe_name, owner_name, phone, city, instagram, message, email, address) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [cafe_name, owner_name, phone, city || null, instagram || null, message || null, email || null, address || null]);
  res.json({ ok: true });
});

// ------------------------------------------------------------ platform admin (the developer: sees every cafe)
const pAttempts = new Map();
const PLATFORM_PW = process.env.PLATFORM_ADMIN_PASSWORD || '';
app.post('/api/platform/login', (req, res) => {
  if (!PLATFORM_PW) return bad(res, 'Platform admin is not set up. Set PLATFORM_ADMIN_PASSWORD on the server.', 503);
  const a = pAttempts.get(req.ip) || { n: 0, until: 0 };
  if (a.until > Date.now()) return bad(res, 'Too many tries. Wait a few minutes.', 429);
  const given = Buffer.from(crypto.createHash('sha256').update(String((req.body || {}).password || '')).digest('hex'));
  const want = Buffer.from(crypto.createHash('sha256').update(PLATFORM_PW).digest('hex'));
  if (!crypto.timingSafeEqual(given, want)) {
    a.n += 1; if (a.n >= 5) { a.until = Date.now() + 10 * 60 * 1000; a.n = 0; }
    pAttempts.set(req.ip, a); return bad(res, 'Wrong password', 401);
  }
  pAttempts.delete(req.ip);
  auth.setPlatformCookie(res, req.secure);
  res.json({ ok: true });
});
app.post('/api/platform/logout', (_req, res) => { auth.clearPlatformCookie(res); res.json({ ok: true }); });
const platformApi = express.Router();
app.use('/api/platform', clearOnWrite, async (req, res, next) => {
  const w = await platformOk(req);
  if (!w) return bad(res, 'Not logged in', 401);
  req.admin = w;
  platformApi(req, res, next);
});
const needMain = (req, res) => (req.admin.super ? true : (bad(res, 'Only the main admin can do this.', 403), false));
platformApi.get('/me', (req, res) => res.json({ super: req.admin.super, username: req.admin.username, name: req.admin.name }));
// ---- admins
platformApi.get('/admins', async (req, res) => {
  if (!needMain(req, res)) return;
  const { rows } = await q('SELECT id, username, name, active, created_at FROM admins ORDER BY id');
  res.json(rows);
});
platformApi.post('/admins', async (req, res) => {
  if (!needMain(req, res)) return;
  const b = req.body || {}, username = normId(b.username), name = String(b.name || '').trim().slice(0, 40), pw = String(b.password || '');
  if (!/^[a-z0-9-]{3,20}$/.test(username)) return bad(res, 'The admin ID must be 3-20 letters, numbers or dashes.');
  if (!name) return bad(res, 'Please enter the admin\'s name.');
  if (pw.length < 8 || pw.length > 72) return bad(res, 'The password must be at least 8 characters.');
  if (ADMIN_IDS.includes(username) || (await q('SELECT 1 FROM cafes WHERE slug=$1', [username])).rows.length) return bad(res, 'That ID is already taken.');
  try { await q('INSERT INTO admins (username, name, pin_hash) VALUES ($1,$2,$3)', [username, name, auth.hashPin(pw)]); }
  catch (e) { if (e.code === '23505') return bad(res, 'That ID is already taken.'); throw e; }
  res.json({ ok: true });
});
platformApi.patch('/admins/:id', async (req, res) => {
  if (!needMain(req, res)) return;
  const id = Number(req.params.id) || 0, b = req.body || {};
  if (b.password !== undefined) {
    const pw = String(b.password);
    if (pw.length < 8 || pw.length > 72) return bad(res, 'The password must be at least 8 characters.');
    await q('UPDATE admins SET pin_hash=$2 WHERE id=$1', [id, auth.hashPin(pw)]);
  }
  if (b.active !== undefined) await q('UPDATE admins SET active=$2 WHERE id=$1', [id, !!b.active]);
  res.json({ ok: true });
});
platformApi.delete('/admins/:id', async (req, res) => {
  if (!needMain(req, res)) return;
  await q('DELETE FROM admins WHERE id=$1', [Number(req.params.id) || 0]);
  res.json({ ok: true });
});
// every added admin can change their own password (the main admin's password is set in the server settings)
platformApi.post('/change-password', async (req, res) => {
  if (req.admin.super) return bad(res, 'The main admin password is changed in the server settings (PLATFORM_ADMIN_PASSWORD).');
  const b = req.body || {}, pw = String(b.password || '');
  const { rows } = await q('SELECT pin_hash FROM admins WHERE id=$1', [req.admin.id]);
  if (!rows[0] || !auth.checkPin(String(b.current || ''), rows[0].pin_hash)) return bad(res, 'Your current password is not correct.', 401);
  if (pw.length < 8 || pw.length > 72) return bad(res, 'The new password must be at least 8 characters.');
  await q('UPDATE admins SET pin_hash=$2 WHERE id=$1', [req.admin.id, auth.hashPin(pw)]);
  res.json({ ok: true });
});

platformApi.get('/leads', async (_req, res) => {
  const { rows } = await q("SELECT * FROM leads WHERE status IN ('new','contacted') ORDER BY created_at DESC LIMIT 100");
  res.json(rows);
});
platformApi.patch('/leads/:id', async (req, res) => {
  const st = ['new', 'contacted', 'done', 'declined'].includes((req.body || {}).status) ? req.body.status : null;
  if (!st) return bad(res, 'Invalid status');
  await q('UPDATE leads SET status=$2 WHERE id=$1', [Number(req.params.id) || 0, st]);
  res.json({ ok: true });
});
// Approve a join request: creates the cafe with the details from the form and a one-time temporary password.
platformApi.post('/leads/:id/approve', async (req, res) => {
  const { rows } = await q('SELECT * FROM leads WHERE id=$1', [Number(req.params.id) || 0]);
  const l = rows[0];
  if (!l) return bad(res, 'Request not found', 404);
  if (l.status === 'approved') return bad(res, 'This request was already approved.');
  const base = String((req.body || {}).slug || l.cafe_name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 34) || 'cafe';
  const pin = String(crypto.randomInt(100000, 1000000));
  for (let i = 0; i < 20; i++) {
    const slug = i === 0 ? base : `${base}-${i + 1}`;
    if (!SLUG_RE.test(slug) || await slugReserved(slug)) continue;
    try {
      await q('INSERT INTO cafes (slug, name, pin_hash, must_change_pin, contact_phone, contact_email, address, instagram, temp_pin, trial_ends_at) VALUES ($1,$2,$3,TRUE,$4,$5,$6,$7,$8, now() + interval \'7 days\')',
        [slug, l.cafe_name, auth.hashPin(pin), l.phone, l.email, [l.address, l.city].filter(Boolean).join(', ') || null, l.instagram, auth.encrypt(pin)]);
      await q("UPDATE leads SET status='approved' WHERE id=$1", [l.id]);
      return res.json({ ok: true, slug, pin, name: l.cafe_name, owner: l.owner_name, phone: l.phone });
    } catch (e) { if (e.code !== '23505') throw e; }
  }
  bad(res, 'Could not find a free cafe ID. Please create the cafe by hand.');
});
platformApi.get('/cafes', async (_req, res) => {
  const { rows } = await q(`
    SELECT c.id, c.slug, c.name, c.is_open, c.active, c.must_change_pin, c.last_login_at, c.created_at, c.contact_phone, c.instagram, c.temp_pin, c.insights_enabled, c.insights_requested, c.trial_ends_at, c.paid_until,
      (c.pg_app_id IS NOT NULL) AS has_keys, left(c.pg_app_id, 4) AS key_prefix,
      (SELECT count(*)::int FROM menu_items m WHERE m.cafe_id=c.id) AS menu_items,
      COALESCE(s.total_orders,0) AS total_orders, COALESCE(s.total_paise,0) AS total_paise, s.last_order_at,
      COALESCE(s.today_orders,0) AS today_orders, COALESCE(s.today_paise,0) AS today_paise
    FROM cafes c LEFT JOIN LATERAL (
      SELECT count(*) FILTER (WHERE status IN ('new','preparing','ready','done'))::int AS total_orders,
        COALESCE(sum(total_paise - fee_paise) FILTER (WHERE status IN ('new','preparing','ready','done')),0)::int AS total_paise,
        max(paid_at) AS last_order_at,
        count(*) FILTER (WHERE status IN ('new','preparing','ready','done') AND paid_at >= (date_trunc('day', now() AT TIME ZONE $1) AT TIME ZONE $1))::int AS today_orders,
        COALESCE(sum(total_paise - fee_paise) FILTER (WHERE status IN ('new','preparing','ready','done') AND paid_at >= (date_trunc('day', now() AT TIME ZONE $1) AT TIME ZONE $1)),0)::int AS today_paise
      FROM orders o WHERE o.cafe_id=c.id) s ON TRUE
    ORDER BY c.id`, [TZ]);
  res.json(rows.map(({ temp_pin, ...r }) => ({ ...r, temp_password: r.must_change_pin && temp_pin ? auth.decrypt(temp_pin) : null, mode: r.has_keys ? (/^TEST/i.test(r.key_prefix) ? 'test' : 'live') : 'demo' })));
});
platformApi.post('/cafes', async (req, res) => {
  const name = String((req.body || {}).name || '').trim().slice(0, 60);
  const slug = String((req.body || {}).slug || name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')).trim().slice(0, 40);
  if (!name) return bad(res, 'Please enter the cafe name.');
  if (!SLUG_RE.test(slug) || await slugReserved(slug)) return bad(res, 'Web address must be 2-40 letters, numbers or dashes.');
  const pin = String(crypto.randomInt(100000, 1000000));
  try {
    await q('INSERT INTO cafes (slug, name, pin_hash, must_change_pin, temp_pin, trial_ends_at) VALUES ($1,$2,$3,TRUE,$4, now() + interval \'7 days\')', [slug, name, auth.hashPin(pin), auth.encrypt(pin)]);
  } catch (e) { if (e.code === '23505') return bad(res, 'A cafe with that web address already exists.'); throw e; }
  res.json({ ok: true, slug, pin }); // the PIN is shown once; only its hash is stored
});
platformApi.patch('/cafes/:slug', async (req, res) => {
  const c = await getCafe(req.params.slug);
  if (!c) return bad(res, 'Cafe not found', 404);
  const b = req.body || {};
  if (b.active !== undefined) {
    await q('UPDATE cafes SET active=$2 WHERE id=$1', [c.id, !!b.active]);
    return res.json({ ok: true });
  }
  if (b.insights_enabled !== undefined) { await q('UPDATE cafes SET insights_enabled=$2, insights_requested=FALSE WHERE id=$1', [c.id, !!b.insights_enabled]); return res.json({ ok: true }); }
  if (b.trial_ends_at !== undefined) {
    const d = b.trial_ends_at ? new Date(`${b.trial_ends_at}T23:59:59+05:30`) : null;
    if (d && isNaN(d)) return bad(res, 'That date is not valid.');
    await q('UPDATE cafes SET trial_ends_at=$2 WHERE id=$1', [c.id, d]);
    return res.json({ ok: true });
  }
  if (b.paid_months !== undefined) {
    const n = Math.round(Number(b.paid_months));
    if (!(n >= 1 && n <= 12)) return bad(res, 'Choose 1 to 12 months.');
    await q("UPDATE cafes SET paid_until = GREATEST(COALESCE(paid_until, now()), now()) + ($2 || ' months')::interval WHERE id=$1", [c.id, String(n)]);
    return res.json({ ok: true });
  }
  if (b.clear_paid) { await q('UPDATE cafes SET paid_until=NULL WHERE id=$1', [c.id]); return res.json({ ok: true }); }
  if (b.reset_pin) {
    const pin = String(crypto.randomInt(100000, 1000000));
    await q('UPDATE cafes SET pin_hash=$2, must_change_pin=TRUE, temp_pin=$3 WHERE id=$1', [c.id, auth.hashPin(pin), auth.encrypt(pin)]);
    return res.json({ ok: true, pin });
  }
  bad(res, 'Nothing to update');
});

platformApi.get('/resets', async (_req, res) => {
  const { rows } = await q("SELECT r.id, r.created_at, c.name, c.slug, c.contact_phone FROM password_resets r JOIN cafes c ON c.id=r.cafe_id WHERE r.status='pending' AND r.expires_at > now() ORDER BY r.id");
  res.json(rows);
});
platformApi.post('/resets/:id/approve', async (req, res) => {
  const { rows } = await q("UPDATE password_resets SET status='approved', expires_at = now() + interval '24 hours' WHERE id=$1 AND status IN ('pending','approved') RETURNING token_enc, cafe_id", [Number(req.params.id) || 0]);
  if (!rows[0]) return bad(res, 'Request not found', 404);
  const { rows: c } = await q('SELECT name, slug, contact_phone FROM cafes WHERE id=$1', [rows[0].cafe_id]);
  res.json({ ok: true, link: `${baseUrl(req)}/reset?token=${auth.decrypt(rows[0].token_enc)}`, name: c[0].name, slug: c[0].slug, phone: c[0].contact_phone });
});
platformApi.delete('/resets/:id', async (req, res) => { await q('DELETE FROM password_resets WHERE id=$1', [Number(req.params.id) || 0]); res.json({ ok: true }); });
platformApi.delete('/cafes/:slug', async (req, res) => {
  const c = await getCafe(req.params.slug);
  if (!c) return bad(res, 'Cafe not found', 404);
  await q('DELETE FROM cafes WHERE id=$1', [c.id]); // menu, orders, offers and FAQs go with it
  res.json({ ok: true });
});

// Anonymised data exports for analysis / model training. No names, phone numbers or free-text notes.
const FIVE = "o.status IN ('new','preparing','ready','done','cancelled')";
platformApi.get('/export/orders.csv', async (_req, res) => {
  const { rows } = await q(`SELECT o.id, c.slug, o.phone, o.created_at, o.paid_at, o.pickup, o.status, o.cancelled_by, o.total_paise, o.fee_paise, o.discount_paise, o.discount_code, o.items
    FROM orders o JOIN cafes c ON c.id=o.cafe_id WHERE ${FIVE} ORDER BY o.created_at`);
  const head = ['order_ref', 'cafe', 'customer_ref', 'created_at_ist', 'hour_ist', 'weekday_ist', 'pickup_type', 'status', 'cancelled_by', 'item_count', 'subtotal_inr', 'discount_inr', 'discount_used', 'fee_inr', 'total_paid_inr'];
  const inr = (p) => (p / 100).toFixed(2);
  const out = rows.map((o) => {
    const t = csv.parts(o.paid_at || o.created_at, TZ);
    const sub = o.total_paise - o.fee_paise + o.discount_paise;
    return [csv.hash(o.id), o.slug, auth.pseudonym(o.phone), csv.ist(o.paid_at || o.created_at, TZ), t.hour, t.weekday, o.pickup === 'asap' ? 'asap' : 'scheduled', o.status, o.cancelled_by || '',
      o.items.reduce((n, i) => n + i.qty, 0), inr(sub), inr(o.discount_paise), o.discount_code ? 'yes' : 'no', inr(o.fee_paise), inr(o.total_paise)];
  });
  csv.send(res, 'orders.csv', head, out);
});
platformApi.get('/export/order_items.csv', async (_req, res) => {
  const { rows } = await q(`SELECT o.id, c.slug, o.items FROM orders o JOIN cafes c ON c.id=o.cafe_id WHERE ${FIVE} ORDER BY o.created_at`);
  const out = [];
  for (const o of rows) for (const i of o.items) out.push([csv.hash(o.id), o.slug, i.id, i.name, i.qty, (i.price_paise / 100).toFixed(2)]);
  csv.send(res, 'order_items.csv', ['order_ref', 'cafe', 'item_id', 'item_name', 'qty', 'unit_price_inr'], out);
});
platformApi.get('/export/menu.csv', async (_req, res) => {
  const { rows } = await q('SELECT m.id, c.slug, m.category, m.name, m.price_paise, m.is_fresh, m.available FROM menu_items m JOIN cafes c ON c.id=m.cafe_id ORDER BY c.id, m.sort, m.id');
  csv.send(res, 'menu.csv', ['item_id', 'cafe', 'category', 'name', 'price_inr', 'made_fresh', 'in_stock'], rows.map((r) => [r.id, r.slug, r.category, r.name, (r.price_paise / 100).toFixed(2), r.is_fresh, r.available]));
});
platformApi.get('/export/cafes.csv', async (_req, res) => {
  const { rows } = await q('SELECT slug, created_at, is_open, active, prep_minutes, fee_bps FROM cafes ORDER BY id');
  csv.send(res, 'cafes.csv', ['cafe', 'created_at_ist', 'open', 'active', 'prep_minutes', 'fee_percent'], rows.map((r) => [r.slug, csv.ist(r.created_at, TZ), r.is_open, r.active, r.prep_minutes, r.fee_bps / 100]));
});

// Public list of registered, active cafes (name, address, directions) for the "Order food" page
dirCache = { t: 0, rows: [] };
app.get('/api/cafes', async (_req, res) => {
  if (dirCache.t < Date.now()) {
    const { rows } = await q('SELECT slug, name, address, map_url, (logo IS NOT NULL) AS has_logo, logo_rev, is_open FROM cafes WHERE active AND ($1 OR (pg_app_id IS NOT NULL AND pg_secret IS NOT NULL)) ORDER BY name', [ALLOW_DEMO]);
    dirCache = { t: Date.now() + 20000, rows: rows.map((r) => ({ slug: r.slug, name: r.name, address: r.address || '', map: mapLink(r), logo: r.has_logo ? `/c/${r.slug}/logo?v=${r.logo_rev}` : null, is_open: r.is_open })) };
  }
  res.set('Cache-Control', 'no-cache').json(dirCache.rows);
});
app.get('/vendor/jsqr.js', (_req, res) => { res.set('Cache-Control', 'public, max-age=604800').sendFile(require.resolve('jsqr/dist/jsQR.js')); });
// Optional: keep the (free, sleepy) database awake during the day. Set KEEP_DB_WARM=1. Uses extra free-tier compute hours.
if (process.env.KEEP_DB_WARM === '1') setInterval(() => { const h = Number(new Date().toLocaleString('en-GB', { hour: '2-digit', hour12: false, timeZone: TZ })); if (h >= 8 && h < 23) q('SELECT 1').catch(() => {}); }, 4 * 60 * 1000).unref();

// ------------------------------------------------------------ static + errors
app.use(express.static(PUB, {
  index: false,
  setHeaders: (res, file) => res.set('Cache-Control', /\.(js|css|html|json)$/.test(file) ? 'no-cache' : 'public, max-age=86400'),
}));
app.use((err, _req, res, _next) => {
  console.error(err);
  if (!res.headersSent) res.status(500).json({ error: 'Something went wrong. Please try again.' });
});

const PORT = process.env.PORT || 3000;
migrate().then(() => {
  // tidy up abandoned checkouts once an hour
  setInterval(() => q("DELETE FROM orders WHERE status='awaiting_payment' AND created_at < now() - interval '2 days'").catch(() => {}), 3600e3).unref();
  app.listen(PORT, () => console.log(`cafe-order listening on :${PORT}`));
}).catch((e) => { console.error('Startup failed:', e.message); process.exit(1); });
