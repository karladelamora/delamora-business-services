// Sign-in: password, then an authenticator code unless this device was saved.
//
// Passwords are stretched in the browser (PBKDF2-SHA256, 600,000 rounds, see
// public/app/api.js) so that this stays within the free plan's CPU time. The
// server only ever sees the stretched key, and stores a keyed hash of it: a copy
// of the database alone is not enough to start guessing, and each guess would
// still cost the full 600,000 rounds.
import {
  HttpError, fail, now, uuid, randomToken, base32, unbase32, keyedHash, encrypt, decrypt, sameText, check, rateLimit,
} from './util.js';
import { notify, audit } from './notify.js';

const SESSION = '__Host-dlm_session';
const DEVICE = '__Host-dlm_device';
const SESSION_HOURS = 12;
const IDLE_HOURS = 2;
const PENDING_MINUTES = 20;      // time to finish the authenticator step
export const DEVICE_DAYS = 30;   // how long a saved device skips the code

// ---- cookies ----------------------------------------------------------------
function readCookie(request, name) {
  for (const part of (request.headers.get('Cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}
const cookie = (name, value, maxAge) => `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${maxAge}`;

export function deviceName(request) {
  const ua = request.headers.get('User-Agent') || '';
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'Mac' : /CrOS/.test(ua) ? 'Chromebook' : /Linux/.test(ua) ? 'Linux' : '';
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\/|FxiOS/.test(ua) ? 'Firefox'
    : /Chrome\/|CriOS/.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return [os, browser].filter(Boolean).join(', ');
}

// ---- sessions -----------------------------------------------------------------
async function startSession(ctx, userId, stage) {
  const { env, request } = ctx;
  const old = readCookie(request, SESSION);
  const token = randomToken();
  const t = now();
  const life = stage === 'full' ? SESSION_HOURS * 3600 : PENDING_MINUTES * 60;
  const work = [
    env.DB.prepare('INSERT INTO sessions (id_hash, user_id, stage, device, created_at, last_seen_at, expires_at) VALUES (?,?,?,?,?,?,?)')
      .bind(await keyedHash(env, 'session', token), userId, stage, deviceName(request), t, t, t + life),
  ];
  if (old) work.push(env.DB.prepare('DELETE FROM sessions WHERE id_hash = ?').bind(await keyedHash(env, 'session', old)));
  if (stage === 'full') work.push(env.DB.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').bind(t, userId));
  await env.DB.batch(work);
  ctx.cookies.push(cookie(SESSION, token, life));
}

export async function loadSession(ctx) {
  const token = readCookie(ctx.request, SESSION);
  if (!token) return null;
  const hash = await keyedHash(ctx.env, 'session', token);
  const row = await ctx.env.DB.prepare(
    `SELECT s.stage, s.last_seen_at, u.id, u.role, u.email, u.name, u.business, u.phone, u.address, u.lang, u.status,
            u.totp_secret, u.totp_enabled, u.password_salt, u.password_hash
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.id_hash = ?1 AND s.expires_at > ?2 AND s.last_seen_at > ?3 AND u.status <> 'disabled'`)
    .bind(hash, now(), now() - IDLE_HOURS * 3600).first();
  if (!row) return null;
  if (now() - row.last_seen_at > 300) {
    await ctx.env.DB.prepare('UPDATE sessions SET last_seen_at = ? WHERE id_hash = ?').bind(now(), hash).run();
  }
  return { ...row, sessionHash: hash };
}

// ---- passwords -----------------------------------------------------------------
function passwordKey(v) {
  if (typeof v !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(v)) fail(400, 'invalid');
  return v;
}
const hashPassword = (env, salt, key) => keyedHash(env, 'password', salt + ':' + key);

// ---- authenticator codes (RFC 6238, SHA-1, 6 digits, 30 seconds) ------------------
export async function totpAt(secret, step) {
  const key = await crypto.subtle.importKey('raw', unbase32(secret), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const msg = new DataView(new ArrayBuffer(8));
  msg.setUint32(0, Math.floor(step / 2 ** 32));
  msg.setUint32(4, step >>> 0);
  const h = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg.buffer));
  const o = h[19] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1000000).padStart(6, '0');
}
// Accepts the codes just before and after the current one; each code works once.
async function useTotp(env, user, code) {
  const secret = await decrypt(env, user.totp_secret, 'totp:' + user.id);
  const current = Math.floor(now() / 30);
  for (const step of [current, current - 1, current + 1]) {
    if (sameText(await totpAt(secret, step), code)) {
      const used = await env.DB.prepare('UPDATE users SET totp_last_step = ?1 WHERE id = ?2 AND totp_last_step < ?1').bind(step, user.id).run();
      return used.meta.changes === 1;
    }
  }
  return false;
}
async function useRecoveryCode(env, user, code) {
  const hash = await keyedHash(env, 'recovery', user.id + ':' + code);
  const r = await env.DB.prepare('UPDATE recovery_codes SET used_at = ? WHERE user_id = ? AND code_hash = ? AND used_at IS NULL')
    .bind(now(), user.id, hash).run();
  return r.meta.changes === 1;
}
async function newRecoveryCodes(env, userId) {
  const codes = Array.from({ length: 8 }, () => base32(crypto.getRandomValues(new Uint8Array(10))).slice(0, 12).replace(/(.{4})(?=.)/g, '$1-'));
  const work = [env.DB.prepare('DELETE FROM recovery_codes WHERE user_id = ?').bind(userId)];
  for (const c of codes) {
    work.push(env.DB.prepare('INSERT INTO recovery_codes (id, user_id, code_hash) VALUES (?,?,?)')
      .bind(uuid(), userId, await keyedHash(env, 'recovery', userId + ':' + c.replace(/-/g, ''))));
  }
  await env.DB.batch(work);
  return codes;
}
async function checkCode(ctx, user, input) {
  if (!(await rateLimit(ctx.env, 'code:' + user.id, 6, 900))) fail(429, 'too_many');
  const code = String(input ?? '').toUpperCase().replace(/[\s-]/g, '');
  const ok = /^\d{6}$/.test(code) ? await useTotp(ctx.env, user, code)
    : /^[A-Z2-7]{12}$/.test(code) ? await useRecoveryCode(ctx.env, user, code) : false;
  if (!ok) {
    await audit(ctx, 'code_failed', user.id, user.id);
    fail(400, 'bad_code');
  }
}

// ---- saved devices ------------------------------------------------------------------
async function saveDevice(ctx, userId) {
  const token = randomToken();
  const t = now();
  await ctx.env.DB.prepare('INSERT INTO trusted_devices (id, user_id, token_hash, device, created_at, last_used_at, expires_at) VALUES (?,?,?,?,?,?,?)')
    .bind(uuid(), userId, await keyedHash(ctx.env, 'device', token), deviceName(ctx.request), t, t, t + DEVICE_DAYS * 86400).run();
  ctx.cookies.push(cookie(DEVICE, token, DEVICE_DAYS * 86400));
}
async function isSavedDevice(ctx, userId) {
  const token = readCookie(ctx.request, DEVICE);
  if (!token) return false;
  const r = await ctx.env.DB.prepare('UPDATE trusted_devices SET last_used_at = ?1 WHERE token_hash = ?2 AND user_id = ?3 AND expires_at > ?1')
    .bind(now(), await keyedHash(ctx.env, 'device', token), userId).run();
  return r.meta.changes === 1;
}

// ---- bot check --------------------------------------------------------------------------
async function humanCheck(ctx, token, action) {
  const { env } = ctx;
  if (typeof token !== 'string' || !token || token.length > 2048) fail(400, 'bot_check');
  const hosts = (env.TURNSTILE_HOSTNAMES || '').split(',').map((h) => h.trim()).filter(Boolean);
  let result;
  try {
    const r = await fetch(env.TURNSTILE_VERIFY_URL || 'https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: env.TURNSTILE_SECRET, response: token, remoteip: ctx.ip }),
      signal: AbortSignal.timeout(8000),
    });
    result = await r.json();
  } catch { fail(503, 'bot_check'); }
  const hostOk = hosts.some((h) => result.hostname === h || (h.startsWith('*.') && result.hostname?.endsWith(h.slice(1))));
  if (!result.success || result.action !== action || !hostOk) fail(400, 'bot_check');
}

// ---- invitation and reset links ------------------------------------------------------------
export async function makeLink(env, userId, kind) {
  const token = randomToken();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM login_links WHERE user_id = ?').bind(userId),
    env.DB.prepare('INSERT INTO login_links (token_hash, user_id, kind, expires_at) VALUES (?,?,?,?)')
      .bind(await keyedHash(env, 'link', token), userId, kind, now() + (kind === 'invite' ? 7 * 86400 : 3600)),
  ]);
  // The token sits after '#', so browsers never send it to a server or in a referrer.
  return `${env.PORTAL_URL}/welcome#${token}`;
}
async function findLink(ctx, token) {
  if (!(await rateLimit(ctx.env, 'link:' + ctx.ip, 30, 900))) fail(429, 'too_many');
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) fail(400, 'bad_link');
  const hash = await keyedHash(ctx.env, 'link', token);
  const row = await ctx.env.DB.prepare(
    `SELECT l.kind, u.id, u.email, u.name, u.lang, u.totp_enabled FROM login_links l JOIN users u ON u.id = l.user_id
     WHERE l.token_hash = ? AND l.used_at IS NULL AND l.expires_at > ? AND u.status <> 'disabled'`).bind(hash, now()).first();
  if (!row) fail(400, 'bad_link');
  return { ...row, hash };
}

