// Usage:  npm run setup-nbl            (or: npm run setup-nbl -- 482913   to choose the owner PIN if the cafe is new)
// Puts the real Cafe NBL menu and logo into the cafe with slug "cafe-nbl".
// - creates the cafe if it does not exist yet (default PIN 123456), otherwise keeps its PIN, name and keys
// - REPLACES the menu with the one in scripts/data/nbl-menu.js (photos you added to items with the same name are kept)
// - past orders are not touched
const fs = require('fs');
const path = require('path');
const { q, migrate, pool } = require('../src/db');
const { hashPin } = require('../src/auth');
const MENU = require('./data/nbl-menu');

(async () => {
  await migrate();
  let { rows } = await q("SELECT id FROM cafes WHERE slug='cafe-nbl'");
  let created = false;
  if (!rows[0]) {
    rows = (await q("INSERT INTO cafes (slug, name, pin_hash) VALUES ('cafe-nbl','Cafe NBL',$1) RETURNING id", [hashPin(process.argv[2] || '123456')])).rows;
    created = true;
  }
  const id = rows[0].id;
  const logo = fs.readFileSync(path.join(__dirname, 'data', 'nbl-logo.png'));
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: old } = await client.query('SELECT category, name, image, image_mime, image_rev FROM menu_items WHERE cafe_id=$1 AND image IS NOT NULL', [id]);
    const photos = new Map(old.map((o) => [`${o.category}|${o.name}`.toLowerCase(), o]));
    await client.query('DELETE FROM menu_items WHERE cafe_id=$1', [id]);
    let i = 0, kept = 0;
    for (const [cat, name, price, fresh] of MENU) {
      const ph = photos.get(`${cat}|${name}`.toLowerCase());
      if (ph) kept++;
      await client.query(
        'INSERT INTO menu_items (cafe_id, category, name, price_paise, is_fresh, sort, image, image_mime, image_rev) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [id, cat, name, price * 100, !!fresh, i++, ph ? ph.image : null, ph ? ph.image_mime : null, ph ? ph.image_rev + 1 : 0]);
    }
    await client.query("UPDATE cafes SET logo=$2, logo_mime='image/png', logo_rev=logo_rev+1 WHERE id=$1", [id, logo]);
    await client.query('COMMIT');
    console.log(`${created ? 'Created Cafe NBL (PIN ' + (process.argv[2] || '123456') + ') and loaded' : 'Loaded'} ${MENU.length} menu items and the logo. Kept ${kept} existing photos.`);
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
    await pool.end();
  }
})().catch((e) => { console.error('Failed:', e.message); process.exit(1); });
