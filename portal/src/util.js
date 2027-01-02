// Small shared helpers: errors, encoding, encryption, dates and input checks.

export class HttpError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}
export const fail = (status, code) => { throw new HttpError(status, code); };
export const now = () => Math.floor(Date.now() / 1000);
export const uuid = () => crypto.randomUUID();

// ---- encoding -------------------------------------------------------------
const enc = new TextEncoder();
const dec = new TextDecoder();
export function b64url(bytes) {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function unb64url(text) {
  const s = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}
export const randomToken = (bytes = 32) => b64url(crypto.getRandomValues(new Uint8Array(bytes)));

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32(bytes) {
  let bits = 0, value = 0, out = '';
  for (const b of bytes) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
    value &= (1 << bits) - 1;
  }
  if (bits) out += B32[(value << (5 - bits)) & 31];
  return out;
}
export function unbase32(text) {
  let bits = 0, value = 0;
  const out = [];
  for (const c of text) {
    value = (value << 5) | B32.indexOf(c); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
    value &= (1 << bits) - 1;
  }
  return new Uint8Array(out);
}

// ---- keyed hashing and encryption. Every key comes from APP_SECRET. --------
async function subkey(env, label) {
  if (!env.APP_SECRET || env.APP_SECRET.length < 32) throw new Error('APP_SECRET is missing or too short');
  const root = await crypto.subtle.importKey('raw', enc.encode(env.APP_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', root, enc.encode('delamora-portal/' + label));
}
export async function keyedHash(env, label, text) {
  const key = await crypto.subtle.importKey('raw', await subkey(env, label), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(text)));
}
// `context` ties the encrypted value to its row, so it cannot be moved to another one.
export async function encrypt(env, text, context) {
  const key = await crypto.subtle.importKey('raw', await subkey(env, 'encrypt'), 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(context) }, key, enc.encode(text));
  return b64url(iv) + '.' + b64url(data);
}
export async function decrypt(env, sealed, context) {
  const [iv, data] = sealed.split('.').map(unb64url);
  const key = await crypto.subtle.importKey('raw', await subkey(env, 'encrypt'), 'AES-GCM', false, ['decrypt']);
  return dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(context) }, key, data));
}
export function sameText(a, b) {
  const x = enc.encode(String(a)), y = enc.encode(String(b));
  let diff = x.length ^ y.length;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ (y[i % y.length] ?? 0);
  return diff === 0;
}

// ---- dates, always Pacific time --------------------------------------------
export const TZ = 'America/Los_Angeles';
export function pacific(date = new Date()) { // 'YYYY-MM-DDTHH:MM'
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
export const today = () => pacific().slice(0, 10);
export function addDays(date, days) {
  const d = new Date(date + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export function addMonths(date, months) { // keeps the day; callers only use days 1 to 28
  const d = new Date(date + 'T12:00:00Z');
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
}
export const daysBetween = (a, b) => Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 86400000);

// ---- input checks. Each returns the clean value or stops with a 400. --------
export const check = {
  text(v, max, { required = false, code = 'invalid' } = {}) {
    if (v == null) v = '';
    if (typeof v !== 'string') fail(400, code);
    // eslint-disable-next-line no-control-regex
    v = v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim();
    if (v.length > max || (required && !v)) fail(400, code);
    return v;
  },
  line(v, max, opts) { return check.text(v, max, opts).replace(/\n/g, ' '); },
  email(v) {
    v = check.line(v, 200, { required: true, code: 'bad_email' }).toLowerCase();
    if (!/^[^\s@<>(),;:"\\[\]]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(v)) fail(400, 'bad_email');
    return v;
  },
  one(v, list, code = 'invalid') { if (!list.includes(v)) fail(400, code); return v; },
  date(v, code = 'bad_date') {
    if (typeof v !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(v)) fail(400, code);
    const d = new Date(v + 'T12:00:00Z');
    if (isNaN(d) || d.toISOString().slice(0, 10) !== v) fail(400, code);
    return v;
  },
  datetime(v, code = 'bad_date') {
    if (typeof v !== 'string' || !/^20\d\d-\d\d-\d\dT([01]\d|2[0-3]):[0-5]\d$/.test(v)) fail(400, code);
    check.date(v.slice(0, 10), code);
    return v;
  },
  period(v) {
    if (v == null || v === '') return '';
    if (typeof v !== 'string' || !/^20\d\d-(0[1-9]|1[0-2])$/.test(v)) fail(400, 'bad_date');
    return v;
  },
  int(v, min, max, code = 'invalid') {
    if (!Number.isSafeInteger(v) || v < min || v > max) fail(400, code);
    return v;
  },
};

export async function rateLimit(env, key, limit, seconds) {
  const t = now();
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits (key, count, reset_at) VALUES (?1, 1, ?2)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN reset_at <= ?3 THEN 1 ELSE count + 1 END,
       reset_at = CASE WHEN reset_at <= ?3 THEN ?2 ELSE reset_at END
     RETURNING count`).bind(key, t + seconds, t).first();
  return row.count <= limit;
}

export async function settings(env) {
  const { results } = await env.DB.prepare('SELECT key, value FROM settings').all();
  return Object.fromEntries(results.map((r) => [r.key, r.value]));
}
