import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { makeEnv, person, Browser, codeFor, keyOf, turnstile } from './helpers.js';
import { handle } from '../src/app.js';
import { makeLink } from '../src/auth.js';
import { today, addDays } from '../src/util.js';
import { renderEmail } from '../src/notify.js';

const PDF = new TextEncoder().encode('%PDF-1.7 test');
const ok = (r, status = 200) => { assert.equal(r.status, status, JSON.stringify(r.data)); return r.data; };
const refused = (r, status, code) => { assert.equal(r.status, status, JSON.stringify(r.data)); if (code) assert.equal(r.data.error, code); };
const upload = (b, path, bytes = PDF) => b.call('PUT', path, bytes, { 'Content-Type': 'application/octet-stream' });
const setup = async () => { const env = makeEnv(); return { env, karla: await person(env, 'admin', 'karla@x.test'), ana: await person(env, 'client', 'ana@x.test'), ben: await person(env, 'client', 'ben@x.test') }; };
const line = (unit = 10000, qty = 1000) => ({ description: 'Books', qty, unit });
const invoiceFor = async (karla, user, extra = {}) => ok(await karla.post('/admin/invoices', { user_id: user.id, issue_date: today(), due_date: addDays(today(), 15), items: [line()], ...extra })).id;

test('nothing opens without signing in', async () => {
  const env = makeEnv(), b = new Browser(env);
  for (const p of ['/dashboard', '/documents', '/documents/x/file', '/appointments', '/invoices', '/invoices/x', '/notifications', '/signatures', '/signatures/x', '/admin/signatures', '/admin/signatures/x', '/security', '/admin/overview', '/admin/clients', '/admin/clients/x', '/admin/documents', '/admin/appointments', '/admin/invoices', '/admin/invoices/x', '/admin/settings']) refused(await b.get(p), 401, 'signed_out');
});

