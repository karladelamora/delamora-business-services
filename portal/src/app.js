// The portal's API. Every route states who may use it: client routes always filter
// by the signed-in person's id, and everything under /admin requires Karla's role.
import { HttpError, fail, now, uuid, check, today, pacific, addDays, rateLimit, settings } from './util.js';
import { authRoutes, loadSession, makeLink } from './auth.js';
import { notify, notifyAdmins, notifyUpload, notificationStatement, audit } from './notify.js';
import { cleanInvoice } from './invoices.js';
import { signatureRoutes } from './signatures.js';

export const CATEGORIES = ['bank_statement', 'credit_card', 'receipts', 'sales', 'payroll', 'bills', 'inventory', 'loan', 'tax', 'report', 'agreement', 'other'];
const MAX_FILE = 25 * 1024 * 1024;
const MAX_STORAGE = 9e9; // stays inside R2's free 10 GB; the test copy has its own small share (STORAGE_LIMIT)

const signedIn = (ctx) => (ctx.user?.stage === 'full' ? ctx.user : fail(401, 'signed_out'));
const clientOnly = (ctx) => { const u = signedIn(ctx); if (u.role !== 'client') fail(403, 'forbidden'); return u; };
const adminOnly = (ctx) => { const u = signedIn(ctx); if (u.role !== 'admin') fail(403, 'forbidden'); return u; };
const list = (statement) => statement.all().then((r) => r.results);

// ---- files -----------------------------------------------------------------------
const TYPES = {
  pdf: ['application/pdf', (b) => starts(b, [0x25, 0x50, 0x44, 0x46])],
  jpg: ['image/jpeg', (b) => starts(b, [0xff, 0xd8, 0xff])],
  jpeg: ['image/jpeg', (b) => starts(b, [0xff, 0xd8, 0xff])],
  png: ['image/png', (b) => starts(b, [0x89, 0x50, 0x4e, 0x47])],
  webp: ['image/webp', (b) => starts(b, [0x52, 0x49, 0x46, 0x46]) && ascii(b, 8, 12) === 'WEBP'],
  heic: ['image/heic', (b) => ascii(b, 4, 8) === 'ftyp'],
  heif: ['image/heif', (b) => ascii(b, 4, 8) === 'ftyp'],
  xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', zip],
  docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', zip],
  xls: ['application/vnd.ms-excel', ole],
  doc: ['application/msword', ole],
  csv: ['text/csv', plain], txt: ['text/plain', plain],
  ofx: ['application/x-ofx', plain], qfx: ['application/x-ofx', plain], qbo: ['application/x-ofx', plain],
};
function starts(b, sig) { return sig.every((v, i) => b[i] === v); }
function ascii(b, from, to) { return String.fromCharCode(...b.slice(from, to)); }
function zip(b) { return starts(b, [0x50, 0x4b, 3, 4]); }
function ole(b) { return starts(b, [0xd0, 0xcf, 0x11, 0xe0]); }
function plain(b) { return starts(b, [0xff, 0xfe]) || (!b.includes(0) && !starts(b, [0x4d, 0x5a])); }

