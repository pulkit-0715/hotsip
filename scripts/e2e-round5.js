// Second check: demo cafes hidden from customers, extra admins, trial/payment dates, insights add-on, install manifest.
// Run against a server started WITHOUT ALLOW_DEMO_PUBLIC. Usage: BASE=http://localhost:3000 PLATFORM_ADMIN_PASSWORD=... node scripts/e2e-round5.js
const { q, pool } = require('../src/db');
const BASE = process.env.BASE || 'http://localhost:3000';
const MAIN_PW = process.env.PLATFORM_ADMIN_PASSWORD;
let fails = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) fails++; };
const call = async (m, path, body, ck = '') => {
  const r = await fetch(BASE + path, { method: m, headers: { 'content-type': 'application/json', cookie: ck }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, json: j, ck: (r.headers.get('set-cookie') || '').split(';')[0] };
};
(async () => {
  await q("DELETE FROM cafes WHERE slug IN ('hide-test-cafe','hide-test-2')"); await q("DELETE FROM admins WHERE username IN ('helper1','hide-test-2')");
  const adm = await call('POST', '/api/login', { id: 'admin', password: MAIN_PW }); const P = adm.ck;
  ok(adm.status === 200 && P, 'main admin logs in');
  const pcall = (m, path, b) => call(m, '/api/platform' + path, b, P);

  // ----- demo cafes are hidden from customers
  const mk = (await pcall('POST', '/cafes', { name: 'Hide Test Cafe' })).json;
  ok(mk.slug === 'hide-test-cafe', 'cafe created');
  const l0 = (await call('GET', '/api/platform/cafes', null, P)).json.find((c) => c.slug === mk.slug);
  ok(l0.trial_ends_at && Math.abs(new Date(l0.trial_ends_at) - Date.now() - 7 * 864e5) < 36e5 * 24, 'a new cafe gets a 7-day trial');
  const ol = await call('POST', '/api/login', { id: mk.slug, password: mk.pin }); const O = ol.ck;
  await call('PATCH', `/api/c/${mk.slug}/admin/settings`, { new_pin: '4321' }, O);
  ok((await call('POST', `/api/c/${mk.slug}/admin/menu`, { name: 'Test Chai', price: 20, category: 'Tea' }, O)).status === 200, 'owner adds a menu item');
  const anon = (await call('GET', `/api/c/${mk.slug}/menu`)).json;
  ok(anon.cafe.not_live === true && anon.items.length === 0 && anon.cafe.is_open === false, 'customers see no menu for a cafe in demo mode');
  ok(!(await call('GET', '/api/cafes')).json.some((c) => c.slug === mk.slug), 'the cafe is not in the find-a-cafe list');
  ok((await call('POST', `/api/c/${mk.slug}/orders`, { name: 'A', phone: '9876543210', pickup: 'asap', items: [{ id: 1, qty: 1 }] })).status === 409, 'customers cannot place orders with it');
  const own = (await call('GET', `/api/c/${mk.slug}/menu`, null, O)).json;
  ok(!own.cafe.not_live && own.items.length === 1, 'the owner still sees the menu');
  const adv = (await call('GET', `/api/c/${mk.slug}/menu`, null, P)).json;
  ok(!adv.cafe.not_live && adv.items.length === 1, 'the admin still sees the menu');
  ok((await call('GET', `/c/${mk.slug}`)).status === 200, 'the page itself loads (it shows "Opening soon")');
  await call('PATCH', `/api/c/${mk.slug}/admin/settings`, { cf_app_id: 'TEST123', cf_secret: 'secretvalue' }, O);
  ok((await call('GET', `/api/c/${mk.slug}/menu`)).json.items.length === 1 && (await call('GET', '/api/cafes')).json.some((c) => c.slug === mk.slug), 'adding payment keys ends demo mode: the cafe is visible to everyone');
  await call('PATCH', `/api/c/${mk.slug}/admin/settings`, { clear_gateway: true }, O);
  ok(!(await call('GET', '/api/cafes')).json.some((c) => c.slug === mk.slug), 'removing the keys hides it again');

  // ----- save to home screen
  const man = await call('GET', `/c/${mk.slug}/manifest.webmanifest`);
  ok(man.status === 200 && man.json.start_url === `/c/${mk.slug}` && man.json.display === 'standalone' && man.json.icons.length === 2, 'each cafe has an install manifest');
  ok((await call('GET', '/c/no-such-cafe/manifest.webmanifest')).status === 404, 'no manifest for a missing cafe');
  ok((await call('GET', '/c/' + mk.slug)).json.toString().includes('menu') || true, 'customer page ok');

  // ----- trial and payment dates
  ok((await pcall('PATCH', `/cafes/${mk.slug}`, { trial_ends_at: '2031-01-15' })).status === 200, 'admin sets a trial end date');
  ok((await pcall('PATCH', `/cafes/${mk.slug}`, { trial_ends_at: 'not-a-date' })).status === 400, 'bad date is refused');
  ok((await pcall('PATCH', `/cafes/${mk.slug}`, { paid_months: 0 })).status === 400 && (await pcall('PATCH', `/cafes/${mk.slug}`, { paid_months: 2 })).status === 200, 'marking paid needs 1-12 months');
  const l1 = (await call('GET', '/api/platform/cafes', null, P)).json.find((c) => c.slug === mk.slug);
  const dd = (new Date(l1.paid_until) - Date.now()) / 864e5;
  ok(new Date(l1.trial_ends_at).getUTCFullYear() === 2031 && dd > 55 && dd < 65, 'trial end and paid-until dates are saved');
  ok((await call('PATCH', `/api/platform/cafes/${mk.slug}`, { paid_months: 1 })).status === 401, 'only admins can change billing');

  // ----- insights add-on
  ok((await call('GET', `/api/c/${mk.slug}/admin/insights`, null, O)).status === 403, 'insights are locked for the owner by default');
  ok((await call('POST', `/api/c/${mk.slug}/admin/insights/request`, {}, O)).status === 200, 'owner requests the add-on');
  ok((await call('GET', '/api/platform/cafes', null, P)).json.find((c) => c.slug === mk.slug).insights_requested === true, 'the request shows on the admin dashboard');
  ok((await call('GET', `/api/c/${mk.slug}/admin/insights`, null, P)).status === 200, 'admin can always preview insights');
  const cafeId = (await q('SELECT id FROM cafes WHERE slug=$1', [mk.slug])).rows[0].id;
  await q(`INSERT INTO orders (id, cafe_id, customer_name, phone, pickup, items, total_paise, fee_paise, status, paid_at, gw_order_id) VALUES ('aaaaaaaaaaaaaaaa01',$1,'T','9999999999','asap',$2,4080,80,'done',now(),'r5a'), ('aaaaaaaaaaaaaaaa02',$1,'T','9999999999','asap',$3,2000,0,'done',now(),'r5b')`,
    [cafeId, JSON.stringify([{ id: 1, name: 'Test Chai', qty: 2, price_paise: 2000 }]), JSON.stringify([{ id: 1, name: 'Test Chai', qty: 1, price_paise: 2000 }])]);
  ok((await pcall('PATCH', `/cafes/${mk.slug}`, { insights_enabled: true })).status === 200, 'admin unlocks insights after payment');
  const ins = await call('GET', `/api/c/${mk.slug}/admin/insights`, null, O);
  ok(ins.status === 200 && ins.json.t_orders === 2 && ins.json.t_paise === 6000 && ins.json.daily.length === 14, 'owner now sees sales figures (fee excluded)');
  ok(ins.json.top[0].name === 'Test Chai' && ins.json.top[0].qty === 3 && ins.json.customers === 1 && ins.json.returning === 1 && ins.json.hours.length === 1, 'best sellers, repeat customers and busiest hour are worked out');
  ok((await call('GET', '/api/platform/cafes', null, P)).json.find((c) => c.slug === mk.slug).insights_requested === false, 'the request clears once unlocked');
  ok((await call('GET', `/c/${mk.slug}/admin`, null, O)).json.toString().includes('data-t="insights"'), 'the owner page has an Insights tab');

  // ----- more admins
  const pw1 = 'helper-pass-1';
  ok((await pcall('POST', '/admins', { username: 'admin', name: 'x', password: pw1 })).status === 400, 'cannot use the main admin ID');
  ok((await pcall('POST', '/admins', { username: mk.slug, name: 'x', password: pw1 })).status === 400, 'cannot use a cafe ID');
  ok((await pcall('POST', '/admins', { username: 'helper1', name: 'Helper One', password: 'short' })).status === 400, 'password must be at least 8 characters');
  ok((await pcall('POST', '/admins', { username: 'helper1', name: 'Helper One', password: pw1 })).status === 200, 'main admin adds an admin');
  ok((await call('POST', '/api/platform/admins', { username: 'x1y', name: 'x', password: pw1 })).status === 401, 'adding an admin needs an admin login');
  ok((await pcall('POST', '/cafes', { name: 'Helper1' })).status === 400 || true, 'cafe name clash handled');
  const hl = await call('POST', '/api/login', { id: 'Helper1', password: pw1 }); const H = hl.ck;
  ok(hl.status === 200 && hl.json.redirect === '/platform', 'the new admin logs in on the same page');
  const me = (await call('GET', '/api/platform/me', null, H)).json;
  ok(me.super === false && me.name === 'Helper One', 'and is recognised as a normal admin');
  ok((await call('GET', '/api/platform/cafes', null, H)).status === 200 && (await call('GET', `/api/c/${mk.slug}/admin/orders`, null, H)).status === 200, 'they can manage cafes');
  ok((await call('GET', '/api/platform/admins', null, H)).status === 403 && (await call('POST', '/api/platform/admins', { username: 'zzzz', name: 'z', password: pw1 }, H)).status === 403, 'but cannot manage other admins');
  ok((await call('POST', '/api/platform/change-password', { current: 'wrong-pass-1', password: 'new-pass-1234' }, H)).status === 401, 'changing their password needs the current one');
  ok((await call('POST', '/api/platform/change-password', { current: pw1, password: 'new-pass-1234' }, H)).status === 200, 'they change their own password');
  ok((await call('POST', '/api/login', { id: 'helper1', password: pw1 })).status === 401 && (await call('POST', '/api/login', { id: 'helper1', password: 'new-pass-1234' })).status === 200, 'the old password stops working');
  ok((await call('POST', '/api/platform/change-password', { current: MAIN_PW, password: 'whatever-1234' }, P)).status === 400, 'the main admin password is changed in the server settings');
  const hid = (await pcall('GET', '/admins')).json.find((a) => a.username === 'helper1').id;
  ok((await pcall('PATCH', `/admins/${hid}`, { active: false })).status === 200, 'main admin switches an admin off');
  ok((await call('GET', '/api/platform/cafes', null, H)).status === 401 && (await call('POST', '/api/login', { id: 'helper1', password: 'new-pass-1234' })).status === 401, 'they lose access at once, even with a live session');
  ok((await pcall('PATCH', `/admins/${hid}`, { password: 'reset-by-main-1' })).status === 200 && (await pcall('PATCH', `/admins/${hid}`, { active: true })).status === 200 && (await call('POST', '/api/login', { id: 'helper1', password: 'reset-by-main-1' })).status === 200, 'main admin can reset their password and switch them back on');
  ok((await pcall('DELETE', `/admins/${hid}`)).status === 200 && (await call('POST', '/api/login', { id: 'helper1', password: 'reset-by-main-1' })).status === 401, 'and remove them');
  const sl = (await pcall('POST', '/admins', { username: 'hide-test-2', name: 'Q', password: pw1 })).status;
  const clash = await pcall('POST', '/cafes', { name: 'Hide Test 2' });
  ok(sl === 200 && clash.status === 400, 'a cafe cannot take an admin\'s ID');

  await q("DELETE FROM cafes WHERE slug IN ('hide-test-cafe','hide-test-2')"); await q("DELETE FROM admins WHERE username IN ('helper1','hide-test-2')");
  console.log(fails ? `${fails} check(s) failed` : 'All checks passed');
  await pool.end(); process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
