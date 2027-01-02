// The portal's helper Worker. It has no public address: the portal calls it after
// something happens, and a timer wakes it every five minutes to send waiting emails and,
// once each morning, to prepare reminders, monthly document requests and monthly invoices.
import { now, uuid, decrypt, today, pacific, addDays, addMonths, daysBetween, rateLimit } from '../src/util.js';
import { notificationStatement, renderEmail } from '../src/notify.js';
import { openMailer } from './smtp.js';

const PER_RUN = 8;      // keeps each run inside the free plan's CPU time
const PER_HOUR = 45;    // Zoho's lowest published limit is 50 outside emails an hour
const MAX_TRIES = 5;

export async function sendWaiting(env) {
  if (!env.SMTP_HOST || !env.SMTP_USER || !env.SMTP_PASS) return;
  const t = now();
  // Claim rows first, so the timer and a portal call never send the same email twice.
  const { results } = await env.DB.prepare(
    `UPDATE notifications SET attempts = attempts + 1, send_after = ?1 + 600 * (attempts + 1)
     WHERE id IN (SELECT id FROM notifications WHERE email = 'pending' AND send_after <= ?1 ORDER BY send_after LIMIT ?2)
     RETURNING id, user_id, kind, data, link, secret, attempts`).bind(t, PER_RUN).all();
  if (!results.length) return;
  const mark = (id, state) => env.DB.prepare("UPDATE notifications SET email = ?, secret = NULL WHERE id = ?").bind(state, id).run();
  let mailer;
  try {
    mailer = await openMailer(env);
    for (const n of results) {
      const user = await env.DB.prepare('SELECT email, name, lang, status FROM users WHERE id = ?').bind(n.user_id).first();
      if (!user || user.status === 'disabled') { await mark(n.id, 'none'); continue; }
      // Out of quota for this hour: give the try back and wait.
      if (!(await rateLimit(env, 'mail', PER_HOUR, 3600))) {
        await env.DB.prepare('UPDATE notifications SET attempts = attempts - 1, send_after = ? WHERE id = ?').bind(t + 1800, n.id).run();
        continue;
      }
      try {
        const url = n.secret ? await decrypt(env, n.secret, 'mail:' + n.id) : env.PORTAL_URL + n.link;
        await mailer.send({ to: user.email, ...renderEmail({ kind: n.kind, data: JSON.parse(n.data), lang: user.lang, name: user.name, url, portal: env.PORTAL_URL }) });
        await mark(n.id, 'sent');
      } catch (e) {
        console.error('email failed', n.kind, e.message);
        if (n.attempts >= MAX_TRIES || (e.smtp >= 550 && e.smtp < 560)) await mark(n.id, 'failed');
        if (!e.smtp) throw e; // the connection is gone; the rest wait for the next run
      }
    }
  } catch (e) {
    console.error('mail connection failed', e.message);
  } finally { await mailer?.close(); }
}

// Picks the latest reminder step a date has reached, so a missed day is caught up
// and nobody is reminded twice for the same step.
export function reminderStep(due, day, before, after) {
  const late = daysBetween(due, day);
  const step = after.filter((n) => late >= n).pop();
  if (step !== undefined) return 'late' + step;
  return late < 0 && -late <= before ? 'soon' : late === 0 ? 'soon' : null;
}

export async function daily(env) {
  const day = today(), db = env.DB;
  const claimed = await db.prepare("UPDATE settings SET value = ?1 WHERE key = 'last_daily' AND value <> ?1 RETURNING key").bind(day).first();
  if (!claimed) return false;
  try { await morning(env, day); } catch (e) {
    // Nothing was saved, so let the next run try again.
    await db.prepare("UPDATE settings SET value = '' WHERE key = 'last_daily'").run();
    throw e;
  }
  return true;
}

