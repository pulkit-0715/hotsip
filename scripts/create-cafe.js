// Usage: npm run create-cafe -- <slug> "<Cafe Name>" [pin]
// Creates a cafe and prints the links to hand to the owner.
const { q, migrate, pool } = require('../src/db');
const { hashPin } = require('../src/auth');

(async () => {
  const [slug, name, pinArg] = process.argv.slice(2);
  if (!slug || !name || !/^[a-z0-9-]{2,40}$/.test(slug)) {
    console.log('Usage: npm run create-cafe -- <slug> "<Cafe Name>" [pin]\n  slug: lowercase letters, numbers, dashes (e.g. cafe-nbl)');
    process.exit(1);
  }
  const pin = pinArg || String(Math.floor(100000 + Math.random() * 900000));
  await migrate();
  try {
    await q('INSERT INTO cafes (slug, name, pin_hash) VALUES ($1,$2,$3)', [slug, name, hashPin(pin)]);
  } catch (e) {
    if (e.code === '23505') { console.error(`A cafe with slug "${slug}" already exists.`); process.exit(1); }
    throw e;
  }
  const base = process.env.BASE_URL || 'http://localhost:' + (process.env.PORT || 3000);
  console.log(`\nCreated "${name}"\n`);
  console.log(`  Customer link / QR : ${base}/c/${slug}`);
  console.log(`  Printable QR poster: ${base}/c/${slug}/qr`);
  console.log(`  Owner dashboard    : ${base}/c/${slug}/admin`);
  console.log(`  Owner PIN          : ${pin}\n`);
  await pool.end();
})().catch((e) => { console.error(e); process.exit(1); });
