require('./env');
const { Pool } = require('pg');

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set. See README.md.');
  process.exit(1);
}

// Neon needs SSL. Local Postgres usually does not.
const needsSsl = /neon\.tech|sslmode=require/.test(url);
const pool = new Pool({
  connectionString: url,
  ssl: needsSsl ? { rejectUnauthorized: false } : false,
  max: 5,
  idleTimeoutMillis: 20000,
  keepAlive: true,
});
pool.on('error', (e) => console.error('pg pool error', e.message));

const q = (text, params) => pool.query(text, params);

async function migrate() {
  await q(`
    CREATE TABLE IF NOT EXISTS cafes (
      id SERIAL PRIMARY KEY,
      slug TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      pin_hash TEXT NOT NULL,
      is_open BOOLEAN NOT NULL DEFAULT TRUE,
      prep_minutes INT NOT NULL DEFAULT 15,
      pg_app_id TEXT,
      pg_secret TEXT,
      razorpay_webhook_secret TEXT,
      telegram_chat_id TEXT,
      order_counter INT NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS menu_items (
      id SERIAL PRIMARY KEY,
      cafe_id INT NOT NULL REFERENCES cafes(id) ON DELETE CASCADE,
      category TEXT NOT NULL DEFAULT 'Menu',
      name TEXT NOT NULL,
      price_paise INT NOT NULL CHECK (price_paise >= 0),
      is_fresh BOOLEAN NOT NULL DEFAULT FALSE,
      available BOOLEAN NOT NULL DEFAULT TRUE,
      sort INT NOT NULL DEFAULT 0
    );
    ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS image BYTEA;
    ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS image_mime TEXT;
    ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS image_rev INT NOT NULL DEFAULT 0;
    CREATE INDEX IF NOT EXISTS menu_cafe_idx ON menu_items(cafe_id);
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      cafe_id INT NOT NULL REFERENCES cafes(id) ON DELETE CASCADE,
      display_no INT,
      customer_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      note TEXT,
      pickup TEXT NOT NULL,
      items JSONB NOT NULL,
      total_paise INT NOT NULL,
      status TEXT NOT NULL DEFAULT 'awaiting_payment',
      gw_order_id TEXT,
      gw_payment_id TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      paid_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    -- online payment fee (basis points: 200 = 2%), contact details for the policy pages, logo
    ALTER TABLE cafes ADD COLUMN IF NOT EXISTS fee_bps INT NOT NULL DEFAULT 200;
    ALTER TABLE cafes ADD COLUMN IF NOT EXISTS contact_phone TEXT;
    ALTER TABLE cafes ADD COLUMN IF NOT EXISTS contact_email TEXT;
    ALTER TABLE cafes ADD COLUMN IF NOT EXISTS address TEXT;
    ALTER TABLE cafes ADD COLUMN IF NOT EXISTS logo BYTEA;
    ALTER TABLE cafes ADD COLUMN IF NOT EXISTS logo_mime TEXT;
    ALTER TABLE cafes ADD COLUMN IF NOT EXISTS logo_rev INT NOT NULL DEFAULT 0;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS fee_paise INT NOT NULL DEFAULT 0;
    -- platform controls, instagram, optional customer cancel, discounts, FAQ
    ALTER TABLE cafes ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT TRUE;
    ALTER TABLE cafes ADD COLUMN IF NOT EXISTS must_change_pin BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE cafes ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ;
    ALTER TABLE cafes ADD COLUMN IF NOT EXISTS instagram TEXT;
    ALTER TABLE cafes ADD COLUMN IF NOT EXISTS map_url TEXT;
    ALTER TABLE cafes ADD COLUMN IF NOT EXISTS allow_cancel BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_paise INT NOT NULL DEFAULT 0;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_code TEXT;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancelled_by TEXT;
    CREATE TABLE IF NOT EXISTS discounts (
      id SERIAL PRIMARY KEY,
      cafe_id INT NOT NULL REFERENCES cafes(id) ON DELETE CASCADE,
      code TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('percent','flat')),
      value INT NOT NULL CHECK (value > 0),
      min_order_paise INT NOT NULL DEFAULT 0,
      max_uses INT,
      uses INT NOT NULL DEFAULT 0,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (cafe_id, code)
    );
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='cafes' AND column_name='razorpay_key_id') THEN
        ALTER TABLE cafes RENAME COLUMN razorpay_key_id TO pg_app_id;
        ALTER TABLE cafes RENAME COLUMN razorpay_key_secret TO pg_secret;
      END IF;
      IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='orders' AND column_name='rzp_order_id') THEN
        ALTER TABLE orders RENAME COLUMN rzp_order_id TO gw_order_id;
        ALTER TABLE orders RENAME COLUMN rzp_payment_id TO gw_payment_id;
      END IF;
    END $$;
    ALTER TABLE discounts ADD COLUMN IF NOT EXISTS visible BOOLEAN NOT NULL DEFAULT TRUE;
    ALTER TABLE discounts ADD COLUMN IF NOT EXISTS auto_apply BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE discounts ADD COLUMN IF NOT EXISTS starts_at TIMESTAMPTZ;
    ALTER TABLE discounts ADD COLUMN IF NOT EXISTS ends_at TIMESTAMPTZ;
    ALTER TABLE cafes ADD COLUMN IF NOT EXISTS temp_pin TEXT;
    ALTER TABLE cafes ADD COLUMN IF NOT EXISTS insights_enabled BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE cafes ADD COLUMN IF NOT EXISTS insights_requested BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE cafes ADD COLUMN IF NOT EXISTS trial_ends_at TIMESTAMPTZ;
    ALTER TABLE cafes ADD COLUMN IF NOT EXISTS paid_until TIMESTAMPTZ;
    CREATE TABLE IF NOT EXISTS admins (
      id SERIAL PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      pin_hash TEXT NOT NULL,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS password_resets (
      id SERIAL PRIMARY KEY,
      cafe_id INT NOT NULL REFERENCES cafes(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL,
      token_enc TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      expires_at TIMESTAMPTZ NOT NULL
    );
    CREATE TABLE IF NOT EXISTS leads (
      id SERIAL PRIMARY KEY,
      cafe_name TEXT NOT NULL,
      owner_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      city TEXT,
      instagram TEXT,
      message TEXT,
      status TEXT NOT NULL DEFAULT 'new',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS email TEXT;
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS address TEXT;
    CREATE TABLE IF NOT EXISTS faqs (
      id SERIAL PRIMARY KEY,
      cafe_id INT NOT NULL REFERENCES cafes(id) ON DELETE CASCADE,
      question TEXT NOT NULL,
      answer TEXT NOT NULL,
      sort INT NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS orders_cafe_status_idx ON orders(cafe_id, status);
    CREATE INDEX IF NOT EXISTS orders_gw_idx ON orders(gw_order_id);
  `);
}

module.exports = { pool, q, migrate };