async function morning(env, day) {
  const db = env.DB, work = [];

  // Invoices: three days before, then 1, 7, 14 and 30 days late.
  const invoices = (await db.prepare("SELECT id, user_id, number, due_date, last_reminder, sent_at FROM invoices WHERE status = 'sent' AND due_date <= ?").bind(addDays(day, 3)).all()).results;
  for (const i of invoices) {
    const step = reminderStep(i.due_date, day, 3, [1, 7, 14, 30]);
    if (!step || step === i.last_reminder || i.sent_at > now() - 86400) continue;
    work.push(db.prepare('UPDATE invoices SET last_reminder = ? WHERE id = ?').bind(step, i.id));
    work.push(notificationStatement(env, i.user_id, step === 'soon' ? 'invoice_due' : 'invoice_overdue', { number: i.number, due: i.due_date }, { link: '/invoices/' + i.id }));
  }

  // Document requests: one combined reminder per client.
  const requests = (await db.prepare("SELECT id, user_id, due_date, last_reminder FROM doc_requests WHERE status = 'open' AND due_date <= ? AND created_at < ?").bind(addDays(day, 3), now() - 86400).all()).results;
  const perClient = new Map();
  for (const r of requests) {
    const step = reminderStep(r.due_date, day, 3, [1, 7, 14]);
    const c = perClient.get(r.user_id) || { count: 0, fresh: false };
    c.count++;
    if (step && step !== r.last_reminder) {
      c.fresh = true;
      work.push(db.prepare('UPDATE doc_requests SET last_reminder = ? WHERE id = ?').bind(step, r.id));
    }
    perClient.set(r.user_id, c);
  }
  for (const [userId, c] of perClient) if (c.fresh) work.push(notificationStatement(env, userId, 'doc_reminder', { count: c.count }, { link: '/documents' }));

  // Signatures with a date: three days before, then 1, 7 and 14 days late.
  const unsigned = (await db.prepare("SELECT id, user_id, due_date, last_reminder FROM signatures WHERE status = 'waiting' AND method = 'portal' AND due_date <= ? AND created_at < ?").bind(addDays(day, 3), now() - 86400).all()).results;
  for (const s of unsigned) {
    const step = reminderStep(s.due_date, day, 3, [1, 7, 14]);
    if (!step || step === s.last_reminder) continue;
    work.push(db.prepare('UPDATE signatures SET last_reminder = ? WHERE id = ?').bind(step, s.id));
    work.push(notificationStatement(env, s.user_id, 'sign_reminder', {}, { link: '/signatures/' + s.id }));
  }

  // Appointments: the day before (or the same day, if confirmed late).
  const soon = (await db.prepare("SELECT id, user_id, confirmed_at FROM appointments WHERE status = 'confirmed' AND reminded = 0 AND confirmed_at > ? AND confirmed_at < ?").bind(pacific(), addDays(day, 2)).all()).results;
  for (const a of soon) {
    work.push(db.prepare('UPDATE appointments SET reminded = 1 WHERE id = ?').bind(a.id));
    work.push(notificationStatement(env, a.user_id, 'appt_reminder', { at: a.confirmed_at }, { link: '/appointments' }));
  }

  // Monthly invoices become drafts for Karla to check and send.
  const due = (await db.prepare("SELECT r.*, u.name, u.business, u.lang FROM recurring_invoices r JOIN users u ON u.id = r.user_id WHERE r.active = 1 AND r.next_date <= ? AND u.status <> 'disabled'").bind(day).all()).results;
  const admins = (await db.prepare("SELECT id FROM users WHERE role = 'admin' AND status = 'active'").all()).results;
  for (const r of due) {
    const id = uuid();
    const subtotal = JSON.parse(r.items).reduce((n, i) => n + i.amount, 0);
    const tax = Math.round(((subtotal - r.discount) * r.tax_rate) / 100000);
    work.push(db.prepare('INSERT INTO invoices (id, user_id, lang, issue_date, due_date, items, discount, tax_rate, subtotal, tax, total, notes, recurring_id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .bind(id, r.user_id, r.lang, day, addDays(day, r.due_days), r.items, r.discount, r.tax_rate, subtotal, tax, subtotal - r.discount + tax, r.notes, r.id, now()));
    let next = r.next_date;
    while (next <= day) next = addMonths(next, 1);
    work.push(db.prepare('UPDATE recurring_invoices SET next_date = ? WHERE id = ?').bind(next, r.id));
    for (const a of admins) work.push(notificationStatement(env, a.id, 'draft_ready', { client: r.business || r.name }, { link: '/invoices/' + id }));
  }

  // Monthly bookkeeping documents: last month's papers, requested once a month.
  const thisMonth = day.slice(0, 7), lastMonth = addMonths(thisMonth + '-01', -1).slice(0, 7);
  const clients = (await db.prepare("SELECT id, monthly_docs FROM users WHERE role = 'client' AND status = 'active' AND monthly_docs <> '[]'").all()).results;
  // Two lookups for everyone, because the free plan allows 50 database calls per run.
  const asked = new Set((await db.prepare('SELECT key FROM settings WHERE key LIKE ?').bind(`monthly:${thisMonth}:%`).all()).results.map((r) => r.key));
  const have = new Set((await db.prepare('SELECT user_id, category FROM doc_requests WHERE period = ?').bind(lastMonth).all()).results.map((r) => r.user_id + r.category));
  for (const c of clients) {
    const key = `monthly:${thisMonth}:${c.id}`;
    if (asked.has(key)) continue;
    work.push(db.prepare("INSERT INTO settings (key, value) VALUES (?, '1') ON CONFLICT(key) DO NOTHING").bind(key));
    if (Number(day.slice(8)) > 5) continue; // switched on mid-month: start with the next one
    const dueDate = thisMonth + '-10';
    const wanted = JSON.parse(c.monthly_docs).filter((x) => !have.has(c.id + x));
    for (const x of wanted) work.push(db.prepare('INSERT INTO doc_requests (id, user_id, category, period, due_date, created_at) VALUES (?,?,?,?,?,?)').bind(uuid(), c.id, x, lastMonth, dueDate, now()));
    if (wanted.length) work.push(notificationStatement(env, c.id, 'doc_request', { count: wanted.length, due: dueDate }, { link: '/documents' }));
  }

  // Housekeeping. Documents past their retention date are only flagged, never deleted here.
  const t = now();
  work.push(
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(t),
    db.prepare('DELETE FROM trusted_devices WHERE expires_at < ?').bind(t),
    db.prepare('DELETE FROM login_links WHERE expires_at < ? OR used_at IS NOT NULL').bind(t),
    db.prepare('DELETE FROM rate_limits WHERE reset_at < ?').bind(t),
    db.prepare("DELETE FROM settings WHERE key LIKE 'monthly:%' AND key NOT LIKE ?").bind(`monthly:${thisMonth}:%`),
    db.prepare("UPDATE notifications SET email = 'failed', secret = NULL WHERE email = 'pending' AND created_at < ?").bind(t - 3 * 86400),
    db.prepare('DELETE FROM notifications WHERE created_at < ?').bind(t - 180 * 86400),
    db.prepare('DELETE FROM audit_log WHERE at < ?').bind(t - 730 * 86400),
  );
  if (env.FILES) {
    const stuck = (await db.prepare("SELECT id, r2_key FROM documents WHERE status = 'uploading' AND created_at < ?").bind(t - 7200).all()).results;
    for (const d of stuck) { await env.FILES.delete(d.r2_key); work.push(db.prepare('DELETE FROM documents WHERE id = ?').bind(d.id)); }
  }
  await db.batch(work);
}

export default {
  async fetch(_request, env) { await sendWaiting(env); return new Response(null, { status: 204 }); },
  async scheduled(_event, env) {
    if (Number(pacific().slice(11, 13)) >= 8) await daily(env).catch((e) => console.error('daily failed', e.stack));
    await sendWaiting(env);
  },
};