async function receiveFile(ctx, owner, fromAdmin, { category: fixed, pdfOnly, sha256 } = {}) {
  const { env, request, url, user } = ctx;
  if (!env.FILES) fail(503, 'uploads_off');
  if (!(await rateLimit(env, 'upload:' + user.id, 120, 3600))) fail(429, 'too_many');
  const q = url.searchParams;
  const filename = check.line(q.get('name'), 180, { required: true }).replace(/[\\/:*?"<>|]/g, '_');
  const type = TYPES[filename.split('.').pop().toLowerCase()];
  if (!type || !filename.includes('.')) fail(400, 'file_type');
  if (pdfOnly && type !== TYPES.pdf) fail(400, 'pdf_only');
  const size = Number(request.headers.get('Content-Length'));
  if (!Number.isSafeInteger(size) || size < 1 || !request.body) fail(400, 'file_empty');
  if (size > MAX_FILE) fail(413, 'file_big');
  let category = fixed || q.get('category'), period = check.period(q.get('period')), requestId = null;
  if (q.get('request')) {
    const r = await env.DB.prepare("SELECT id, category, period FROM doc_requests WHERE id = ? AND user_id = ? AND status <> 'accepted'").bind(q.get('request'), owner.id).first();
    if (!r) fail(404, 'not_found');
    ({ id: requestId, category, period } = r);
  }
  check.one(category, CATEGORIES);

  const id = uuid();
  const key = `${owner.id}/${id}`;
  const years = Number((await settings(env)).retention_years) || 7;
  const keepUntil = `${Number(today().slice(0, 4)) + years}-12-31`;
  // Reserve the space and check the storage limit in one step.
  const reserved = await env.DB.prepare(
    `INSERT INTO documents (id, user_id, request_id, category, period, filename, mime, size, r2_key, uploaded_by, from_admin, keep_until, created_at)
     SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13 WHERE (SELECT COALESCE(SUM(size), 0) FROM documents) + ?8 <= ?14`)
    .bind(id, owner.id, requestId, category, period, filename, type[0], size, key, user.id, fromAdmin ? 1 : 0, keepUntil, now(), Number(env.STORAGE_LIMIT) || MAX_STORAGE).run();
  if (!reserved.meta.changes) {
    if (await rateLimit(env, 'storage-full', 1, 86400)) await notifyAdmins(ctx, 'storage_full', {}, { link: '/documents' });
    fail(507, 'storage_full');
  }
  try {
    const saved = await env.FILES.put(key, request.body, { httpMetadata: { contentType: type[0] }, ...(sha256 && { sha256 }) }); // R2 refuses the file if the sum is wrong
    const head = saved?.size === size ? await env.FILES.get(key, { range: { offset: 0, length: Math.min(512, size) } }) : null;
    if (!head || !type[1](new Uint8Array(await head.arrayBuffer()))) fail(400, 'file_type');
  } catch (e) {
    await env.FILES.delete(key);
    await env.DB.prepare('DELETE FROM documents WHERE id = ?').bind(id).run();
    throw e;
  }
  const work = [env.DB.prepare('UPDATE documents SET status = ? WHERE id = ?').bind(fromAdmin ? 'reviewed' : 'new', id)];
  if (requestId) work.push(env.DB.prepare("UPDATE doc_requests SET status = 'submitted' WHERE id = ?").bind(requestId));
  await env.DB.batch(work);
  await audit(ctx, 'document_uploaded', user.id, id);
  return { id };
}

async function removeFile(ctx, doc) {
  await ctx.env.FILES?.delete(doc.r2_key);
  const work = [ctx.env.DB.prepare('DELETE FROM documents WHERE id = ?').bind(doc.id)];
  if (doc.request_id) {
    work.push(ctx.env.DB.prepare(
      `UPDATE doc_requests SET status = 'open' WHERE id = ?1 AND status = 'submitted'
       AND NOT EXISTS (SELECT 1 FROM documents WHERE request_id = ?1)`).bind(doc.request_id));
  }
  await ctx.env.DB.batch(work);
  await audit(ctx, 'document_deleted', ctx.user.id, doc.id);
}

const DOC_COLUMNS = 'd.id, d.user_id, d.request_id, d.category, d.period, d.filename, d.mime, d.size, d.from_admin, d.status, d.keep_until, d.created_at';
const INVOICE_COLUMNS = `i.id, i.user_id, i.number, i.status, i.lang, i.issue_date, i.due_date, i.total, i.paid, i.viewed_at, i.sent_at, i.created_at,
  (i.status = 'sent' AND i.due_date < ?1) AS overdue`;

async function fullInvoice(env, row) {
  const payments = await list(env.DB.prepare('SELECT id, amount, paid_on, method FROM payments WHERE invoice_id = ? ORDER BY paid_on, created_at').bind(row.id));
  const inv = { ...row, items: JSON.parse(row.items), payments, overdue: row.status === 'sent' && row.due_date < today() };
  if (row.snapshot) Object.assign(inv, JSON.parse(row.snapshot));
  delete inv.snapshot; delete inv.last_reminder; delete inv.recurring_id;
  return inv;
}
async function snapshotFor(env, userId) {
  const [u, s] = await Promise.all([env.DB.prepare('SELECT name, business, email, address, phone FROM users WHERE id = ?').bind(userId).first(), settings(env)]);
  return {
    bill_to: u,
    from: { name: s.business_name, email: s.business_email, phone: s.business_phone, address: s.business_address, payment_info: s.payment_info },
  };
}
async function getClient(ctx, id) {
  const c = await ctx.env.DB.prepare("SELECT * FROM users WHERE id = ? AND role = 'client'").bind(id).first();
  return c || fail(404, 'not_found');
}
const clientName = (u) => u.business || u.name;
function futureTime(v) {
  check.datetime(v);
  if (v <= pacific() || v > pacific(new Date(Date.now() + 200 * 86400000))) fail(400, 'past_date');
  return v;
}
function profile(body) {
  return {
    name: check.line(body.name, 100, { required: true, code: 'need_name' }),
    business: check.line(body.business, 150), phone: check.line(body.phone, 40),
    address: check.text(body.address, 300), lang: check.one(body.lang, ['en', 'es']),
  };
}

const routes = {
  ...authRoutes,
  ...signatureRoutes({ clientOnly, adminOnly, getClient, receiveFile, clientName }),

  // ---- everyone who is signed in ---------------------------------------------------
  'PATCH /me': async (ctx) => {
    const u = signedIn(ctx), p = profile(ctx.body);
    await ctx.env.DB.prepare('UPDATE users SET name=?, business=?, phone=?, address=?, lang=? WHERE id=?')
      .bind(p.name, p.business, p.phone, p.address, p.lang, u.id).run();
    return {};
  },
  'GET /notifications': async (ctx) => {
    const u = signedIn(ctx);
    const rows = await list(ctx.env.DB.prepare(
      "SELECT id, kind, data, link, read_at, created_at FROM notifications WHERE user_id = ? AND kind NOT IN ('invite','reset') ORDER BY created_at DESC LIMIT 40").bind(u.id));
    return { items: rows.map((r) => ({ ...r, data: JSON.parse(r.data) })) };
  },
  'POST /notifications/read': async (ctx) => {
    await ctx.env.DB.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').bind(now(), signedIn(ctx).id).run();
    return {};
  },
  'GET /documents/:id/file': async (ctx) => {
    const u = signedIn(ctx);
    const d = await ctx.env.DB.prepare("SELECT * FROM documents WHERE id = ?1 AND status <> 'uploading' AND (user_id = ?2 OR ?3 = 'admin')").bind(ctx.params.id, u.id, u.role).first();
    if (!d) fail(404, 'not_found');
    const file = await ctx.env.FILES?.get(d.r2_key);
    if (!file) fail(404, 'not_found');
    await audit(ctx, 'document_downloaded', u.id, d.id);
    const safe = d.filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
    return new Response(file.body, {
      headers: {
        'Content-Type': d.mime, 'Content-Length': String(file.size),
        'Content-Disposition': `attachment; filename="${safe}"; filename*=UTF-8''${encodeURIComponent(d.filename).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16))}`,
        'Content-Security-Policy': "default-src 'none'; sandbox",
      },
    });
  },

  // ---- client -------------------------------------------------------------------------
  'GET /dashboard': async (ctx) => {
    const u = clientOnly(ctx), db = ctx.env.DB, t = today();
    const [requests, invoices, appts, docs, sign] = await db.batch([
      db.prepare("SELECT id, category, period, due_date, note, status FROM doc_requests WHERE user_id = ? AND status = 'open' ORDER BY due_date IS NULL, due_date LIMIT 50").bind(u.id),
      db.prepare(`SELECT ${INVOICE_COLUMNS} FROM invoices i WHERE i.user_id = ?2 AND i.status = 'sent' ORDER BY i.due_date`).bind(t, u.id),
      db.prepare("SELECT id, topic, mode, option1, confirmed_at, location, status FROM appointments WHERE user_id = ? AND ((status = 'confirmed' AND confirmed_at >= ?) OR (status = 'requested' AND option1 >= ?)) ORDER BY COALESCE(confirmed_at, option1) LIMIT 5").bind(u.id, t, t),
      db.prepare(`SELECT ${DOC_COLUMNS} FROM documents d WHERE d.user_id = ? AND d.status <> 'uploading' ORDER BY d.created_at DESC LIMIT 5`).bind(u.id),
      db.prepare("SELECT id, title, method, due_date, status FROM signatures WHERE user_id = ? AND status = 'waiting' ORDER BY due_date IS NULL, due_date LIMIT 20").bind(u.id),
    ]);
    return { requests: requests.results, invoices: invoices.results, appointments: appts.results, documents: docs.results, signatures: sign.results };
  },
  'GET /documents': async (ctx) => {
    const u = clientOnly(ctx), db = ctx.env.DB;
    const [requests, docs] = await db.batch([
      db.prepare("SELECT id, category, period, due_date, note, status FROM doc_requests WHERE user_id = ? AND status <> 'accepted' ORDER BY status, due_date IS NULL, due_date").bind(u.id),
      db.prepare(`SELECT ${DOC_COLUMNS} FROM documents d WHERE d.user_id = ? AND d.status <> 'uploading' ORDER BY d.created_at DESC LIMIT 500`).bind(u.id),
    ]);
    return { requests: requests.results, documents: docs.results };
  },
  'PUT /documents': async (ctx) => {
    const u = clientOnly(ctx);
    const r = await receiveFile(ctx, u, false);
    await notifyUpload(ctx, u);
    return r;
  },
  'DELETE /documents/:id': async (ctx) => {
    const u = clientOnly(ctx);
    const d = await ctx.env.DB.prepare("SELECT * FROM documents WHERE id = ? AND user_id = ? AND from_admin = 0 AND status = 'new'").bind(ctx.params.id, u.id).first();
    if (!d) fail(404, 'not_found');
    await removeFile(ctx, d);
    return {};
  },
  'GET /appointments': async (ctx) => ({
    items: await list(ctx.env.DB.prepare('SELECT id, topic, mode, option1, option2, notes, status, confirmed_at, location, reply, created_at FROM appointments WHERE user_id = ? ORDER BY COALESCE(confirmed_at, option1) DESC LIMIT 100').bind(clientOnly(ctx).id)),
  }),
  'POST /appointments': async (ctx) => {
    const u = clientOnly(ctx), b = ctx.body;
    if (!(await rateLimit(ctx.env, 'appointment:' + u.id, 10, 86400))) fail(429, 'too_many');
    const topic = check.line(b.topic, 150, { required: true, code: 'need_topic' });
    const mode = check.one(b.mode, ['video', 'phone', 'in_person']);
    const option1 = futureTime(b.option1), option2 = b.option2 ? futureTime(b.option2) : null;
    await ctx.env.DB.prepare('INSERT INTO appointments (id, user_id, topic, mode, option1, option2, notes, created_at) VALUES (?,?,?,?,?,?,?,?)')
      .bind(uuid(), u.id, topic, mode, option1, option2, check.text(b.notes, 1000), now()).run();
    await notifyAdmins(ctx, 'appt_requested', { client: clientName(u), at: option1 }, { link: '/appointments' });
    return {};
  },
  'POST /appointments/:id/cancel': async (ctx) => {
    const u = clientOnly(ctx);
    const a = await ctx.env.DB.prepare("UPDATE appointments SET status = 'cancelled' WHERE id = ? AND user_id = ? AND status IN ('requested','confirmed') RETURNING COALESCE(confirmed_at, option1) AS at").bind(ctx.params.id, u.id).first();
    if (!a) fail(404, 'not_found');
    await notifyAdmins(ctx, 'appt_client_cancelled', { client: clientName(u), at: a.at }, { link: '/appointments' });
    return {};
  },
  'GET /invoices': async (ctx) => ({
    items: await list(ctx.env.DB.prepare(`SELECT ${INVOICE_COLUMNS} FROM invoices i WHERE i.user_id = ?2 AND i.status <> 'draft' ORDER BY i.issue_date DESC, i.created_at DESC LIMIT 300`).bind(today(), clientOnly(ctx).id)),
  }),
  'GET /invoices/:id': async (ctx) => {
    const u = clientOnly(ctx);
    const row = await ctx.env.DB.prepare("SELECT * FROM invoices WHERE id = ? AND user_id = ? AND status <> 'draft'").bind(ctx.params.id, u.id).first();
    if (!row) fail(404, 'not_found');
    if (!row.viewed_at) await ctx.env.DB.prepare('UPDATE invoices SET viewed_at = ? WHERE id = ?').bind(now(), row.id).run();
    return fullInvoice(ctx.env, row);
  },

  // ---- admin: overview and clients ------------------------------------------------------
  'GET /admin/overview': async (ctx) => {
    adminOnly(ctx);
    const db = ctx.env.DB, t = today();
    const [money, appts, docs, late, drafts, mail, store, old, sign] = await db.batch([
      db.prepare("SELECT COALESCE(SUM(total - paid), 0) AS open, COALESCE(SUM(CASE WHEN due_date < ?1 THEN total - paid END), 0) AS overdue, COUNT(CASE WHEN due_date < ?1 THEN 1 END) AS overdue_count FROM invoices WHERE status = 'sent'").bind(t),
      db.prepare("SELECT a.id, a.topic, a.option1, a.confirmed_at, a.status, u.name, u.business FROM appointments a JOIN users u ON u.id = a.user_id WHERE a.status = 'requested' OR (a.status = 'confirmed' AND a.confirmed_at >= ?) ORDER BY a.status DESC, COALESCE(a.confirmed_at, a.option1) LIMIT 8").bind(t),
      db.prepare(`SELECT ${DOC_COLUMNS}, u.name, u.business FROM documents d JOIN users u ON u.id = d.user_id WHERE d.status = 'new' ORDER BY d.created_at DESC LIMIT 8`),
      db.prepare("SELECT COUNT(*) AS n, COUNT(CASE WHEN due_date < ? THEN 1 END) AS late FROM doc_requests WHERE status = 'open'").bind(t),
      db.prepare("SELECT COUNT(*) AS n FROM invoices WHERE status = 'draft'"),
      db.prepare("SELECT COUNT(CASE WHEN email = 'failed' THEN 1 END) AS failed, COUNT(CASE WHEN email = 'pending' AND send_after < ? THEN 1 END) AS waiting FROM notifications WHERE created_at > ?").bind(now() - 1800, now() - 7 * 86400),
      db.prepare('SELECT COALESCE(SUM(size), 0) AS bytes FROM documents'),
      db.prepare('SELECT COUNT(*) AS n FROM documents WHERE keep_until < ?').bind(t),
      db.prepare("SELECT COUNT(*) AS n FROM signatures WHERE status = 'waiting'"),
    ]);
    return {
      money: money.results[0], appointments: appts.results, documents: docs.results, requests: late.results[0],
      drafts: drafts.results[0].n, mail: mail.results[0], storage: store.results[0].bytes, pastRetention: old.results[0].n, signatures: sign.results[0].n,
    };
  },
  'GET /admin/clients': async (ctx) => {
    adminOnly(ctx);
    return {
      items: await list(ctx.env.DB.prepare(
        `SELECT u.id, u.name, u.business, u.email, u.phone, u.lang, u.status, u.last_login_at,
           (SELECT COUNT(*) FROM doc_requests r WHERE r.user_id = u.id AND r.status = 'open') AS waiting,
           (SELECT COUNT(*) FROM documents d WHERE d.user_id = u.id AND d.status = 'new') AS to_review,
           (SELECT COALESCE(SUM(total - paid), 0) FROM invoices i WHERE i.user_id = u.id AND i.status = 'sent') AS balance
         FROM users u WHERE u.role = 'client' ORDER BY u.status = 'disabled', COALESCE(NULLIF(u.business, ''), u.name) COLLATE NOCASE`)),
    };
  },
  'POST /admin/clients': async (ctx) => {
    const a = adminOnly(ctx), p = profile(ctx.body), email = check.email(ctx.body.email), id = uuid();
    const r = await ctx.env.DB.prepare("INSERT INTO users (id, role, email, name, business, phone, address, lang, created_at) VALUES (?, 'client', ?,?,?,?,?,?,?) ON CONFLICT(email) DO NOTHING")
      .bind(id, email, p.name, p.business, p.phone, p.address, p.lang, now()).run();
    if (!r.meta.changes) fail(409, 'email_used');
    const url = await makeLink(ctx.env, id, 'invite');
    await notify(ctx, id, 'invite', {}, { secret: url, hidden: true });
    await audit(ctx, 'client_added', a.id, id);
    return { id, url };
  },
  'GET /admin/clients/:id': async (ctx) => {
    adminOnly(ctx);
    const db = ctx.env.DB, c = await getClient(ctx, ctx.params.id);
    const [requests, docs, invoices, appts, recurring] = await db.batch([
      db.prepare('SELECT id, category, period, due_date, note, status, created_at FROM doc_requests WHERE user_id = ? ORDER BY status = \'accepted\', due_date IS NULL, due_date DESC LIMIT 100').bind(c.id),
      db.prepare(`SELECT ${DOC_COLUMNS} FROM documents d WHERE d.user_id = ? AND d.status <> 'uploading' ORDER BY d.created_at DESC LIMIT 500`).bind(c.id),
      db.prepare(`SELECT ${INVOICE_COLUMNS} FROM invoices i WHERE i.user_id = ?2 ORDER BY i.created_at DESC LIMIT 200`).bind(today(), c.id),
      db.prepare('SELECT * FROM appointments WHERE user_id = ? ORDER BY COALESCE(confirmed_at, option1) DESC LIMIT 50').bind(c.id),
      db.prepare('SELECT * FROM recurring_invoices WHERE user_id = ? ORDER BY created_at').bind(c.id),
    ]);
    const { id, email, name, business, phone, address, lang, status, last_login_at } = c;
    return {
      client: { id, email, name, business, phone, address, lang, status, last_login_at, monthly_docs: JSON.parse(c.monthly_docs) },
      requests: requests.results, documents: docs.results, invoices: invoices.results, appointments: appts.results,
      recurring: recurring.results.map((r) => ({ ...r, items: JSON.parse(r.items) })),
    };
  },
  'PATCH /admin/clients/:id': async (ctx) => {
    const a = adminOnly(ctx), c = await getClient(ctx, ctx.params.id), p = profile(ctx.body);
    const monthly = ctx.body.monthly_docs ?? [];
    if (!Array.isArray(monthly) || monthly.some((m) => !CATEGORIES.includes(m))) fail(400, 'invalid');
    await ctx.env.DB.prepare('UPDATE users SET name=?, business=?, phone=?, address=?, lang=?, monthly_docs=? WHERE id=?')
      .bind(p.name, p.business, p.phone, p.address, p.lang, JSON.stringify([...new Set(monthly)]), c.id).run();
    await audit(ctx, 'client_updated', a.id, c.id);
    return {};
  },
  // A fresh start for someone who lost their phone or never used the first link:
  // the old password, authenticator and saved devices all stop working.
  'POST /admin/clients/:id/invite': async (ctx) => {
    const a = adminOnly(ctx), c = await getClient(ctx, ctx.params.id), db = ctx.env.DB;
    if (c.status === 'disabled') fail(400, 'client_off');
    await db.batch([
      db.prepare("UPDATE users SET status='invited', password_hash=NULL, password_salt=NULL, totp_secret=NULL, totp_enabled=0, totp_last_step=0 WHERE id=?").bind(c.id),
      db.prepare('DELETE FROM sessions WHERE user_id=?').bind(c.id),
      db.prepare('DELETE FROM trusted_devices WHERE user_id=?').bind(c.id),
      db.prepare('DELETE FROM recovery_codes WHERE user_id=?').bind(c.id),
    ]);
    const url = await makeLink(ctx.env, c.id, 'invite');
    await notify(ctx, c.id, 'invite', {}, { secret: url, hidden: true });
    await audit(ctx, 'sign_in_reset', a.id, c.id);
    return { url };
  },
  'POST /admin/clients/:id/access': async (ctx) => {
    const a = adminOnly(ctx), c = await getClient(ctx, ctx.params.id), db = ctx.env.DB, on = ctx.body.on === true;
    await db.batch([
      db.prepare("UPDATE users SET status = CASE WHEN ? THEN CASE WHEN totp_enabled THEN 'active' ELSE 'invited' END ELSE 'disabled' END WHERE id = ?").bind(on ? 1 : 0, c.id),
      db.prepare('DELETE FROM sessions WHERE user_id=?').bind(c.id),
      db.prepare('DELETE FROM trusted_devices WHERE user_id=?').bind(c.id),
      db.prepare('DELETE FROM login_links WHERE user_id=?').bind(c.id),
    ]);
    await audit(ctx, on ? 'access_on' : 'access_off', a.id, c.id);
    return {};
  },

  // ---- admin: documents --------------------------------------------------------------------
  'GET /admin/documents': async (ctx) => {
    adminOnly(ctx);
    return {
      items: await list(ctx.env.DB.prepare(`SELECT ${DOC_COLUMNS}, u.name, u.business FROM documents d JOIN users u ON u.id = d.user_id WHERE d.status <> 'uploading' ORDER BY d.status, d.created_at DESC LIMIT 500`)),
      requests: await list(ctx.env.DB.prepare("SELECT r.id, r.user_id, r.category, r.period, r.due_date, r.note, r.status, u.name, u.business FROM doc_requests r JOIN users u ON u.id = r.user_id WHERE r.status <> 'accepted' ORDER BY r.due_date IS NULL, r.due_date LIMIT 300")),
    };
  },
  'PUT /admin/clients/:id/documents': async (ctx) => {
    adminOnly(ctx);
    const c = await getClient(ctx, ctx.params.id);
    const r = await receiveFile(ctx, c, true);
    await notify(ctx, c.id, 'doc_shared', {}, { link: '/documents' });
    return r;
  },
  'POST /admin/documents/:id/reviewed': async (ctx) => {
    adminOnly(ctx);
    await ctx.env.DB.prepare("UPDATE documents SET status = 'reviewed' WHERE id = ? AND status = 'new'").bind(ctx.params.id).run();
    return {};
  },
  'DELETE /admin/documents/:id': async (ctx) => {
    adminOnly(ctx);
    const d = await ctx.env.DB.prepare('SELECT * FROM documents WHERE id = ?').bind(ctx.params.id).first();
    if (!d) fail(404, 'not_found');
    if (await ctx.env.DB.prepare("SELECT 1 FROM signatures WHERE document_id = ? AND status = 'waiting'").bind(d.id).first()) fail(409, 'being_signed');
    await removeFile(ctx, d);
    return {};
  },
  'POST /admin/clients/:id/requests': async (ctx) => {
    const a = adminOnly(ctx), c = await getClient(ctx, ctx.params.id), b = ctx.body;
    if (!Array.isArray(b.categories) || !b.categories.length || b.categories.length > CATEGORIES.length) fail(400, 'need_category');
    const categories = [...new Set(b.categories)].map((x) => check.one(x, CATEGORIES, 'need_category'));
    const period = check.period(b.period), note = check.text(b.note, 500), due = b.due_date ? check.date(b.due_date) : null;
    await ctx.env.DB.batch(categories.map((x) => ctx.env.DB.prepare('INSERT INTO doc_requests (id, user_id, category, period, note, due_date, created_at) VALUES (?,?,?,?,?,?,?)').bind(uuid(), c.id, x, period, note, due, now())));
    await notify(ctx, c.id, 'doc_request', { count: categories.length, due }, { link: '/documents' });
    await audit(ctx, 'documents_requested', a.id, c.id);
    return {};
  },
  'POST /admin/requests/:id': async (ctx) => {
    adminOnly(ctx);
    const db = ctx.env.DB, r = await db.prepare('SELECT * FROM doc_requests WHERE id = ?').bind(ctx.params.id).first();
    if (!r) fail(404, 'not_found');
    if (check.one(ctx.body.action, ['accept', 'return']) === 'accept') {
      await db.batch([
        db.prepare("UPDATE doc_requests SET status = 'accepted' WHERE id = ?").bind(r.id),
        db.prepare("UPDATE documents SET status = 'reviewed' WHERE request_id = ? AND status = 'new'").bind(r.id),
      ]);
    } else {
      const note = check.text(ctx.body.note, 500, { required: true, code: 'need_note' });
      await db.batch([
        db.prepare("UPDATE doc_requests SET status = 'open', note = ?, last_reminder = NULL WHERE id = ?").bind(note, r.id),
        db.prepare("UPDATE documents SET status = 'reviewed' WHERE request_id = ? AND status = 'new'").bind(r.id),
      ]);
      await notify(ctx, r.user_id, 'doc_returned', {}, { link: '/documents' });
    }
    return {};
  },
  'DELETE /admin/requests/:id': async (ctx) => {
    adminOnly(ctx);
    await ctx.env.DB.prepare('DELETE FROM doc_requests WHERE id = ?').bind(ctx.params.id).run();
    return {};
  },

  // ---- admin: appointments --------------------------------------------------------------------
  'GET /admin/appointments': async (ctx) => {
    adminOnly(ctx);
    return { items: await list(ctx.env.DB.prepare("SELECT a.*, u.name, u.business, u.phone FROM appointments a JOIN users u ON u.id = a.user_id ORDER BY a.status = 'requested' DESC, COALESCE(a.confirmed_at, a.option1) DESC LIMIT 200")) };
  },
  'POST /admin/appointments/:id': async (ctx) => {
    adminOnly(ctx);
    const b = ctx.body, db = ctx.env.DB;
    const action = check.one(b.action, ['confirm', 'decline', 'cancel']);
    const reply = check.text(b.reply, 500);
    let row;
    if (action === 'confirm') {
      row = await db.prepare("UPDATE appointments SET status='confirmed', confirmed_at=?, location=?, reply=?, reminded=0 WHERE id=? AND status IN ('requested','confirmed') RETURNING user_id, confirmed_at AS at")
        .bind(futureTime(b.at), check.line(b.location, 300), reply, ctx.params.id).first();
    } else {
      row = await db.prepare(`UPDATE appointments SET status=?, reply=? WHERE id=? AND status=? RETURNING user_id, COALESCE(confirmed_at, option1) AS at`)
        .bind(action === 'decline' ? 'declined' : 'cancelled', reply, ctx.params.id, action === 'decline' ? 'requested' : 'confirmed').first();
    }
    if (!row) fail(404, 'not_found');
    await notify(ctx, row.user_id, { confirm: 'appt_confirmed', decline: 'appt_declined', cancel: 'appt_cancelled' }[action], { at: row.at }, { link: '/appointments' });
    return {};
  },

  // ---- admin: invoices ---------------------------------------------------------------------------
  'GET /admin/invoices': async (ctx) => {
    adminOnly(ctx);
    return { items: await list(ctx.env.DB.prepare(`SELECT ${INVOICE_COLUMNS}, u.name, u.business FROM invoices i JOIN users u ON u.id = i.user_id ORDER BY i.status = 'draft' DESC, i.issue_date DESC, i.created_at DESC LIMIT 500`).bind(today())) };
  },
  'GET /admin/invoices/:id': async (ctx) => {
    adminOnly(ctx);
    const row = await ctx.env.DB.prepare('SELECT * FROM invoices WHERE id = ?').bind(ctx.params.id).first();
    if (!row) fail(404, 'not_found');
    const inv = await fullInvoice(ctx.env, row);
    return row.snapshot ? inv : { ...inv, ...(await snapshotFor(ctx.env, row.user_id)) };
  },
  'POST /admin/invoices': async (ctx) => {
    adminOnly(ctx);
    const c = await getClient(ctx, ctx.body.user_id), i = cleanInvoice(ctx.body), id = uuid();
    const issue = check.date(ctx.body.issue_date), due = check.date(ctx.body.due_date);
    if (due < issue) fail(400, 'due_first');
    await ctx.env.DB.prepare('INSERT INTO invoices (id, user_id, lang, issue_date, due_date, items, discount, tax_rate, subtotal, tax, total, notes, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .bind(id, c.id, c.lang, issue, due, JSON.stringify(i.items), i.discount, i.tax_rate, i.subtotal, i.tax, i.total, i.notes, now()).run();
    return { id };
  },
  'PUT /admin/invoices/:id': async (ctx) => {
    adminOnly(ctx);
    const i = cleanInvoice(ctx.body), issue = check.date(ctx.body.issue_date), due = check.date(ctx.body.due_date);
    if (due < issue) fail(400, 'due_first');
    const r = await ctx.env.DB.prepare("UPDATE invoices SET issue_date=?, due_date=?, items=?, discount=?, tax_rate=?, subtotal=?, tax=?, total=?, notes=? WHERE id=? AND status='draft'")
      .bind(issue, due, JSON.stringify(i.items), i.discount, i.tax_rate, i.subtotal, i.tax, i.total, i.notes, ctx.params.id).run();
    if (!r.meta.changes) fail(409, 'not_draft');
    return { id: ctx.params.id };
  },
  'DELETE /admin/invoices/:id': async (ctx) => {
    adminOnly(ctx);
    const r = await ctx.env.DB.prepare("DELETE FROM invoices WHERE id = ? AND status = 'draft'").bind(ctx.params.id).run();
    if (!r.meta.changes) fail(409, 'not_draft');
    return {};
  },
  'POST /admin/invoices/:id/send': async (ctx) => {
    const a = adminOnly(ctx), db = ctx.env.DB;
    const inv = await db.prepare("SELECT i.*, u.lang AS client_lang FROM invoices i JOIN users u ON u.id = i.user_id WHERE i.id = ? AND i.status = 'draft'").bind(ctx.params.id).first();
    if (!inv) fail(409, 'not_draft');
    if (inv.total < 1) fail(400, 'zero_total');
    const snap = JSON.stringify(await snapshotFor(ctx.env, inv.user_id));
    let number;
    for (let tries = 0; ; tries++) { // skip numbers that are already in use
      const next = await db.prepare("UPDATE settings SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = 'invoice_next' RETURNING CAST(value AS INTEGER) - 1 AS n").first('n');
      number = (await settings(ctx.env)).invoice_prefix + String(next).padStart(4, '0');
      if (!(await db.prepare('SELECT 1 FROM invoices WHERE number = ?').bind(number).first())) break;
      if (tries > 15) fail(409, 'number_used');
    }
    const r = await db.prepare("UPDATE invoices SET status='sent', number=?, lang=?, snapshot=?, sent_at=? WHERE id=? AND status='draft'").bind(number, inv.client_lang, snap, now(), inv.id).run();
    if (!r.meta.changes) fail(409, 'not_draft');
    await notify(ctx, inv.user_id, 'invoice_sent', { number, due: inv.due_date }, { link: '/invoices/' + inv.id });
    await audit(ctx, 'invoice_sent', a.id, inv.id);
    return { number };
  },
  'POST /admin/invoices/:id/remind': async (ctx) => {
    adminOnly(ctx);
    const i = await ctx.env.DB.prepare("SELECT * FROM invoices WHERE id = ? AND status = 'sent'").bind(ctx.params.id).first();
    if (!i) fail(404, 'not_found');
    if (!(await rateLimit(ctx.env, 'remind:' + i.id, 1, 86400))) fail(429, 'reminded_today');
    await notify(ctx, i.user_id, i.due_date < today() ? 'invoice_overdue' : 'invoice_due', { number: i.number, due: i.due_date }, { link: '/invoices/' + i.id });
    return {};
  },
  'POST /admin/invoices/:id/void': async (ctx) => {
    const a = adminOnly(ctx);
    const r = await ctx.env.DB.prepare("UPDATE invoices SET status = 'void' WHERE id = ? AND status = 'sent' AND paid = 0").bind(ctx.params.id).run();
    if (!r.meta.changes) fail(409, 'has_payments');
    await audit(ctx, 'invoice_voided', a.id, ctx.params.id);
    return {};
  },
  'POST /admin/invoices/:id/copy': async (ctx) => {
    adminOnly(ctx);
    const id = uuid(), t = today();
    const src = await ctx.env.DB.prepare('SELECT issue_date, due_date FROM invoices WHERE id = ?').bind(ctx.params.id).first();
    if (!src) fail(404, 'not_found');
    const days = Math.round((Date.parse(src.due_date) - Date.parse(src.issue_date)) / 86400000);
    await ctx.env.DB.prepare('INSERT INTO invoices (id, user_id, lang, issue_date, due_date, items, discount, tax_rate, subtotal, tax, total, notes, created_at) SELECT ?, user_id, lang, ?, ?, items, discount, tax_rate, subtotal, tax, total, notes, ? FROM invoices WHERE id = ?')
      .bind(id, t, addDays(t, days), now(), ctx.params.id).run();
    return { id };
  },
  'POST /admin/invoices/:id/payments': async (ctx) => {
    const a = adminOnly(ctx), db = ctx.env.DB, id = ctx.params.id;
    const amount = check.int(ctx.body.amount, 1, 1000000000, 'bad_amount'), on = check.date(ctx.body.paid_on), method = check.line(ctx.body.method, 60);
    const [added] = await db.batch([
      db.prepare("INSERT INTO payments (id, invoice_id, amount, paid_on, method, created_at) SELECT ?1, id, ?2, ?3, ?4, ?5 FROM invoices WHERE id = ?6 AND status = 'sent' AND total - paid >= ?2").bind(uuid(), amount, on, method, now(), id),
      recount(db, id),
    ]);
    if (!added.meta.changes) fail(400, 'bad_amount');
    const inv = await db.prepare('SELECT user_id, number FROM invoices WHERE id = ?').bind(id).first();
    await notify(ctx, inv.user_id, 'payment_received', { number: inv.number }, { link: '/invoices/' + id });
    await audit(ctx, 'payment_recorded', a.id, id);
    return {};
  },
  'DELETE /admin/payments/:id': async (ctx) => {
    const a = adminOnly(ctx), db = ctx.env.DB;
    const p = await db.prepare('SELECT invoice_id FROM payments WHERE id = ?').bind(ctx.params.id).first();
    if (!p) fail(404, 'not_found');
    await db.batch([db.prepare('DELETE FROM payments WHERE id = ?').bind(ctx.params.id), recount(db, p.invoice_id)]);
    await audit(ctx, 'payment_removed', a.id, p.invoice_id);
    return {};
  },
  'POST /admin/clients/:id/recurring': async (ctx) => {
    adminOnly(ctx);
    const c = await getClient(ctx, ctx.params.id), i = cleanInvoice(ctx.body);
    const day = check.int(ctx.body.day, 1, 28), dueDays = check.int(ctx.body.due_days, 0, 90);
    const t = today(), dd = String(day).padStart(2, '0');
    let next = t.slice(0, 8) + dd;
    if (next <= t) { const d = new Date(next + 'T12:00:00Z'); d.setUTCMonth(d.getUTCMonth() + 1); next = d.toISOString().slice(0, 10); }
    await ctx.env.DB.prepare('INSERT INTO recurring_invoices (id, user_id, day, due_days, items, discount, tax_rate, notes, next_date, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .bind(uuid(), c.id, day, dueDays, JSON.stringify(i.items), i.discount, i.tax_rate, i.notes, next, now()).run();
    return { next };
  },
  'DELETE /admin/recurring/:id': async (ctx) => {
    adminOnly(ctx);
    await ctx.env.DB.prepare('DELETE FROM recurring_invoices WHERE id = ?').bind(ctx.params.id).run();
    return {};
  },

  // ---- admin: settings and activity -----------------------------------------------------------------
  'GET /admin/settings': async (ctx) => {
    adminOnly(ctx);
    const { last_daily, ...s } = await settings(ctx.env);
    const t = now() - 30 * 86400;
    const mail = await ctx.env.DB.prepare("SELECT COUNT(CASE WHEN email='sent' THEN 1 END) AS sent, COUNT(CASE WHEN email='pending' THEN 1 END) AS waiting, COUNT(CASE WHEN email='failed' THEN 1 END) AS failed FROM notifications WHERE created_at > ?").bind(t).first();
    const activity = await list(ctx.env.DB.prepare('SELECT l.at, l.action, l.ip, u.name, u.business FROM audit_log l LEFT JOIN users u ON u.id = l.actor ORDER BY l.id DESC LIMIT 60'));
    return { settings: s, mail, activity, lastDaily: last_daily };
  },
  'PUT /admin/settings': async (ctx) => {
    const a = adminOnly(ctx), b = ctx.body;
    const next = {
      business_name: check.line(b.business_name, 120, { required: true }), business_email: check.line(b.business_email, 200), business_phone: check.line(b.business_phone, 40),
      business_address: check.text(b.business_address, 300), payment_info: check.text(b.payment_info, 800),
      invoice_prefix: check.line(b.invoice_prefix, 12), invoice_next: String(check.int(b.invoice_next, 1, 9999999)), retention_years: String(check.int(b.retention_years, 1, 30)),
    };
    await ctx.env.DB.batch(Object.entries(next).map(([k, v]) => ctx.env.DB.prepare('UPDATE settings SET value = ? WHERE key = ?').bind(v, k)));
    await audit(ctx, 'settings_changed', a.id, null);
    return {};
  },
};

function recount(db, invoiceId) {
  return db.prepare(
    `UPDATE invoices SET paid = (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE invoice_id = ?1),
       status = CASE WHEN (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE invoice_id = ?1) >= total THEN 'paid' ELSE 'sent' END
     WHERE id = ?1 AND status IN ('sent','paid')`).bind(invoiceId);
}

// ---- routing ------------------------------------------------------------------------------------------
const table = Object.entries(routes).map(([k, handler]) => {
  const [method, path] = k.split(' ');
  return { method, parts: path.split('/'), handler };
});
function findRoute(method, path) {
  const parts = path.split('/');
  for (const r of table) {
    if (r.method !== method || r.parts.length !== parts.length) continue;
    const params = {};
    if (r.parts.every((p, i) => (p[0] === ':' ? ((params[p.slice(1)] = parts[i]), /^[A-Za-z0-9-]{1,64}$/.test(parts[i])) : p === parts[i]))) return { handler: r.handler, params };
  }
  return null;
}

const HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Strict-Transport-Security': 'max-age=31536000' };

export async function handle(request, env, waitUntil) {
  const url = new URL(request.url);
  const ctx = { request, env, url, cookies: [], ip: request.headers.get('CF-Connecting-IP') || 'local', body: {} };
  let response;
  try {
    const route = findRoute(request.method, url.pathname.slice('/api'.length));
    if (!route) fail(404, 'not_found');
    ctx.params = route.params;
    if (request.method !== 'GET') {
      // Only this site's own pages may change anything.
      if (request.headers.get('Origin') !== url.origin) fail(403, 'forbidden');
      if (request.method !== 'PUT' || request.headers.get('Content-Type')?.startsWith('application/json')) {
        const text = await request.text();
        if (text.length > 100000) fail(413, 'invalid');
        if (text) { try { ctx.body = JSON.parse(text); } catch { fail(400, 'invalid'); } }
        if (!ctx.body || typeof ctx.body !== 'object' || Array.isArray(ctx.body)) fail(400, 'invalid');
      }
    }
    ctx.user = await loadSession(ctx);
    const result = await route.handler(ctx);
    response = result instanceof Response ? result : Response.json(result);
  } catch (e) {
    if (e instanceof HttpError) response = Response.json({ error: e.code }, { status: e.status });
    else { console.error(e?.stack || e); response = Response.json({ error: 'server' }, { status: 500 }); }
  }
  for (const [k, v] of Object.entries(HEADERS)) if (!response.headers.has(k)) response.headers.set(k, v);
  for (const c of ctx.cookies) response.headers.append('Set-Cookie', c);
  if (ctx.sendMail && env.NOTIFIER) waitUntil(env.NOTIFIER.fetch('https://notifier/send').catch(() => {}));
  return response;
}
export { notificationStatement };
