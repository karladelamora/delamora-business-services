// Runs the real API code against an in-memory SQLite database and file store.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { handle } from '../src/app.js';
import { totpAt, makeLink } from '../src/auth.js';

class Statement {
  constructor(db, sql, args = []) { Object.assign(this, { db, sql, args }); }
  bind(...args) {
    if (args.some((a) => a === undefined)) throw new TypeError('undefined can not be bound: ' + this.sql);
    return new Statement(this.db, this.sql, args);
  }
  exec() {
    const before = this.db.prepare('SELECT total_changes() AS n').get().n;
    const results = this.db.prepare(this.sql).all(...this.args).map((r) => ({ ...r }));
    return { results, meta: { changes: this.db.prepare('SELECT total_changes() AS n').get().n - before } };
  }
  async all() { return this.exec(); }
  async run() { return this.exec(); }
  async first(col) { const r = this.exec().results[0]; return r ? (col ? r[col] : r) : null; }
}
export function makeEnv() {
  const sql = new DatabaseSync(':memory:');
  sql.exec('PRAGMA foreign_keys = ON');
  for (const f of readdirSync(new URL('../migrations/', import.meta.url)).sort()) sql.exec(readFileSync(new URL('../migrations/' + f, import.meta.url), 'utf8'));
  const files = new Map();
  return {
    sql, files,
    DB: {
      prepare: (s) => new Statement(sql, s),
      async batch(list) { sql.exec('BEGIN'); try { const r = list.map((s) => s.exec()); sql.exec('COMMIT'); return r; } catch (e) { sql.exec('ROLLBACK'); throw e; } },
    },
    FILES: {
      async put(key, body, { sha256 } = {}) { const b = new Uint8Array(await new Response(body).arrayBuffer()); if (sha256 && sha256 !== createHash('sha256').update(b).digest('hex')) throw new Error('put: checksum does not match'); files.set(key, b); return { size: b.length }; },
      async get(key, opts) { const b = files.get(key); if (!b) return null; const part = opts?.range ? b.slice(0, opts.range.length) : b; return { size: b.length, body: part, arrayBuffer: async () => part.buffer.slice(part.byteOffset, part.byteOffset + part.length) }; },
      async head(key) { const b = files.get(key); return b ? { size: b.length, checksums: { sha256: new Uint8Array(createHash('sha256').update(b).digest()).buffer } } : null; },
      async delete(key) { files.delete(key); },
    },
    APP_SECRET: 'test-secret-test-secret-test-secret-1234', TURNSTILE_SECRET: 'x', TURNSTILE_HOSTNAMES: 'portal.test', PORTAL_URL: 'https://portal.test',
  };
}
// Turnstile's answer; tests change it to check that bad ones are refused.
export const turnstile = { success: true, hostname: 'portal.test', action: null };
globalThis.fetch = async (_url, init) => Response.json({ ...turnstile, action: turnstile.action || JSON.parse(init.body).response });

export const keyOf = (password) => createHash('sha256').update(password).digest('base64url'); // stands in for the browser's stretching
export class Browser {
  constructor(env, ip = '1.1.1.1') { this.env = env; this.ip = ip; this.jar = {}; }
  async call(method, path, body, headers = {}) {
    const init = { method, headers: { Origin: 'https://portal.test', 'CF-Connecting-IP': this.ip, 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/140', Cookie: Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join('; '), ...headers } };
    if (body instanceof Uint8Array) { init.body = body; init.headers['Content-Length'] ??= String(body.length); } else if (body) { init.body = JSON.stringify(body); init.headers['Content-Type'] = 'application/json'; }
    const r = await handle(new Request('https://portal.test/api' + path, init), this.env, () => {});
    for (const c of r.headers.getSetCookie()) { const [, k, v, rest] = c.match(/^([^=]+)=([^;]*)(.*)$/); if (/Max-Age=0/.test(rest)) delete this.jar[k]; else this.jar[k] = v; }
    const type = r.headers.get('Content-Type') || '';
    return { status: r.status, headers: r.headers, data: type.includes('json') ? await r.json() : await r.text() };
  }
  get(p) { return this.call('GET', p); }
  post(p, b = {}) { return this.call('POST', p, b); }
  login(email, password) { return this.post('/auth/login', { email, key: keyOf(password), turnstile: 'login' }); }
}
export const codeFor = (secret, shift = 0) => totpAt(secret, Math.floor(Date.now() / 30000) + shift);

// Makes an account and walks it through the real invitation and authenticator steps.
export async function person(env, role, email, { save = false, ip } = {}) {
  const id = crypto.randomUUID();
  env.sql.prepare('INSERT INTO users (id, role, email, name, created_at) VALUES (?,?,?,?,1)').run(id, role, email, email.split('@')[0]);
  const b = new Browser(env, ip), url = await makeLink(env, id, 'invite');
  await b.post('/auth/link/use', { token: url.split('#')[1], key: keyOf('first password') });
  const { data: { secret } } = await b.post('/auth/enroll/start');
  const r = await b.post('/auth/enroll/verify', { code: await codeFor(secret, -1), save });
  if (r.status !== 200) throw new Error('enroll ' + JSON.stringify(r.data));
  return Object.assign(b, { id, email, secret, codes: r.data.codes });
}
