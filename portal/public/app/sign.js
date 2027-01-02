// Document signing, for clients and for Karla.
import { h, btn, form, field, input, area, select, tick, toast, confirm, dialog, table, tabs, copyBox } from './ui.js';
import { L, getLang, date, stamp, stampTime, today } from './lang.js';
import { get, post, upload } from './api.js';
import { head, empty } from './client.js';
import { pdfPages, placeBox, placeAt, readFile, sha256, checkPdf, downloadSigned, linePath, PAD } from './signpdf.js';

const ZOHO_FREE = 5; // requests a month on Zoho Sign's free plan
const who = (x) => x.business || x.name;
const stop = (en, es) => { throw Object.assign(new Error(L(en, es)), { code: 'form' }); };
const back = () => h('a.back', { href: '/signatures' }, L('← All signatures', '← Todas las firmas'));
export function signTag(s) {
  if (s.status === 'signed') return h('span.tag.g', null, L('Signed', 'Firmado'));
  if (s.status === 'declined') return h('span.tag.r', null, L('Not signed', 'No firmado'));
  if (s.status === 'cancelled') return h('span.tag', null, L('Cancelled', 'Cancelado'));
  if (!s.due_date) return h('span.tag.y', null, L('Waiting for signature', 'Falta la firma'));
  return s.due_date < today() ? h('span.tag.r', null, L('Was due ', 'Venció el ') + date(s.due_date)) : h('span.tag.y', null, L('Sign by ', 'Firmar antes del ') + date(s.due_date));
}
const signedCopy = (s, style = 'main') => (s.method === 'zoho'
  ? s.signed_document_id && h('a.btn.' + style, { href: `/api/documents/${s.signed_document_id}/file`, download: true }, L('Download signed copy', 'Descargar copia firmada'))
  : s.document_id && btn(L('Download signed copy', 'Descargar copia firmada'), style, () => downloadSigned(s)));
const original = (s) => s.document_id && h('a.btn.soft', { href: `/api/documents/${s.document_id}/file`, download: true }, L('Download the document', 'Descargar el documento'));
const zohoNote = () => h('p.note', null, L('Karla sends this one through Zoho Sign. Look for an email from Zoho Sign and sign it there. When it’s done, your signed copy will appear here.', 'Karla envía este documento por Zoho Sign. Busque un correo de Zoho Sign y fírmelo ahí. Cuando esté listo, su copia firmada aparecerá aquí.'));

// ---- client --------------------------------------------------------------------------
export const signList = (items) => h('ul.list', null, items.map((s) => h('li', null, h('div.grow', null, h('a', { href: '/signatures/' + s.id }, h('strong', null, s.title)), s.created_at && h('p.small.muted', null, s.status === 'signed' ? L('Signed ', 'Firmado el ') + stamp(s.decided_at) : L('Sent ', 'Enviado el ') + stamp(s.created_at))), signTag(s),
  s.status === 'waiting' ? h('a.btn.main.sm', { href: '/signatures/' + s.id }, s.method === 'zoho' ? L('See details', 'Ver detalles') : L('Read and sign', 'Leer y firmar')) : h('a.btn.soft.sm', { href: '/signatures/' + s.id }, L('Open', 'Abrir')))));
export async function signatures() {
  const { items } = await get('/signatures');
  return [head(L('Signatures', 'Firmas'), L('Documents Karla asked you to sign, and your signed copies.', 'Los documentos que Karla le pidió firmar y sus copias firmadas.')), h('section.card.band.c-sign', null, items.length ? signList(items) : empty(L('Nothing to sign.', 'Nada por firmar.')))];
}