const needFull = (ctx) => (ctx.user?.stage === 'full' ? ctx.user : fail(401, 'signed_out'));
const needStage = (ctx, stage) => (ctx.user?.stage === stage ? ctx.user : fail(401, 'signed_out'));

export const authRoutes = {
  'GET /config': async (ctx) => ({ sitekey: ctx.env.TURNSTILE_SITEKEY || '', uploads: Boolean(ctx.env.FILES), deviceDays: DEVICE_DAYS }),

  'GET /me': async ({ user, env }) => {
    if (!user) return { stage: null };
    if (user.stage !== 'full') return { stage: user.stage, lang: user.lang };
    const unread = await env.DB.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL').bind(user.id).first('n');
    const { id, role, email, name, business, phone, address, lang } = user;
    return { stage: 'full', user: { id, role, email, name, business, phone, address, lang }, unread };
  },

  'POST /auth/login': async (ctx) => {
    const { env, body, ip } = ctx;
    const email = check.email(body.email);
    const key = passwordKey(body.key);
    await humanCheck(ctx, body.turnstile, 'login');
    const allowed = (await rateLimit(env, 'login-ip:' + ip, 30, 900)) && (await rateLimit(env, `login:${email}:${ip}`, 8, 900))
      && (await rateLimit(env, 'login-all:' + email, 50, 3600));
    if (!allowed) fail(429, 'too_many');
    const user = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
    const hash = await hashPassword(env, user?.password_salt || 'none', key);
    if (!user?.password_hash || user.status === 'disabled' || !sameText(hash, user.password_hash)) {
      await audit(ctx, 'login_failed', user?.id ?? null, user?.id ?? null);
      fail(400, 'bad_login');
    }
    if (!user.totp_enabled) { await startSession(ctx, user.id, 'enroll'); return { stage: 'enroll' }; }
    if (!(await isSavedDevice(ctx, user.id))) { await startSession(ctx, user.id, 'mfa'); return { stage: 'mfa' }; }
    await startSession(ctx, user.id, 'full');
    await audit(ctx, 'login_saved_device', user.id, user.id);
    return { stage: 'full' };
  },

  'POST /auth/code': async (ctx) => {
    const user = needStage(ctx, 'mfa');
    await checkCode(ctx, user, ctx.body.code);
    await startSession(ctx, user.id, 'full');
    if (ctx.body.save === true) await saveDevice(ctx, user.id);
    await audit(ctx, ctx.body.save === true ? 'login_device_saved' : 'login', user.id, user.id);
    await notify(ctx, user.id, 'new_sign_in', { device: deviceName(ctx.request) }, { link: '/security' });
    return { stage: 'full' };
  },

  'POST /auth/enroll/start': async (ctx) => {
    const user = needStage(ctx, 'enroll');
    if (user.totp_enabled) fail(400, 'invalid');
    let secret;
    if (user.totp_secret) secret = await decrypt(ctx.env, user.totp_secret, 'totp:' + user.id);
    else {
      secret = base32(crypto.getRandomValues(new Uint8Array(20)));
      await ctx.env.DB.prepare('UPDATE users SET totp_secret = ? WHERE id = ? AND totp_enabled = 0')
        .bind(await encrypt(ctx.env, secret, 'totp:' + user.id), user.id).run();
    }
    const label = encodeURIComponent('De La Mora Portal:' + user.email);
    return { secret, uri: `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent('De La Mora Portal')}` };
  },

  'POST /auth/enroll/verify': async (ctx) => {
    const user = needStage(ctx, 'enroll');
    if (user.totp_enabled || !user.totp_secret) fail(400, 'invalid');
    await checkCode(ctx, user, ctx.body.code);
    await ctx.env.DB.prepare("UPDATE users SET totp_enabled = 1, status = 'active' WHERE id = ? AND status <> 'disabled'").bind(user.id).run();
    const codes = await newRecoveryCodes(ctx.env, user.id);
    await startSession(ctx, user.id, 'full');
    if (ctx.body.save === true) await saveDevice(ctx, user.id);
    await audit(ctx, 'authenticator_added', user.id, user.id);
    return { stage: 'full', codes };
  },

  'POST /auth/link': async (ctx) => {
    const { kind, email, name, lang } = await findLink(ctx, ctx.body.token);
    return { kind, email, name, lang };
  },

  'POST /auth/link/use': async (ctx) => {
    const { env, body } = ctx;
    const link = await findLink(ctx, body.token);
    const key = passwordKey(body.key);
    const used = await env.DB.prepare('UPDATE login_links SET used_at = ? WHERE token_hash = ? AND used_at IS NULL').bind(now(), link.hash).run();
    if (used.meta.changes !== 1) fail(400, 'bad_link');
    const salt = randomToken(16);
    await env.DB.batch([
      env.DB.prepare('UPDATE users SET password_salt = ?, password_hash = ? WHERE id = ?').bind(salt, await hashPassword(env, salt, key), link.id),
      env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(link.id),
      env.DB.prepare('DELETE FROM trusted_devices WHERE user_id = ?').bind(link.id),
    ]);
    const stage = link.totp_enabled ? 'mfa' : 'enroll';
    await startSession(ctx, link.id, stage);
    await audit(ctx, 'password_set', link.id, link.id);
    if (link.kind === 'reset') await notify(ctx, link.id, 'password_changed', {}, { link: '/security' });
    return { stage };
  },

  // Always answers the same way, so it can't be used to find out who is a client.
  'POST /auth/forgot': async (ctx) => {
    const { env, body, ip } = ctx;
    const email = check.email(body.email);
    await humanCheck(ctx, body.turnstile, 'forgot');
    if (!(await rateLimit(env, 'forgot-ip:' + ip, 10, 3600))) fail(429, 'too_many');
    const user = await env.DB.prepare("SELECT id, status FROM users WHERE email = ? AND status = 'active'").bind(email).first();
    if (user && (await rateLimit(env, 'forgot:' + email, 3, 3600))) {
      const url = await makeLink(env, user.id, 'reset');
      await notify(ctx, user.id, 'reset', {}, { secret: url, hidden: true });
      await audit(ctx, 'reset_requested', user.id, user.id);
    }
    return {};
  },

  'POST /auth/logout': async (ctx) => {
    if (ctx.user) await ctx.env.DB.prepare('DELETE FROM sessions WHERE id_hash = ?').bind(ctx.user.sessionHash).run();
    ctx.cookies.push(cookie(SESSION, '', 0));
    return {};
  },

  'POST /auth/password': async (ctx) => {
    const user = needFull(ctx);
    const { env, body } = ctx;
    if (!(await rateLimit(env, 'password:' + user.id, 8, 900))) fail(429, 'too_many');
    if (!sameText(await hashPassword(env, user.password_salt, passwordKey(body.current)), user.password_hash)) fail(400, 'bad_password');
    const salt = randomToken(16);
    await env.DB.batch([
      env.DB.prepare('UPDATE users SET password_salt = ?, password_hash = ? WHERE id = ?').bind(salt, await hashPassword(env, salt, passwordKey(body.key)), user.id),
      env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND id_hash <> ?').bind(user.id, user.sessionHash),
      env.DB.prepare('DELETE FROM trusted_devices WHERE user_id = ?').bind(user.id),
    ]);
    await audit(ctx, 'password_changed', user.id, user.id);
    await notify(ctx, user.id, 'password_changed', {}, { link: '/security' });
    return {};
  },

  'GET /security': async (ctx) => {
    const user = needFull(ctx);
    const db = ctx.env.DB;
    const current = readCookie(ctx.request, DEVICE);
    const currentHash = current ? await keyedHash(ctx.env, 'device', current) : '';
    const [devices, sessions, codes] = await db.batch([
      db.prepare('SELECT id, device, created_at, last_used_at, expires_at, token_hash = ? AS current FROM trusted_devices WHERE user_id = ? AND expires_at > ? ORDER BY last_used_at DESC').bind(currentHash, user.id, now()),
      db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE user_id = ? AND stage = 'full' AND expires_at > ? AND last_seen_at > ?").bind(user.id, now(), now() - IDLE_HOURS * 3600),
      db.prepare('SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ? AND used_at IS NULL').bind(user.id),
    ]);
    return { devices: devices.results, sessions: sessions.results[0].n, recoveryLeft: codes.results[0].n };
  },

  'DELETE /security/devices/:id': async (ctx) => {
    const user = needFull(ctx);
    await ctx.env.DB.prepare('DELETE FROM trusted_devices WHERE id = ? AND user_id = ?').bind(ctx.params.id, user.id).run();
    await audit(ctx, 'device_removed', user.id, user.id);
    return {};
  },

  'POST /security/sign-out-everywhere': async (ctx) => {
    const user = needFull(ctx);
    await ctx.env.DB.batch([
      ctx.env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND id_hash <> ?').bind(user.id, user.sessionHash),
      ctx.env.DB.prepare('DELETE FROM trusted_devices WHERE user_id = ?').bind(user.id),
    ]);
    await audit(ctx, 'signed_out_everywhere', user.id, user.id);
    return {};
  },

  'POST /security/recovery-codes': async (ctx) => {
    const user = needFull(ctx);
    await checkCode(ctx, user, ctx.body.code);
    await audit(ctx, 'recovery_codes_replaced', user.id, user.id);
    return { codes: await newRecoveryCodes(ctx.env, user.id) };
  },
};
export { HttpError };
