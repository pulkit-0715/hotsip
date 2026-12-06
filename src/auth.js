const crypto = require('crypto');

const SECRET = process.env.SESSION_SECRET || (process.env.NODE_ENV === 'production' ? null : 'dev-only-secret-change-me');
if (!SECRET) {
  console.error('SESSION_SECRET must be set in production.');
  process.exit(1);
}

// ---- PIN hashing (scrypt) ----
function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(pin), salt, 32).toString('hex');
  return `${salt}:${hash}`;
}
function checkPin(pin, stored) {
  const [salt, hash] = String(stored).split(':');
  if (!salt || !hash) return false;
  const test = crypto.scryptSync(String(pin), salt, 32);
  const real = Buffer.from(hash, 'hex');
  return test.length === real.length && crypto.timingSafeEqual(test, real);
}

// ---- Signed session cookie: slug.expiry.sig ----
const sign = (s) => crypto.createHmac('sha256', SECRET).update(s).digest('hex');
const DAYS = 30;
function makeSession(slug, days = DAYS) {
  const exp = Date.now() + days * 864e5;
  const body = `${slug}.${exp}`;
  return `${body}.${sign(body)}`;
}
function readSession(token) {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length < 3) return null;
  const sig = parts.pop();
  const body = parts.join('.');
  const good = sign(body);
  if (sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return null;
  const exp = Number(parts[parts.length - 1]);
  if (!exp || exp < Date.now()) return null;
  return { slug: parts.slice(0, -1).join('.') };
}
function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}
const COOKIE = 'cafe_admin';
function setCookie(res, value, secure) {
  res.setHeader('Set-Cookie',
    `${COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${DAYS * 86400}${secure ? '; Secure' : ''}`);
}
function clearCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; Max-Age=0`);
}

// ---- Platform (super admin) session: its own cookie, 7 days, reserved name that no cafe slug can have ----
const PCOOKIE = 'platform_admin', PDAYS = 7, PNAME = '_platform';
// who: 's' = the main admin (set in the server settings), 'a<id>' = an admin added from the dashboard
function setPlatformCookie(res, secure, who = 's') {
  res.setHeader('Set-Cookie', `${PCOOKIE}=${encodeURIComponent(makeSession(`${PNAME}:${who}`, PDAYS))}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${PDAYS * 86400}${secure ? '; Secure' : ''}`);
}
function clearPlatformCookie(res) { res.setHeader('Set-Cookie', `${PCOOKIE}=; Path=/; HttpOnly; Max-Age=0`); }
function platformWho(req) {
  const s = readSession(parseCookies(req.headers.cookie)[PCOOKIE]);
  if (!s) return null;
  if (s.slug === PNAME || s.slug === `${PNAME}:s`) return { super: true };
  const m = new RegExp(`^${PNAME}:a(\\d+)$`).exec(s.slug);
  return m ? { super: false, id: Number(m[1]) } : null;
}
// short stable pseudonym for a phone number, used in the anonymised CSV exports (cannot be reversed without the server secret)
const pseudonym = (text) => sign('cust:' + text).slice(0, 14);

// ---- Encrypt gateway secrets at rest (AES-256-GCM) ----
const KEY = crypto.scryptSync(SECRET, 'cafe-order-secrets', 32);
function encrypt(text) {
  if (!text) return null;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return `enc:${iv.toString('hex')}:${c.getAuthTag().toString('hex')}:${enc.toString('hex')}`;
}
function decrypt(blob) {
  if (!blob) return null;
  if (!blob.startsWith('enc:')) return blob;
  const [, iv, tag, data] = blob.split(':');
  const d = crypto.createDecipheriv('aes-256-gcm', KEY, Buffer.from(iv, 'hex'));
  d.setAuthTag(Buffer.from(tag, 'hex'));
  return Buffer.concat([d.update(Buffer.from(data, 'hex')), d.final()]).toString('utf8');
}

module.exports = { hashPin, checkPin, makeSession, readSession, parseCookies, setCookie, clearCookie, COOKIE, encrypt, decrypt, setPlatformCookie, clearPlatformCookie, platformWho, PCOOKIE, pseudonym };