// Draw with a finger, pen or mouse, or type it.
function signaturePad(name) {
  let type = 'drawn', lines = [];
  const canvas = h('canvas.pad', { width: PAD.w * 2, height: PAD.h * 2, role: 'img', 'aria-label': L('Draw your signature here', 'Dibuje su firma aquí') }), g = canvas.getContext('2d');
  const paint = () => { g.setTransform(2, 0, 0, 2, 0, 0); g.clearRect(0, 0, PAD.w, PAD.h); g.strokeStyle = '#0B2545'; g.lineWidth = 3.5; g.lineCap = g.lineJoin = 'round'; for (const l of lines) if (l.length >= 4) g.stroke(new Path2D(linePath(l))); };
  let current = null;
  const point = (e) => { const r = canvas.getBoundingClientRect(); return [Math.round(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * PAD.w), Math.round(Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)) * PAD.h)]; };
  canvas.addEventListener('pointerdown', (e) => { e.preventDefault(); canvas.setPointerCapture(e.pointerId); const [x, y] = point(e); current = [x, y, x, y]; lines.push(current); paint(); });
  canvas.addEventListener('pointermove', (e) => { if (!current) return; for (const c of e.getCoalescedEvents?.() || [e]) { const [x, y] = point(c); if (Math.hypot(x - current.at(-2), y - current.at(-1)) > 3) current.push(x, y); } paint(); });
  for (const n of ['pointerup', 'pointercancel']) canvas.addEventListener(n, () => { current = null; });
  const typed = h('div.typed'), show = () => { typed.textContent = name.value.trim() || L('Your name', 'Su nombre'); };
  name.addEventListener('input', show); show();
  const clear = btn(L('Clear', 'Borrar'), 'soft.sm', () => { lines = []; paint(); });
  const draw = h('div', null, canvas, h('div.row.between', null, h('span.small.muted', null, L('Use your finger, a pen or the mouse.', 'Use el dedo, un lápiz o el ratón.')), clear));
  const body = h('div', null, draw);
  const pick = h('div.tabs', { role: 'group', 'aria-label': L('How to sign', 'Cómo firmar') }, [['drawn', L('Draw it', 'Dibujarla')], ['typed', L('Type it', 'Escribirla')]].map(([k, text]) => h('button', { type: 'button', 'aria-pressed': String(k === type), onclick: (e) => { type = k; for (const b of pick.children) b.setAttribute('aria-pressed', String(b === e.currentTarget)); body.replaceChildren(k === 'drawn' ? draw : typed); } }, text)));
  return {
    el: h('div.field', null, h('span.label', null, L('Your signature', 'Su firma')), pick, body),
    value: () => { if (type === 'typed') return { type }; if (lines.reduce((n, l) => n + l.length, 0) < 16) stop('Please draw your signature in the box, or choose “Type it”.', 'Dibuje su firma en el recuadro o elija “Escribirla”.'); return { type, lines }; },
  };
}
// A very long scribble is thinned so it still fits the record.
const thin = (m) => { let lines = m.lines; while (lines && lines.reduce((n, l) => n + l.length, 0) > 11000) lines = lines.map((l) => l.filter((_, i) => i < 2 || i >= l.length - 2 || (i >> 1) % 2)); return lines ? { ...m, lines: lines.slice(0, 80) } : m; };

