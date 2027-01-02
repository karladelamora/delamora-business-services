// Signing documents. The server keeps the record of who signed what and when; the
// browser draws the signed PDF from it, because PDFs are too heavy for the free plan.
import { fail, now, uuid, check, rateLimit, today } from './util.js';
import { deviceName } from './auth.js';
import { notify, notifyAdmins, audit } from './notify.js';

// What the client agrees to, word for word. It is saved with each signature, so an
// edit here never changes what someone already agreed to.
export const CONSENT = {
  en: 'I have read this document, I agree to sign it electronically, and I understand that my electronic signature counts the same as my signature on paper.',
  es: 'He leído este documento, acepto firmarlo electrónicamente y entiendo que mi firma electrónica vale lo mismo que mi firma en papel.',
};
const COLUMNS = 's.id, s.user_id, s.document_id, s.signed_document_id, s.method, s.status, s.title, s.message, s.filename, s.sha256, s.due_date, s.created_at, s.viewed_at, s.decided_at, s.reason';
const full = (row) => { const { last_reminder, ...s } = row; return { ...s, places: JSON.parse(s.places), signer: s.signer ? JSON.parse(s.signer) : null }; };
const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
const number = (v, min, max) => (typeof v === 'number' && v >= min && v <= max ? Math.round(v * 100) / 100 : fail(400, 'invalid'));

function cleanPlaces(list) {
  if (!Array.isArray(list) || list.length > 20) fail(400, 'invalid');
  return list.map((b) => ({ p: check.int(b?.p, 0, 1999), x: number(b.x, -20000, 20000), y: number(b.y, -20000, 20000), r: check.one(b.r, [0, 90, 180, 270]) }));
}
// Typed, or drawn as lines of x,y points on a 600 by 200 pad.
function cleanMark(m) {
  if (m?.type === 'typed') return { type: 'typed' };
  if (m?.type !== 'drawn' || !Array.isArray(m.lines) || !m.lines.length || m.lines.length > 80) fail(400, 'need_signature');
  let points = 0;
  const lines = m.lines.map((l) => {
    if (!Array.isArray(l) || l.length < 4 || l.length % 2) fail(400, 'need_signature');
    points += l.length / 2;
    return l.map((v, i) => check.int(v, 0, i % 2 ? 200 : 600));
  });
  if (points > 6000) fail(400, 'need_signature');
  return { type: 'drawn', lines };
}

