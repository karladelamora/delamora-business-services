import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { registerHooks } from 'node:module';
import { makeEnv, person } from './helpers.js';
import { today, addDays, now } from '../src/util.js';
import { notify } from '../src/notify.js';

// Cloudflare's socket module, replaced by a plain local connection for the tests.
globalThis.testConnect = ({ hostname, port }) => {
  const s = net.connect(port, hostname);
  return { readable: new ReadableStream({ start(c) { s.on('data', (d) => c.enqueue(new Uint8Array(d))); s.on('end', () => c.close()); s.on('error', (e) => c.error(e)); } }), writable: new WritableStream({ write: (b) => new Promise((y) => { s.write(b, y); }) }), close: async () => { s.destroy(); } };
};
registerHooks({ resolve: (s, c, next) => (s === 'cloudflare:sockets' ? { url: 'data:text/javascript,export const connect = globalThis.testConnect', shortCircuit: true } : next(s, c)) });
const { sendWaiting, daily, reminderStep } = await import('../notifier/index.js');

function mailServer({ rejectTo } = {}) {
  const mails = []; let data = false, buf = '', rcpt = '';
  const server = net.createServer((s) => {
    s.write('220 hi\r\n');
    s.on('data', (d) => {
      buf += d;
      for (;;) {
        const end = data ? buf.indexOf('\r\n.\r\n') : buf.indexOf('\r\n'); if (end < 0) return;
        const text = buf.slice(0, end); buf = buf.slice(end + (data ? 5 : 2));
        if (data) { mails.push({ rcpt, text }); data = false; s.write('250 ok\r\n'); } else if (text.startsWith('EHLO')) s.write('250-me\r\n250 AUTH PLAIN\r\n');
        else if (text === 'DATA') { data = true; s.write('354 go\r\n'); } else if (text.startsWith('RCPT')) { rcpt = text; s.write(rejectTo && text.includes(rejectTo) ? '550 no\r\n' : '250 ok\r\n'); } else s.write(text.startsWith('AUTH') ? '235 ok\r\n' : '250 ok\r\n');
      }
    });
  });
  return new Promise((y) => { server.listen(0, '127.0.0.1', () => y({ mails, port: server.address().port, close: () => server.close() })); });
}

test('reminder days', () => {
  const step = (due) => reminderStep(due, '2027-01-20', 3, [1, 7, 14, 30]);
  assert.deepEqual(['2027-01-25', '2027-01-23', '2027-01-20', '2027-01-19', '2027-01-14', '2027-01-13', '2026-12-01'].map(step), [null, 'soon', 'soon', 'late1', 'late1', 'late7', 'late30']);
});

test('emails go out once each; a refused address does not stop the rest', async () => {
  const env = makeEnv(), a = await person(env, 'client', 'ana@x.test'), b = await person(env, 'client', 'gone@x.test');
  const mail = await mailServer({ rejectTo: 'gone@' }); Object.assign(env, { SMTP_HOST: '127.0.0.1', SMTP_PORT: mail.port, SMTP_USER: 'k@x.test', SMTP_PASS: 'p', SMTP_LOCAL_TEST: '1' });
  env.sql.prepare('DELETE FROM notifications').run(); env.sql.prepare("UPDATE users SET lang = 'es' WHERE id = ?").run(a.id);
  await notify({ env }, b.id, 'doc_shared', {}); await notify({ env }, a.id, 'invite', {}, { secret: 'https://portal.test/welcome#TOKEN', hidden: true });
  await sendWaiting(env); await sendWaiting(env); mail.close();
  assert.equal(mail.mails.length, 1); const text = Buffer.from(mail.mails[0].text.split('base64\r\n\r\n')[1].split('--dlm')[0], 'base64').toString();
  assert.match(text, /welcome#TOKEN/); assert.match(text, /contraseña/); assert.ok(mail.mails[0].text.split('\r\n').every((l) => l.length < 200));
  assert.deepEqual(env.sql.prepare('SELECT email, secret FROM notifications ORDER BY email').all().map((r) => [r.email, r.secret]), [['failed', null], ['sent', null]]);
});

test('the morning job reminds once, asks for monthly papers and prepares monthly drafts', async () => {
  const env = makeEnv(), karla = await person(env, 'admin', 'karla@x.test'), ana = await person(env, 'client', 'ana@x.test'), t = today(), sql = env.sql;
  const items = JSON.stringify([{ description: 'Books', qty: 1000, unit: 30000, amount: 30000 }]);
  sql.prepare("INSERT INTO invoices (id, user_id, status, number, lang, issue_date, due_date, items, subtotal, total, sent_at, created_at) VALUES ('i1', ?, 'sent', 'N1', 'en', ?, ?, ?, 30000, 30000, 1, 1)").run(ana.id, t, addDays(t, -2), items);
  sql.prepare("INSERT INTO recurring_invoices (id, user_id, day, due_days, items, tax_rate, next_date, created_at) VALUES ('r1', ?, 1, 15, ?, 10000, ?, 1)").run(ana.id, items, t.slice(0, 8) + '01');
  sql.prepare("INSERT INTO appointments (id, user_id, topic, mode, option1, status, confirmed_at, created_at) VALUES ('a1', ?, 't', 'phone', ?, 'confirmed', ?, 1)").run(ana.id, addDays(t, 1) + 'T10:00', addDays(t, 1) + 'T10:00');
  for (const [id, m] of [['s1', 'portal'], ['s2', 'zoho']]) sql.prepare("INSERT INTO signatures (id, user_id, method, title, filename, sha256, due_date, created_at) VALUES (?, ?, ?, 'T', 'f', 'x', ?, 1)").run(id, ana.id, m, addDays(t, 2));
  sql.prepare("INSERT INTO documents (id, user_id, category, period, filename, mime, size, r2_key, uploaded_by, keep_until, status, created_at) VALUES ('d1', ?, 'tax', '', 'old.pdf', 'application/pdf', 5, 'k', ?, '2020-12-31', 'reviewed', 1)").run(ana.id, ana.id);
  sql.prepare("UPDATE users SET monthly_docs = '[\"bank_statement\",\"receipts\"]' WHERE id = ?").run(ana.id); sql.prepare('DELETE FROM notifications').run();
  const batch = env.DB.batch; env.DB.batch = async () => { throw new Error('down'); }; await assert.rejects(daily(env)); env.DB.batch = batch; // a failed morning is tried again
  assert.equal(await daily(env), true); assert.equal(await daily(env), false);
  sql.prepare("UPDATE settings SET value = '' WHERE key = 'last_daily'").run(); await daily(env); // even a second run repeats nothing
  const kinds = sql.prepare('SELECT kind FROM notifications ORDER BY kind').all().map((r) => r.kind), early = Number(t.slice(8)) <= 5;
  assert.deepEqual(kinds, ['appt_reminder', ...(early ? ['doc_request'] : []), 'draft_ready', 'invoice_overdue', 'sign_reminder']);
  assert.equal(sql.prepare('SELECT COUNT(*) n FROM doc_requests').get().n, early ? 2 : 0);
  const draft = sql.prepare("SELECT * FROM invoices WHERE status = 'draft'").get(); assert.deepEqual([draft.total, draft.due_date], [33000, addDays(t, 15)]);
  assert.ok(sql.prepare("SELECT next_date d FROM recurring_invoices").get().d > t); assert.equal(sql.prepare("SELECT COUNT(*) n FROM documents").get().n, 1, 'old records are flagged, not deleted'); assert.ok(karla && now());
});