export async function signature(app, id) {
  const s = await get('/signatures/' + id), top = (action) => [back(), h('div.page-head', null, h('div.row', null, h('h1', null, s.title), signTag(s)), s.message && h('p.pre', null, s.message)), action && h('div.row', null, action)];
  if (s.status === 'signed') return [top([signedCopy(s), original(s)]), h('p.note.ok.gap', null, s.signer ? L(`${s.signer.name} signed this on ${stampTime(s.decided_at)}. The copy includes a record of who signed and when.`, `${s.signer.name} firmó el ${stampTime(s.decided_at).replace(/\.$/, '')}. La copia incluye una constancia de quién firmó y cuándo.`) : L(`Signed through Zoho Sign and added here on ${stamp(s.decided_at)}.`, `Firmado por Zoho Sign y agregado aquí el ${stamp(s.decided_at)}.`))];
  if (s.status === 'declined') return [top([original(s)]), h('p.note.gap', null, L('You chose not to sign this. Karla has been told and will get in touch.', 'Usted decidió no firmar. Karla ya recibió el aviso y se comunicará con usted.'))];
  if (s.method === 'zoho') return [top([original(s)]), h('div.gap', null, zohoNote())];

  const bytes = await readFile(s.document_id), fingerprint = await sha256(bytes);
  const pages = await pdfPages(bytes, (sheet, view, n) => s.places.filter((p) => p.p === n).forEach((p) => placeBox(sheet, view, p, L('You sign here', 'Usted firma aquí'))));
  const name = input({ value: app.user.name, required: true, maxlength: 100, autocomplete: 'name', 'data-error': L('Please enter your full name.', 'Escriba su nombre completo.') }), role = input({ maxlength: 100, placeholder: app.user.business ? L('Example: Owner', 'Ejemplo: Dueño') : '' });
  const pad = signaturePad(name), agree = tick(s.consent[getLang()], { required: true, 'data-error': L('Please tick the box to agree before signing.', 'Marque la casilla para aceptar antes de firmar.') });
  const refuse = () => dialog(L('Not ready to sign?', '¿No desea firmar?'), (close) => {
    const why = area({ maxlength: 500 });
    return form([h('p', null, L('Karla will be told that you won’t sign this one. You can also call (619) 800-5102 with questions, or ask for a paper copy.', 'Se avisará a Karla que usted no firmará este documento. También puede llamar al (619) 800-5102 si tiene preguntas o pedir una copia en papel.')), field(L('Reason (optional)', 'Motivo (opcional)'), why)], L('I won’t sign this', 'No firmaré'), async () => { await post(`/signatures/${id}/decline`, { reason: why.value }); close(); await app.render(); }, { style: 'danger', extra: btn(L('Go back', 'Regresar'), 'soft', close) });
  });
  const card = h('section.card.band.c-sign.gap.sign-card', { tabindex: '-1' }, h('h2', null, L('Sign', 'Firmar')), form([
    h('div.two', null, field(L('Your full name', 'Su nombre completo'), name), field(L('Your title, if you sign for a business (optional)', 'Su puesto, si firma por un negocio (opcional)'), role)), pad.el, agree,
    h('p.small.muted', null, L('We’ll record your name, the time, your device and your internet address with the signature.', 'Junto con la firma registraremos su nombre, la hora, su dispositivo y su dirección de internet.'))], L('Sign the document', 'Firmar el documento'), async () => {
    await post(`/signatures/${id}/sign`, { name: name.value, role: role.value, lang: getLang(), consent: s.consent[getLang()], sha256: fingerprint, mark: thin(pad.value()) });
    await app.render(); toast(L('Signed. Thank you.', 'Firmado. Gracias.'));
  }, { style: 'hot', extra: btn(L('I don’t want to sign', 'No deseo firmar'), 'soft', refuse) }));
  return [top([btn(L('Go to the signature', 'Ir a la firma'), 'main', () => { card.scrollIntoView({ behavior: 'smooth' }); card.focus({ preventScroll: true }); }), original(s)]), h('div.gap', null, pages), card];
}

// ---- Karla ------------------------------------------------------------------------------
let tab = 'waiting';
export async function adminSignatures(app) {
  const { items } = await get('/admin/signatures'), sets = { waiting: items.filter((s) => s.status === 'waiting'), signed: items.filter((s) => s.status === 'signed'), other: items.filter((s) => ['declined', 'cancelled'].includes(s.status)) };
  return [head(L('Signatures', 'Firmas'), null, h('a.btn.main', { href: '/signatures/new' }, L('Ask for a signature', 'Pedir una firma'))),
    tabs({ waiting: L(`Waiting (${sets.waiting.length})`, `En espera (${sets.waiting.length})`), signed: L('Signed', 'Firmados'), other: L('Not signed', 'No firmados') }, tab, (k) => { tab = k; app.render(); }),
    h('section.card.band.c-sign', null, sets[tab].length ? table([
      [L('Document', 'Documento'), (s) => [h('a', { href: '/signatures/' + s.id }, h('strong', null, s.title)), h('p.small.muted', null, who(s))]], [L('How', 'Forma'), (s) => (s.method === 'zoho' ? 'Zoho Sign' : L('In the portal', 'En el portal')), 'nowrap'],
      [L('Sent', 'Enviado'), (s) => stamp(s.created_at), 'nowrap'], [L('Opened', 'Abierto'), (s) => stamp(s.viewed_at), 'nowrap'], [L('Status', 'Estado'), signTag, 'right'],
    ], sets[tab], (s) => app.go('/signatures/' + s.id)) : empty(tab === 'waiting' ? L('No one owes you a signature.', 'No hay firmas pendientes.') : L('Nothing here yet.', 'Aún no hay nada.')))];
}