export function signatureRoutes({ clientOnly, adminOnly, getClient, receiveFile, clientName }) {
  const mine = async (ctx) => {
    const u = clientOnly(ctx);
    const row = await ctx.env.DB.prepare("SELECT * FROM signatures WHERE id = ? AND user_id = ? AND status <> 'cancelled'").bind(ctx.params.id, u.id).first();
    return row || fail(404, 'not_found');
  };
  const any = async (ctx) => {
    adminOnly(ctx);
    return (await ctx.env.DB.prepare('SELECT s.*, u.name, u.business, u.email FROM signatures s JOIN users u ON u.id = s.user_id WHERE s.id = ?').bind(ctx.params.id).first()) || fail(404, 'not_found');
  };

  return {
    // ---- client ------------------------------------------------------------------------
    'GET /signatures': async (ctx) => ({
      items: (await ctx.env.DB.prepare(`SELECT ${COLUMNS} FROM signatures s WHERE s.user_id = ? AND s.status <> 'cancelled' ORDER BY s.status = 'waiting' DESC, s.created_at DESC LIMIT 200`).bind(clientOnly(ctx).id).all()).results,
    }),
    'GET /signatures/:id': async (ctx) => {
      const s = await mine(ctx);
      if (!s.viewed_at) {
        s.viewed_at = now();
        await ctx.env.DB.prepare('UPDATE signatures SET viewed_at = ? WHERE id = ? AND viewed_at IS NULL').bind(s.viewed_at, s.id).run();
        await audit(ctx, 'signature_opened', s.user_id, s.id);
      }
      return { ...full(s), consent: CONSENT };
    },
    'POST /signatures/:id/sign': async (ctx) => {
      const s = await mine(ctx), b = ctx.body, u = ctx.user;
      if (s.status !== 'waiting' || s.method !== 'portal') fail(409, 'sign_closed');
      if (b.sha256 !== s.sha256 || !s.document_id) fail(409, 'file_changed'); // the file they were shown must be the file on record
      const lang = check.one(b.lang, ['en', 'es']);
      if (b.consent !== CONSENT[lang]) fail(400, 'need_consent');
      const signer = {
        name: check.line(b.name, 100, { required: true, code: 'need_name' }), role: check.line(b.role, 100),
        email: u.email, lang, consent: CONSENT[lang], ip: ctx.ip, device: deviceName(ctx.request), mark: cleanMark(b.mark),
      };
      const done = await ctx.env.DB.prepare("UPDATE signatures SET status = 'signed', signer = ?, decided_at = ? WHERE id = ? AND user_id = ? AND status = 'waiting'").bind(JSON.stringify(signer), now(), s.id, u.id).run();
      if (!done.meta.changes) fail(409, 'sign_closed');
      await audit(ctx, 'signature_signed', u.id, s.id);
      await notifyAdmins(ctx, 'sign_done', { client: clientName(u) }, { link: '/signatures/' + s.id });
      await notify(ctx, u.id, 'sign_copy', {}, { link: '/signatures/' + s.id });
      return {};
    },
    'POST /signatures/:id/decline': async (ctx) => {
      const s = await mine(ctx), reason = check.text(ctx.body.reason, 500);
      const done = await ctx.env.DB.prepare("UPDATE signatures SET status = 'declined', reason = ?, decided_at = ? WHERE id = ? AND user_id = ? AND status = 'waiting' AND method = 'portal'").bind(reason, now(), s.id, s.user_id).run();
      if (!done.meta.changes) fail(409, 'sign_closed');
      await audit(ctx, 'signature_declined', s.user_id, s.id);
      await notifyAdmins(ctx, 'sign_declined', { client: clientName(ctx.user) }, { link: '/signatures/' + s.id });
      return {};
    },

    // ---- admin -------------------------------------------------------------------------
    'GET /admin/signatures': async (ctx) => {
      adminOnly(ctx);
      const db = ctx.env.DB;
      const [items, used] = await db.batch([
        db.prepare(`SELECT ${COLUMNS}, u.name, u.business FROM signatures s JOIN users u ON u.id = s.user_id ORDER BY s.status = 'waiting' DESC, s.created_at DESC LIMIT 400`),
        db.prepare("SELECT COUNT(*) AS n FROM signatures WHERE method = 'zoho' AND created_at >= ?").bind(Math.floor(Date.parse(today().slice(0, 7) + '-01T08:00:00Z') / 1000)),
      ]);
      return { items: items.results, zohoUsed: used.results[0].n };
    },
    'GET /admin/signatures/:id': async (ctx) => full(await any(ctx)),
    // The file first, without telling the client; then the request that points to it.
    'PUT /admin/clients/:id/signature-file': async (ctx) => {
      adminOnly(ctx);
      const sha256 = ctx.url.searchParams.get('sha256');
      if (!/^[0-9a-f]{64}$/.test(sha256 || '')) fail(400, 'invalid');
      return receiveFile(ctx, await getClient(ctx, ctx.params.id), true, { category: 'agreement', pdfOnly: true, sha256 });
    },
    'POST /admin/signatures': async (ctx) => {
      const a = adminOnly(ctx), b = ctx.body, db = ctx.env.DB;
      const method = check.one(b.method, ['portal', 'zoho']), title = check.line(b.title, 150, { required: true, code: 'need_title' });
      const message = check.text(b.message, 1000), places = cleanPlaces(b.places ?? []), due = b.due_date ? check.date(b.due_date) : null;
      const d = await db.prepare("SELECT d.* FROM documents d JOIN users u ON u.id = d.user_id WHERE d.id = ? AND d.category = 'agreement' AND d.from_admin = 1 AND d.status <> 'uploading' AND u.status <> 'disabled'").bind(String(b.document_id)).first();
      if (!d) fail(404, 'not_found');
      const sum = (await ctx.env.FILES.head(d.r2_key))?.checksums?.sha256;
      if (!sum) fail(404, 'not_found');
      const id = uuid();
      await db.prepare('INSERT INTO signatures (id, user_id, document_id, method, title, message, filename, sha256, places, due_date, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
        .bind(id, d.user_id, d.id, method, title, message, d.filename, hex(sum), JSON.stringify(places), due, now()).run();
      // Zoho Sign emails its own link, so that kind only shows inside the portal.
      await notify(ctx, d.user_id, method === 'portal' ? 'sign_request' : 'sign_zoho', {}, { link: '/signatures/' + id, email: method === 'portal' });
      await audit(ctx, 'signature_requested', a.id, id);
      return { id };
    },
    'POST /admin/signatures/:id/cancel': async (ctx) => {
      const a = adminOnly(ctx), s = await any(ctx);
      const done = await ctx.env.DB.prepare("UPDATE signatures SET status = 'cancelled', decided_at = ? WHERE id = ? AND status = 'waiting'").bind(now(), s.id).run();
      if (!done.meta.changes) fail(409, 'sign_closed');
      await audit(ctx, 'signature_cancelled', a.id, s.id);
      return {};
    },
    'POST /admin/signatures/:id/remind': async (ctx) => {
      adminOnly(ctx);
      const s = await any(ctx);
      if (s.status !== 'waiting' || s.method !== 'portal') fail(409, 'sign_closed');
      if (!(await rateLimit(ctx.env, 'remind:' + s.id, 1, 86400))) fail(429, 'reminded_today');
      await notify(ctx, s.user_id, 'sign_reminder', {}, { link: '/signatures/' + s.id });
      return {};
    },
    'PUT /admin/signatures/:id/signed': async (ctx) => {
      const a = adminOnly(ctx), s = await any(ctx), db = ctx.env.DB;
      if (s.status !== 'waiting' || s.method !== 'zoho') fail(409, 'sign_closed');
      const { id } = await receiveFile(ctx, { id: s.user_id }, true, { category: 'agreement', pdfOnly: true });
      await db.prepare("UPDATE signatures SET status = 'signed', signed_document_id = ?, decided_at = ? WHERE id = ? AND status = 'waiting'").bind(id, now(), s.id).run();
      await audit(ctx, 'signature_filed', a.id, s.id);
      await notify(ctx, s.user_id, 'sign_copy', {}, { link: '/signatures/' + s.id });
      return { id };
    },
  };
}