test('a client can use no admin route at all', async () => {
  const { ana, env } = await setup();
  const { readFileSync } = await import('node:fs');
  const routes = ['app', 'signatures'].flatMap((f) => [...readFileSync(new URL(`../src/${f}.js`, import.meta.url), 'utf8').matchAll(/^ +'(\w+) (\/admin[^']*)'/gm)]);
  assert.ok(routes.length >= 37);
  for (const [, method, path] of routes) refused(await ana.call(method, path.replace(/:id/g, ana.id), method === 'GET' ? undefined : {}), 403, 'forbidden');
  assert.ok(env);
});

test('one client never sees or changes another client’s things', async () => {
  const { env, karla, ana, ben } = await setup();
  const doc = ok(await upload(ana, '/documents?name=a.pdf&category=receipts')).id;
  const inv = await invoiceFor(karla, ana); ok(await karla.post(`/admin/invoices/${inv}/send`));
  ok(await ana.post('/appointments', { topic: 't', mode: 'phone', option1: addDays(today(), 3) + 'T10:00' }));
  ok(await karla.post(`/admin/clients/${ana.id}/requests`, { categories: ['receipts'], period: '2026-12' }));
  const appt = ok(await ana.get('/appointments')).items[0].id, req = ok(await ana.get('/documents')).requests[0].id;
  refused(await ben.get(`/documents/${doc}/file`), 404); refused(await ben.call('DELETE', '/documents/' + doc), 404);
  refused(await ben.get('/invoices/' + inv), 404); refused(await ben.post(`/appointments/${appt}/cancel`), 404);
  refused(await upload(ben, `/documents?name=b.pdf&request=${req}`), 404);
  const device = (await person(env, 'client', 'cy@x.test', { save: true }));
  const id = ok(await device.get('/security')).devices[0].id; ok(await ben.call('DELETE', '/security/devices/' + id)); assert.equal(ok(await device.get('/security')).devices.length, 1);
  for (const p of ['/documents', '/invoices', '/appointments', '/dashboard']) assert.ok(!JSON.stringify(ok(await ben.get(p))).includes(ana.id), p);
  assert.equal(ok(await ben.get('/documents')).documents.length, 0);
  ok(await ana.get(`/documents/${doc}/file`)); ok(await karla.get(`/documents/${doc}/file`));
});

test('sign-in needs the code, unless this device was saved', async () => {
  const env = makeEnv(), ana = await person(env, 'client', 'ana@x.test'), b = new Browser(env, '2.2.2.2');
  refused(await b.login('ana@x.test', 'wrong'), 400, 'bad_login');
  assert.equal(ok(await b.login('ana@x.test', 'first password')).stage, 'mfa');
  refused(await b.get('/dashboard'), 401);
  refused(await b.post('/auth/code', { code: '000000' }), 400, 'bad_code');
  refused(await b.post('/auth/code', { code: await codeFor(ana.secret, -1) }), 400, 'bad_code'); // already used when enrolling
  ok(await b.post('/auth/code', { code: await codeFor(ana.secret, 0), save: true })); ok(await b.get('/dashboard'));
  await b.post('/auth/logout'); refused(await b.get('/dashboard'), 401);
  assert.equal(ok(await b.login('ana@x.test', 'first password')).stage, 'full');
  const other = new Browser(env, '3.3.3.3'); other.jar['__Host-dlm_device'] = 'made-up';
  assert.equal(ok(await other.login('ana@x.test', 'first password')).stage, 'mfa');
  const ben = await person(env, 'client', 'ben@x.test'); assert.ok(ben); // a saved device works only for its own account
  assert.equal(ok(await b.login('ben@x.test', 'first password')).stage, 'mfa');
  env.sql.prepare('UPDATE trusted_devices SET expires_at = 1').run();
  assert.equal(ok(await b.login('ana@x.test', 'first password')).stage, 'mfa');
});

test('recovery codes work once; changing the password clears everything else', async () => {
  const env = makeEnv(), ana = await person(env, 'client', 'ana@x.test', { save: true });
  const b = new Browser(env, '2.2.2.2');
  await b.login('ana@x.test', 'first password'); ok(await b.post('/auth/code', { code: ana.codes[0], save: true }));
  const c = new Browser(env, '2.2.2.3'); await c.login('ana@x.test', 'first password'); refused(await c.post('/auth/code', { code: ana.codes[0] }), 400);
  refused(await ana.post('/auth/password', { current: keyOf('nope'), key: keyOf('second') }), 400, 'bad_password');
  ok(await ana.post('/auth/password', { current: keyOf('first password'), key: keyOf('second') }));
  refused(await b.get('/dashboard'), 401); ok(await ana.get('/dashboard'));
  refused(await b.login('ana@x.test', 'first password'), 400); assert.equal(ok(await b.login('ana@x.test', 'second')).stage, 'mfa');
});

test('guessing is stopped', async () => {
  const env = makeEnv(), ana = await person(env, 'client', 'ana@x.test'), b = new Browser(env, '9.9.9.9');
  for (let i = 0; i < 8; i++) refused(await b.login('ana@x.test', 'guess' + i), 400);
  refused(await b.login('ana@x.test', 'first password'), 429, 'too_many');
  const c = new Browser(env, '8.8.8.8'); await c.login('ana@x.test', 'first password');
  for (let i = 0; i < 5; i++) await c.post('/auth/code', { code: '111111' });
  refused(await c.post('/auth/code', { code: await codeFor(ana.secret) }), 429);
});

test('bot check, other websites and expired sessions are refused', async () => {
  const env = makeEnv(), ana = await person(env, 'client', 'ana@x.test'), b = new Browser(env, '2.2.2.2');
  for (const bad of [{ success: false }, { hostname: 'evil.test' }, { action: 'forgot' }]) { const old = { ...turnstile }; Object.assign(turnstile, bad); refused(await b.login('ana@x.test', 'first password'), 400, 'bot_check'); Object.assign(turnstile, old); }
  refused(await ana.call('POST', '/notifications/read', {}, { Origin: 'https://evil.test' }), 403);
  const noOrigin = new Request('https://portal.test/api/notifications/read', { method: 'POST', body: '{}', headers: { Cookie: `__Host-dlm_session=${ana.jar['__Host-dlm_session']}` } });
  assert.equal((await handle(noOrigin, env, () => {})).status, 403);
  env.sql.prepare('UPDATE sessions SET last_seen_at = last_seen_at - 7300').run(); refused(await ana.get('/dashboard'), 401);
});

test('links work once, expire, and never reveal who is a client', async () => {
  const env = makeEnv(), ana = await person(env, 'client', 'ana@x.test'), b = new Browser(env, '2.2.2.2');
  const unknown = await b.post('/auth/forgot', { email: 'nobody@x.test', turnstile: 'forgot' }), known = await b.post('/auth/forgot', { email: 'ana@x.test', turnstile: 'forgot' });
  assert.deepEqual([unknown.status, unknown.data], [known.status, known.data]);
  const token = (await makeLink(env, ana.id, 'reset')).split('#')[1];
  assert.equal(ok(await b.post('/auth/link/use', { token, key: keyOf('new') })).stage, 'mfa'); // a reset never skips the authenticator
  refused(await b.post('/auth/link/use', { token, key: keyOf('again') }), 400, 'bad_link');
  const old = (await makeLink(env, ana.id, 'reset')).split('#')[1]; env.sql.prepare('UPDATE login_links SET expires_at = 1').run();
  refused(await b.post('/auth/link', { token: old }), 400, 'bad_link');
  assert.ok(!JSON.stringify(env.sql.prepare('SELECT * FROM notifications').all()).includes('welcome#'), 'links are stored encrypted');
});

test('turning off access signs the client out and keeps them out', async () => {
  const { karla, ana, env } = await setup();
  ok(await karla.post(`/admin/clients/${ana.id}/access`, { on: false })); refused(await ana.get('/dashboard'), 401); refused(await ana.login('ana@x.test', 'first password'), 400);
  ok(await karla.post(`/admin/clients/${ana.id}/access`, { on: true })); assert.equal(ok(await ana.login('ana@x.test', 'first password')).stage, 'mfa');
  ok(await karla.post(`/admin/clients/${ana.id}/invite`)); refused(await ana.login('ana@x.test', 'first password'), 400);
  refused(await karla.post(`/admin/clients/${karla.id}/access`, { on: false }), 404); assert.ok(env);
});

test('uploads: only allowed, matching, bounded files are kept', async () => {
  const { env, ana, karla } = await setup(), before = env.files.size;
  refused(await upload(ana, '/documents?name=a.exe&category=other'), 400, 'file_type');
  refused(await upload(ana, '/documents?name=a.html&category=other'), 400, 'file_type');
  refused(await upload(ana, '/documents?name=a.pdf&category=other', new TextEncoder().encode('<html>')), 400, 'file_type');
  refused(await ana.call('PUT', '/documents?name=a.pdf&category=other', PDF, { 'Content-Length': String(26 * 1024 * 1024) }), 413, 'file_big');
  assert.equal(env.files.size, before); assert.equal(env.sql.prepare('SELECT COUNT(*) n FROM documents').get().n, 0);
  const { id } = ok(await upload(ana, '/documents?name=' + encodeURIComponent('año "1"/é.pdf') + '&category=receipts&period=2026-12'));
  const r = await ana.get(`/documents/${id}/file`); ok(r);
  assert.match(r.headers.get('Content-Disposition'), /^attachment; filename="a_o _1__ _\.pdf"|^attachment/); assert.equal(r.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(env.sql.prepare('SELECT keep_until k FROM documents').get().k, `${Number(today().slice(0, 4)) + 7}-12-31`);
  ok(await karla.post(`/admin/documents/${id}/reviewed`)); refused(await ana.call('DELETE', '/documents/' + id), 404); // reviewed records stay
  env.sql.prepare('UPDATE documents SET size = 8999999999').run(); refused(await upload(ana, '/documents?name=b.pdf&category=receipts'), 507, 'storage_full');
  ok(await karla.call('DELETE', '/admin/documents/' + id)); assert.equal(env.files.size, before);
});

test('document requests go from open to sent to accepted or returned', async () => {
  const { karla, ana } = await setup();
  ok(await karla.post(`/admin/clients/${ana.id}/requests`, { categories: ['bank_statement', 'receipts'], period: '2026-12', due_date: today() }));
  const [a] = ok(await ana.get('/dashboard')).requests;
  const { id } = ok(await upload(ana, `/documents?name=x.pdf&request=${a.id}&category=tax`));
  const now = () => ana.get('/documents').then((r) => r.data.requests.find((r2) => r2.id === a.id)?.status);
  assert.equal(await now(), 'submitted'); ok(await ana.call('DELETE', '/documents/' + id)); assert.equal(await now(), 'open');
  ok(await upload(ana, `/documents?name=x.pdf&request=${a.id}`)); refused(await karla.post('/admin/requests/' + a.id, { action: 'return' }), 400, 'need_note');
  ok(await karla.post('/admin/requests/' + a.id, { action: 'return', note: 'Page 2 is missing' })); assert.equal(await now(), 'open');
  ok(await upload(ana, `/documents?name=y.pdf&request=${a.id}`)); ok(await karla.post('/admin/requests/' + a.id, { action: 'accept' })); assert.equal(await now(), undefined);
});

test('invoices: exact cents, locked once sent, payments add up', async () => {
  const { env, karla, ana } = await setup();
  const id = await invoiceFor(karla, ana, { items: [line(3333, 1500), line(10000)], discount: 1000, tax_rate: 7750 });
  const d = ok(await karla.get('/admin/invoices/' + id)); assert.deepEqual([d.subtotal, d.tax, d.total], [15000, 1085, 15085]);
  refused(await ana.get('/invoices/' + id), 404); assert.equal(ok(await ana.get('/invoices')).items.length, 0); // drafts are private
  assert.equal(ok(await karla.post(`/admin/invoices/${id}/send`)).number, 'DLM-1001'); refused(await karla.post(`/admin/invoices/${id}/send`), 409);
  refused(await karla.call('PUT', '/admin/invoices/' + id, { issue_date: today(), due_date: today(), items: [line(1)] }), 409, 'not_draft'); refused(await karla.call('DELETE', '/admin/invoices/' + id), 409);
  ok(await ana.call('PATCH', '/me', { name: 'Changed', lang: 'es' })); assert.equal(ok(await ana.get('/invoices/' + id)).bill_to.name, 'ana'); // the sent copy never changes
  const pay = (amount) => karla.post(`/admin/invoices/${id}/payments`, { amount, paid_on: today(), method: 'Zelle' });
  refused(await pay(15086), 400, 'bad_amount'); refused(await pay(-5), 400); refused(await pay(1.5), 400); ok(await pay(5085)); refused(await karla.post(`/admin/invoices/${id}/void`), 409, 'has_payments'); ok(await pay(10000));
  assert.equal(ok(await ana.get('/invoices/' + id)).status, 'paid'); refused(await pay(1), 400);
  const p = ok(await karla.get('/admin/invoices/' + id)).payments[0].id; ok(await karla.call('DELETE', '/admin/payments/' + p)); assert.equal(ok(await ana.get('/invoices/' + id)).status, 'sent');
  const copy = ok(await karla.post(`/admin/invoices/${id}/copy`)).id; assert.equal(ok(await karla.post(`/admin/invoices/${copy}/send`)).number, 'DLM-1002');
  env.sql.prepare("UPDATE settings SET value = '1001' WHERE key = 'invoice_next'").run(); const third = await invoiceFor(karla, ana); assert.equal(ok(await karla.post(`/admin/invoices/${third}/send`)).number, 'DLM-1003');
  refused(await karla.post('/admin/invoices', { user_id: ana.id, issue_date: today(), due_date: addDays(today(), -1), items: [line()] }), 400, 'due_first');
});

test('appointments: request, confirm, change, cancel', async () => {
  const { karla, ana } = await setup(), at = addDays(today(), 3) + 'T10:00';
  refused(await ana.post('/appointments', { topic: 't', mode: 'video', option1: '2020-01-01T10:00' }), 400, 'past_date');
  ok(await ana.post('/appointments', { topic: 'Taxes', mode: 'video', option1: at }));
  const a = ok(await karla.get('/admin/appointments')).items[0]; ok(await karla.post('/admin/appointments/' + a.id, { action: 'confirm', at, location: 'https://meet.test/x' }));
  assert.equal(ok(await ana.get('/dashboard')).appointments[0].status, 'confirmed'); ok(await ana.post(`/appointments/${a.id}/cancel`)); refused(await karla.post('/admin/appointments/' + a.id, { action: 'confirm', at }), 404);
  assert.ok(ok(await karla.get('/notifications')).items.some((n) => n.kind === 'appt_client_cancelled'));
});

test('emails never carry amounts or file names, and escape what people type', async () => {
  const { env, karla, ana } = await setup(); await upload(ana, '/documents?name=secret-salary.pdf&category=payroll');
  const id = await invoiceFor(karla, ana); ok(await karla.post(`/admin/invoices/${id}/send`));
  for (const n of env.sql.prepare('SELECT kind, data FROM notifications').all()) for (const lang of ['en', 'es']) {
    const m = renderEmail({ kind: n.kind, data: JSON.parse(n.data), lang, name: '<b>Ana</b>', url: 'https://portal.test/x', portal: 'https://portal.test' });
    assert.ok(m.subject && m.plain && !/secret-salary|100\.00|undefined/.test(m.plain + m.subject)); assert.ok(!m.html.includes('<b>Ana'));
  }
});

test('signing in the portal: only the right client, the right file, once', async () => {
  const { env, karla, ana, ben } = await setup();
  const sha = createHash('sha256').update(PDF).digest('hex'), file = (q) => upload(karla, `/admin/clients/${ana.id}/signature-file?${q}`);
  refused(await file('name=a.docx&sha256=' + sha), 400, 'pdf_only'); refused(await file('name=a.pdf'), 400); assert.equal((await file('name=a.pdf&sha256=' + 'a'.repeat(64))).status, 500); assert.equal(env.files.size, 0);
  const doc = ok(await file('name=a.pdf&sha256=' + sha)).id, places = [{ p: 0, x: 100, y: 90.5, r: 0 }];
  refused(await karla.post('/admin/signatures', { document_id: doc, method: 'portal', title: '' }), 400, 'need_title'); refused(await karla.post('/admin/signatures', { document_id: doc, method: 'fax', title: 'T' }), 400);
  const { id } = ok(await karla.post('/admin/signatures', { document_id: doc, method: 'portal', title: 'Agreement', places, due_date: today() }));
  refused(await karla.call('DELETE', '/admin/documents/' + doc), 409, 'being_signed');
  const s = ok(await ana.get('/signatures/' + id)); assert.deepEqual([s.sha256, s.places, s.status], [sha, places, 'waiting']); assert.equal(ok(await ana.get('/dashboard')).signatures.length, 1);
  const good = { name: 'Ana Ruiz', role: 'Owner', consent: s.consent.en, lang: 'en', sha256: sha, mark: { type: 'drawn', lines: [[1, 2, 30, 40]] } }, sign = (b, x = {}) => b.post(`/signatures/${id}/sign`, { ...good, ...x });
  refused(await ben.get('/signatures/' + id), 404); refused(await sign(ben), 404); refused(await ben.post(`/signatures/${id}/decline`), 404); refused(await sign(karla), 403);
  refused(await sign(ana, { consent: 'yes' }), 400, 'need_consent'); refused(await sign(ana, { consent: undefined }), 400, 'need_consent'); refused(await sign(ana, { sha256: 'b'.repeat(64) }), 409, 'file_changed'); refused(await sign(ana, { name: ' ' }), 400, 'need_name');
  for (const mark of [null, { type: 'drawn', lines: [] }, { type: 'drawn', lines: [[1, 2, 3]] }, { type: 'drawn', lines: [[1, 2, 9999, 4]] }]) refused(await sign(ana, { mark }), 400);
  ok(await sign(ana, { ip: '6.6.6.6', email: 'fake@x.test' })); refused(await sign(ana), 409, 'sign_closed'); refused(await ana.post(`/signatures/${id}/decline`), 409); refused(await karla.post(`/admin/signatures/${id}/cancel`), 409);
  const r = ok(await karla.get('/admin/signatures/' + id)); assert.deepEqual([r.status, r.signer.name, r.signer.email, r.signer.ip, r.signer.device, r.signer.consent], ['signed', 'Ana Ruiz', 'ana@x.test', '1.1.1.1', 'Windows, Chrome', s.consent.en]);
  assert.equal(JSON.stringify(ok(await ben.get('/signatures'))), '{"items":[]}');
  ok(await karla.call('DELETE', '/admin/documents/' + doc)); assert.equal(ok(await ana.get('/signatures/' + id)).document_id, null); // the record stays
});

test('declining, cancelling and the Zoho Sign route', async () => {
  const { env, karla, ana } = await setup();
  const sha = createHash('sha256').update(PDF).digest('hex'), make = async (method) => ok(await karla.post('/admin/signatures', { document_id: ok(await upload(karla, `/admin/clients/${ana.id}/signature-file?name=a.pdf&sha256=${sha}`)).id, method, title: 'T' })).id;
  const a = await make('portal'); ok(await karla.post(`/admin/signatures/${a}/remind`)); refused(await karla.post(`/admin/signatures/${a}/remind`), 429); ok(await ana.post(`/signatures/${a}/decline`, { reason: 'Wrong price' })); assert.equal(ok(await karla.get('/admin/signatures/' + a)).reason, 'Wrong price');
  const b = await make('portal'); ok(await karla.post(`/admin/signatures/${b}/cancel`)); refused(await ana.get('/signatures/' + b), 404); refused(await ana.post(`/signatures/${b}/decline`), 404);
  refused(await upload(karla, `/admin/signatures/${a}/signed?name=s.pdf`), 409);
  const z = await make('zoho'), s = ok(await ana.get('/signatures/' + z)); refused(await ana.post(`/signatures/${z}/sign`, { name: 'A', consent: s.consent.en, lang: 'en', sha256: sha, mark: { type: 'typed' } }), 409); refused(await karla.post(`/admin/signatures/${z}/remind`), 409);
  assert.equal(env.sql.prepare("SELECT email FROM notifications WHERE kind = 'sign_zoho'").get().email, 'none'); assert.equal(ok(await karla.get('/admin/signatures')).zohoUsed, 1);
  refused(await upload(ana, `/admin/signatures/${z}/signed?name=s.pdf`), 403); ok(await upload(karla, `/admin/signatures/${z}/signed?name=s.pdf`)); const done = ok(await ana.get('/signatures/' + z)); assert.equal(done.status, 'signed'); ok(await ana.get(`/documents/${done.signed_document_id}/file`));
});