export async function newSignature(app) {
  const [{ items }, { zohoUsed }] = await Promise.all([get('/admin/clients'), get('/admin/signatures')]), all = items.filter((c) => c.status !== 'disabled');
  if (!all.length) return [head(L('Ask for a signature', 'Pedir una firma')), empty(h('a', { href: '/clients' }, L('Add a client first.', 'Primero agregue un cliente.')))];
  const pick = select({ '': L('Choose a client', 'Elija un cliente'), ...Object.fromEntries(all.map((c) => [c.id, who(c)])) }, new URLSearchParams(location.search).get('client') || '', { required: true, 'data-error': L('Please choose a client.', 'Elija un cliente.') });
  const title = input({ required: true, maxlength: 150, placeholder: L('Example: 2027 bookkeeping agreement', 'Ejemplo: Contrato de contabilidad 2027'), 'data-error': L('Please name the document.', 'Escriba el nombre del documento.') }), due = input({ type: 'date', min: today() }), message = area({ maxlength: 1000 });
  const left = Math.max(0, ZOHO_FREE - zohoUsed);
  const choice = (value, name, text, note) => h('label.choice', null, h('input', { type: 'radio', name: 'method', value, checked: value === 'portal', onchange: () => swap(value) }), h('span', null, h('strong', null, name), h('span', null, text), h('span.small.muted', null, note)));
  let method = 'portal', file = null, bytes = null, places = [];
  const shown = h('div'), chosen = h('p.small', { 'aria-live': 'polite' });
  const pickFile = h('input.sr', { type: 'file', accept: '.pdf,application/pdf', 'aria-label': L('Choose the PDF', 'Elija el PDF'), onchange: () => { const f = pickFile.files[0]; pickFile.value = ''; if (f) open(f); } });
  const drop = h('label.drop', null, pickFile, h('strong', null, L('Choose the PDF to sign', 'Elija el PDF por firmar')), h('span.small.muted', null, L('Up to 25 MB. In Word, use Save as PDF first.', 'Hasta 25 MB. En Word, primero use Guardar como PDF.')));
  async function open(f) {
    shown.replaceChildren(); places = []; file = bytes = null;
    try {
      if (f.size > 25 * 1024 * 1024) stop('That file is over 25 MB. Please make it smaller.', 'El archivo pesa más de 25 MB. Redúzcalo.');
      const b = new Uint8Array(await f.arrayBuffer());
      if (new TextDecoder('latin1').decode(b.slice(0, 5)) !== '%PDF-') stop('Please choose a PDF file.', 'Elija un archivo PDF.');
      file = f; bytes = b; chosen.textContent = f.name; if (!title.value) title.value = f.name.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').slice(0, 150);
      await preview();
    } catch (e) { if (!e.code) console.error(e); file = bytes = null; chosen.textContent = ''; shown.replaceChildren(h('p.note.bad', { role: 'alert' }, e.code ? e.message : L('We couldn’t read that PDF. Please try another copy.', 'No pudimos leer ese PDF. Pruebe con otra copia.'))); }
  }
  async function preview() {
    shown.replaceChildren(); places = [];
    if (!bytes || method === 'zoho') return;
    await checkPdf(bytes);
    const count = h('p.small.muted', { 'aria-live': 'polite' }), tell = () => { count.textContent = places.length ? L(`${places.length} marked. The signature, name and date go there.`, `${places.length} marcado(s). Ahí van la firma, el nombre y la fecha.`) : L('None marked. The signature will go on a record page at the end.', 'Ninguno marcado. La firma irá en una página de constancia al final.'); };
    const pages = await pdfPages(bytes, (sheet, view, n, rotate) => {
      sheet.classList.add('pick');
      sheet.addEventListener('click', (e) => {
        if (e.target.closest('button') || places.length >= 20) return;
        const r = sheet.getBoundingClientRect(), place = placeAt(view, n, rotate, ((e.clientX - r.left) / r.width) * view.width, ((e.clientY - r.top) / r.height) * view.height);
        places.push(place); const box = placeBox(sheet, view, place, [L('Client signs here', 'El cliente firma aquí'), h('button', { type: 'button', 'aria-label': L('Remove this place', 'Quitar este lugar'), onclick: () => { places.splice(places.indexOf(place), 1); box.remove(); tell(); } }, '×')]); tell();
      });
    });
    tell(); shown.replaceChildren(h('div.note', null, h('strong', null, L('Tap each line where the client should sign.', 'Toque cada línea donde el cliente debe firmar.')), count), h('div.gap.scroll', null, pages));
  }
  const how = h('p.note', { hidden: true }, L('Next, we’ll walk you through sending it from Zoho Sign. It takes about two minutes.', 'Después le mostraremos cómo enviarlo desde Zoho Sign. Toma unos dos minutos.'));
  const swap = (v) => { method = v; how.hidden = v !== 'zoho'; preview().catch((e) => shown.replaceChildren(h('p.note.bad', { role: 'alert' }, e.message))); };
  return [back(), head(L('Ask for a signature', 'Pedir una firma')), h('section.card.band.c-sign', null, form([
    h('div.two', null, field(L('Client', 'Cliente'), pick), field(L('Sign by (optional)', 'Firmar antes del (opcional)'), due)), h('fieldset', null, h('legend', null, L('How important is this document?', '¿Qué tan importante es este documento?')), h('div.choices', null,
      choice('portal', L('Everyday: sign in the portal', 'De todos los días: firmar en el portal'), L('Service agreements, approvals and letters.', 'Contratos de servicio, aprobaciones y cartas.'), L('Free, with no monthly limit', 'Gratis y sin límite mensual')),
      choice('zoho', L('High importance: use Zoho Sign', 'De mucha importancia: usar Zoho Sign'), L('Large contracts, loans, or anything that could end up in a dispute.', 'Contratos grandes, préstamos o algo que pudiera terminar en disputa.'), L(`${left} of ${ZOHO_FREE} free requests left this month, counting only those sent from here`, `Quedan ${left} de ${ZOHO_FREE} solicitudes gratis este mes, contando solo las enviadas desde aquí`)))),
    h('p.small.muted', null, L('IRS e-file forms, such as 8879, have their own signing rules. Check those before using either one.', 'Los formularios de e-file del IRS, como el 8879, tienen sus propias reglas de firma. Revíselas antes de usar cualquiera de los dos.')),
    drop, chosen, how, shown, field(L('Document name', 'Nombre del documento'), title), field(L('Message to the client (optional)', 'Mensaje para el cliente (opcional)'), message)], L('Continue', 'Continuar'), async () => {
    if (!file) stop('Please choose the PDF first.', 'Primero elija el PDF.');
    if (method === 'portal' && !(await confirm(L('Send it for signature?', '¿Enviar para firma?'), L(`${who(all.find((c) => c.id === pick.value))} will get an email and can sign right away.`, `${who(all.find((c) => c.id === pick.value))} recibirá un correo y podrá firmar de inmediato.`), L('Send', 'Enviar'), 'hot'))) return;
    const doc = await upload(`/admin/clients/${pick.value}/signature-file?` + new URLSearchParams({ name: file.name, sha256: await sha256(bytes) }), file, () => {});
    const { id } = await post('/admin/signatures', { document_id: doc.id, method, title: title.value, message: message.value, due_date: due.value || null, places: method === 'portal' ? places : [] });
    await app.go('/signatures/' + id); if (method === 'portal') toast(L('Sent for signature', 'Enviado para firma'));
  }, { extra: h('a.btn.soft', { href: '/signatures' }, L('Cancel', 'Cancelar')) }))];
}

export async function adminSignature(app, id) {
  const s = await get('/admin/signatures/' + id), base = '/admin/signatures/' + id, waiting = s.status === 'waiting';
  const cancel = waiting && btn(L('Cancel request', 'Cancelar solicitud'), 'danger', async () => { if (await confirm(L('Cancel this request?', '¿Cancelar esta solicitud?'), s.method === 'zoho' ? L('It disappears from the client’s portal. If you already sent it, also cancel it in Zoho Sign.', 'Desaparece del portal del cliente. Si ya lo envió, cancélelo también en Zoho Sign.') : L('The client won’t be able to sign it anymore.', 'El cliente ya no podrá firmarlo.'), L('Cancel request', 'Cancelar solicitud'))) { await post(base + '/cancel'); await app.render(); } });
  const remind = waiting && s.method === 'portal' && btn(L('Send a reminder', 'Enviar recordatorio'), 'main', async () => { await post(base + '/remind'); toast(L('Reminder sent', 'Recordatorio enviado')); });
  const pick = h('input.sr', { type: 'file', accept: '.pdf,application/pdf', onchange: async () => { const f = pick.files[0]; pick.value = ''; if (!f) return; try { await upload(base + '/signed?' + new URLSearchParams({ name: f.name }), f, () => {}); await app.render(); toast(L('Filed. The client can download it too.', 'Archivado. El cliente también puede descargarlo.')); } catch (e) { toast(e.message); } } });
  const step = (t, ...kids) => h('li', null, h('div.grow', null, h('strong', null, t), kids));
  const steps = waiting && s.method === 'zoho' && h('section.card.band.c-sign.gap', null, h('h2', null, L('Send it with Zoho Sign', 'Envíelo con Zoho Sign')), h('ol.list.steps', null,
    step(L('Open Zoho Sign and choose “Send for signatures”', 'Abra Zoho Sign y elija “Send for signatures”'), h('p', null, h('a', { href: 'https://sign.zoho.com/', target: '_blank', rel: 'noopener noreferrer' }, 'sign.zoho.com'), L('. The free plan covers 5 a month.', '. El plan gratis incluye 5 al mes.'))),
    step(L('Add the same PDF', 'Agregue el mismo PDF'), h('p', null, original(s))),
    step(L('Add the client as the recipient', 'Agregue al cliente como destinatario'), copyBox(s.name), copyBox(s.email)),
    step(L('Place the signature fields and send it', 'Coloque los campos de firma y envíelo'), h('p.muted', null, L('Zoho emails the client and keeps its own record.', 'Zoho le escribe al cliente y guarda su propio registro.'))),
    step(L('When Zoho tells you it’s signed, add the signed PDF here', 'Cuando Zoho le avise que está firmado, agregue aquí el PDF firmado'), h('label.drop', null, pick, h('strong', null, L('Choose the signed PDF', 'Elija el PDF firmado'))))));
  const rows = [[L('Client', 'Cliente'), h('a', { href: '/clients/' + s.user_id }, who(s))], [L('How', 'Forma'), s.method === 'zoho' ? 'Zoho Sign' : L('In the portal', 'En el portal')], [L('File', 'Archivo'), s.filename], [L('Sent', 'Enviado'), stampTime(s.created_at)], [L('Opened by the client', 'Abierto por el cliente'), stampTime(s.viewed_at) || L('Not yet', 'Aún no')],
    s.signer && [L('Signed by', 'Firmado por'), [s.signer.name, s.signer.role].filter(Boolean).join(', ')], s.decided_at && [{ signed: L('Signed', 'Firmado'), declined: L('Declined', 'Rechazado'), cancelled: L('Cancelled', 'Cancelado') }[s.status], stampTime(s.decided_at)], s.signer && [L('From', 'Desde'), [s.signer.device, 'IP ' + s.signer.ip].filter(Boolean).join(', ')], s.reason && [L('Their reason', 'Su motivo'), s.reason], s.message && [L('Your message', 'Su mensaje'), s.message]].filter(Boolean);
  return [back(), h('div.page-head', null, h('div.row', null, h('h1', null, s.title), signTag(s))), h('div.row', null, s.status === 'signed' && signedCopy(s), remind, s.method === 'portal' || !waiting ? original(s) : null, cancel), steps || null,
    h('section.card.gap', null, h('h2', null, L('Details', 'Detalles')), h('dl.pairs', null, rows.map(([a, b]) => h('div', null, h('dt', null, a), h('dd.pre', null, b)))))];
}
