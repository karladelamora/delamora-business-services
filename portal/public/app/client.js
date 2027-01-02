// What a client sees.
import { h, add, btn, form, field, input, area, select, toast, confirm, table, dialog } from './ui.js';
import { L, CATEGORIES, date, dateTime, month, money, fileSize, stamp, today } from './lang.js';
import { get, post, api, upload } from './api.js';
import { statusTag, invoicePaper, downloadPdf } from './invoice.js';
import { signList } from './sign.js';

export const head = (title, sub, action) => h('div.page-head.row.between', null, h('div.grow', null, h('h1', null, title), sub && h('p.muted', null, sub)), action);
export const empty = (text) => h('p.empty', null, text);
const isHttps = (s) => /^https:\/\/\S+$/.test(s);
export const place = (s) => (isHttps(s) ? h('a', { href: s, target: '_blank', rel: 'noopener noreferrer' }, L('Join the meeting', 'Entrar a la reunión')) : s);
export const MODES = () => ({ video: L('Video call', 'Videollamada'), phone: L('Phone call', 'Llamada telefónica'), in_person: L('In person', 'En persona') });
export function apptTag(a) {
  return { requested: h('span.tag.y', null, L('Waiting for an answer', 'En espera de respuesta')), confirmed: h('span.tag.g', null, L('Confirmed', 'Confirmada')), declined: h('span.tag.r', null, L('Needs another time', 'Necesita otro horario')), cancelled: h('span.tag', null, L('Cancelled', 'Cancelada')) }[a.status];
}
export const requestTitle = (r) => CATEGORIES()[r.category] + (r.period ? ', ' + L(month(r.period), month(r.period).toLowerCase()) : '');
export function dueTag(r) {
  if (r.status === 'submitted') return h('span.tag.b', null, L('Sent, being reviewed', 'Enviado, en revisión'));
  if (r.status === 'accepted') return h('span.tag.g', null, L('Complete', 'Completo'));
  if (!r.due_date) return h('span.tag.y', null, L('Needed', 'Pendiente'));
  return r.due_date < today() ? h('span.tag.r', null, L('Was due ', 'Venció el ') + date(r.due_date)) : h('span.tag.y', null, L('Due ', 'Para el ') + date(r.due_date));
}

// The file drop area, shared with Karla's side.
export const ACCEPT = '.pdf,.jpg,.jpeg,.png,.webp,.heic,.heif,.xlsx,.xls,.docx,.doc,.csv,.txt,.ofx,.qfx,.qbo';
export function uploader(pathFor, done) {
  const progress = h('div', { 'aria-live': 'polite' });
  const file = h('input.sr', { type: 'file', multiple: true, accept: ACCEPT, onchange: () => { send([...file.files]); file.value = ''; } });
  const drop = h('label.drop', null, file, h('strong', null, L('Choose files or drop them here', 'Elija archivos o suéltelos aquí')), h('span.small.muted', null, L('PDF, photos, Excel, Word, CSV or bank files, up to 25 MB each', 'PDF, fotos, Excel, Word, CSV o archivos bancarios, hasta 25 MB cada uno')));
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); send([...e.dataTransfer.files]); });
  async function send(files) {
    let good = 0, bad = 0;
    for (const f of files) {
      const meter = h('progress', { max: 1, value: 0 }), status = h('span', null, '0%');
      const line = h('div.gap', null, h('div.row.between.small', null, h('span.grow', null, f.name), status), h('div.bar', null, meter));
      progress.append(line);
      try {
        await upload(pathFor(f), f, (p) => { meter.value = p; status.textContent = Math.round(p * 100) + '%'; });
        status.textContent = L('Uploaded', 'Subido'); meter.value = 1; good++;
      } catch (e) { bad++; line.replaceChildren(h('p.note.bad', { role: 'alert' }, f.name + ': ' + e.message)); }
    }
    if (good) { toast(good === 1 ? L('Your file was uploaded', 'Su archivo se subió') : L(`${good} files were uploaded`, `Se subieron ${good} archivos`)); if (!bad) await done(); }
  }
  return h('div', null, drop, progress);
}
const q = (o) => '?' + new URLSearchParams(Object.fromEntries(Object.entries(o).filter(([, v]) => v)));
export const uploadPath = (base, get) => (f) => base + q({ name: f.name, ...get() });

function uploadDialog(r, done) {
  dialog(r ? requestTitle(r) : L('Upload documents', 'Subir documentos'), (close) => {
    const kind = select(CATEGORIES(), 'bank_statement'), period = input({ type: 'month', value: '', max: today().slice(0, 7), placeholder: 'YYYY-MM', pattern: '20\\d\\d-(0[1-9]|1[0-2])' });
    return h('div.stack', null,
      r ? r.note && h('p.note.pre', null, r.note) : h('div.two', null, field(L('What is it?', '¿Qué es?'), kind), field(L('For which month? (optional)', '¿De qué mes? (opcional)'), period)),
      uploader(uploadPath('/documents', () => (r ? { request: r.id } : { category: kind.value, period: period.validity.valid ? period.value : '' })), async () => { close(); await done(); }),
      btn(L('Close', 'Cerrar'), 'soft', async () => { close(); await done(); }));
  });
}

function requestList(items, done) {
  return h('ul.list', null, items.map((r) => h('li', null,
    h('div.grow', null, h('strong', null, requestTitle(r)), r.note && h('p.small.muted.pre', null, r.note)), dueTag(r),
    btn(r.status === 'submitted' ? L('Add more', 'Agregar más') : L('Upload', 'Subir'), r.status === 'submitted' ? 'soft.sm' : 'main.sm', () => uploadDialog(r, done)))));
}

export async function dashboard(app) {
  const d = await get('/dashboard');
  const owed = d.invoices.reduce((n, i) => n + i.total - i.paid, 0), late = d.invoices.some((i) => i.overdue), next = d.appointments[0];
  const first = app.user.name.split(' ')[0];
  return [head(L(`Hello, ${first}`, `Hola, ${first}`), d.requests.length || d.signatures.length ? L('Here’s what we need from you, and what’s coming up.', 'Esto es lo que necesitamos de usted y lo que viene.') : L('You’re all caught up on documents. Thank you.', 'Está al día con sus documentos. Gracias.')),
    h('div.grid.cols-3', null,
      h('a.card.band.stat.c-docs', { href: '/documents' }, h('span.muted', null, L('Documents needed', 'Documentos pendientes')), h('b', null, String(d.requests.length)), h('span.small', null, d.requests[0]?.due_date ? L('Next due ', 'Próximo: ') + date(d.requests[0].due_date) : L('Nothing due', 'Nada pendiente'))),
      h('a.card.band.stat.c-inv', { href: '/invoices' }, h('span.muted', null, L('Balance due', 'Saldo pendiente')), h('b', null, money(owed)), h('span.small', null, late ? L('An invoice is past due', 'Hay una factura vencida') : d.invoices[0] ? L('Next due ', 'Próximo vencimiento: ') + date(d.invoices[0].due_date) : L('Nothing to pay', 'Nada por pagar'))),
      h('a.card.band.stat.c-appt', { href: '/appointments' }, h('span.muted', null, L('Next appointment', 'Próxima cita')), h('b', null, next ? date((next.confirmed_at || next.option1).slice(0, 10)).replace(/,? \d{4}$/, '') : L('None', 'Ninguna')), h('span.small', null, next ? (next.status === 'confirmed' ? dateTime(next.confirmed_at) : L('Waiting for an answer', 'En espera de respuesta')) : L('Request a time with Karla', 'Solicite un horario con Karla')))),
    d.signatures.length ? h('section.card.band.c-sign.gap', null, h('h2', null, L('To sign', 'Por firmar')), signList(d.signatures)) : null,
    h('div.grid.cols-2.gap', null,
      h('section.card', null, h('div.row.between', null, h('h2', null, L('What we need from you', 'Lo que necesitamos de usted')), btn(L('Upload something else', 'Subir otra cosa'), 'soft.sm', () => uploadDialog(null, app.render))),
        d.requests.length ? requestList(d.requests, app.render) : empty(L('Nothing right now. We’ll let you know when we need something.', 'Nada por ahora. Le avisaremos cuando necesitemos algo.'))),
      h('div.stack', null,
        h('section.card', null, h('h2', null, L('To pay', 'Por pagar')), d.invoices.length ? h('ul.list', null, d.invoices.map((i) => h('li', null, h('div.grow', null, h('a', { href: '/invoices/' + i.id }, h('strong', null, i.number)), h('p.small.muted', null, L('Due ', 'Vence el ') + date(i.due_date))), h('span.num', null, money(i.total - i.paid)), statusTag(i)))) : empty(L('You have no open invoices.', 'No tiene facturas pendientes.'))),
        h('section.card', null, h('h2', null, L('Latest documents', 'Documentos recientes')), d.documents.length ? h('ul.list', null, d.documents.map((x) => h('li', null, h('div.grow', null, h('a', { href: `/api/documents/${x.id}/file`, download: true }, x.filename), h('p.small.muted', null, stamp(x.created_at) + (x.from_admin ? L(', from Karla', ', de Karla') : '')))))) : empty(L('No documents yet.', 'Aún no hay documentos.')))))];
}

export async function documents(app) {
  const d = await get('/documents');
  const remove = async (x) => { if (await confirm(L('Delete this document?', '¿Eliminar este documento?'), x.filename, L('Delete', 'Eliminar'))) { await api('DELETE', '/documents/' + x.id); toast(L('Deleted', 'Eliminado')); await app.render(); } };
  return [head(L('Documents', 'Documentos'), L('Only you and Karla’s office can see these.', 'Solo usted y la oficina de Karla pueden verlos.'), btn(L('Upload documents', 'Subir documentos'), 'main', () => uploadDialog(null, app.render))),
    d.requests.length ? h('section.card.band.c-docs', null, h('h2', null, L('What we need from you', 'Lo que necesitamos de usted')), requestList(d.requests, app.render)) : null,
    h('section.card.gap', null, h('h2', null, L('All your documents', 'Todos sus documentos')), d.documents.length ? table([
      [L('Document', 'Documento'), (x) => [h('a', { href: `/api/documents/${x.id}/file`, download: true }, h('strong', null, x.filename)), x.from_admin ? [' ', h('span.tag.b', null, L('From Karla', 'De Karla'))] : null]],
      [L('Kind', 'Tipo'), (x) => CATEGORIES()[x.category]], [L('Month', 'Mes'), (x) => month(x.period)], [L('Size', 'Tamaño'), (x) => fileSize(x.size), 'nowrap'], [L('Added', 'Agregado'), (x) => stamp(x.created_at), 'nowrap'],
      ['', (x) => (x.from_admin ? '' : x.status === 'new' ? btn(L('Delete', 'Eliminar'), 'danger.sm', () => remove(x)) : h('span.tag.g', null, L('Reviewed', 'Revisado'))), 'right'],
    ], d.documents) : empty(L('Nothing here yet. Upload your first document above.', 'Aún no hay nada. Suba su primer documento arriba.')))];
}

export function whenField(label, value, required) {
  const day = input({ type: 'date', min: today(), required, value: value?.slice(0, 10) || '', 'aria-label': label + ': ' + L('day', 'día'), 'data-error': L('Please choose a day.', 'Elija un día.') });
  const times = { '': L('Time', 'Hora') };
  for (let m = 8 * 60; m <= 18 * 60; m += 30) { const v = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; times[v] = new Date('2027-01-01T' + v).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }); }
  const current = value?.slice(11); if (current && !times[current]) times[current] = current;
  const time = select(times, current || '', { required, 'aria-label': label + ': ' + L('time', 'hora'), 'data-error': L('Please choose a time.', 'Elija una hora.') });
  return { el: h('div.field', null, h('span.label', null, label), h('div.two', null, day, time)), get value() { return day.value && time.value ? `${day.value}T${time.value}` : ''; } };
}

export async function appointments(app) {
  const { items } = await get('/appointments');
  const cancel = async (a) => { if (await confirm(L('Cancel this appointment?', '¿Cancelar esta cita?'), a.topic + ', ' + dateTime(a.confirmed_at || a.option1), L('Cancel appointment', 'Cancelar cita'))) { await post(`/appointments/${a.id}/cancel`); await app.render(); } };
  const topic = input({ required: true, maxlength: 150, placeholder: L('Example: questions about my October reports', 'Ejemplo: preguntas sobre mis reportes de octubre'), 'data-error': L('Please tell us what it’s about.', 'Indique el motivo.') });
  const mode = select(MODES(), 'video'), notes = area({ maxlength: 1000 }), one = whenField(L('First choice', 'Primera opción'), '', true), two = whenField(L('Second choice (optional)', 'Segunda opción (opcional)'));
  return [head(L('Appointments', 'Citas'), L('Tell us when you’re free and we’ll confirm a time. All times are Pacific.', 'Díganos cuándo puede y le confirmaremos un horario. Todas las horas son del Pacífico.')),
    h('div.grid.cols-2', null,
      h('section.card', null, h('h2', null, L('Your appointments', 'Sus citas')), items.length ? h('ul.list', null, items.map((a) => h('li', null,
        h('div.grow', null, h('strong', null, a.topic), h('p.small', null, `${dateTime(a.confirmed_at || a.option1)}, ${MODES()[a.mode]}`), !a.confirmed_at && a.option2 && h('p.small.muted', null, L('or ', 'o ') + dateTime(a.option2)), a.status === 'confirmed' && a.location && h('p.small', null, place(a.location)), a.reply && h('p.note.small.pre', null, a.reply)),
        apptTag(a), ['requested', 'confirmed'].includes(a.status) && (a.confirmed_at || a.option1).slice(0, 10) >= today() ? btn(L('Cancel', 'Cancelar'), 'danger.sm', () => cancel(a)) : null))) : empty(L('No appointments yet. Request one with the form.', 'Aún no hay citas. Solicite una con el formulario.'))),
      h('section.card.band.c-appt', null, h('h2', null, L('Request an appointment', 'Solicitar una cita')), form([field(L('What’s it about?', '¿Cuál es el motivo?'), topic), field(L('How would you like to meet?', '¿Cómo prefiere reunirse?'), mode), one.el, two.el, field(L('Anything we should know? (optional)', '¿Algo que debamos saber? (opcional)'), notes)], L('Send request', 'Enviar solicitud'), async () => {
        await post('/appointments', { topic: topic.value, mode: mode.value, option1: one.value, option2: two.value || null, notes: notes.value });
        toast(L('Request sent. We’ll confirm soon.', 'Solicitud enviada. Le confirmaremos pronto.')); await app.render();
      }, { style: 'hot' })))];
}

export async function invoices(app) {
  const { items } = await get('/invoices');
  const owed = items.filter((i) => i.status === 'sent').reduce((n, i) => n + i.total - i.paid, 0);
  return [head(L('Invoices', 'Facturas'), owed ? L(`You have ${money(owed)} to pay.`, `Tiene ${money(owed)} por pagar.`) : L('You’re all paid up. Thank you.', 'Está al corriente. Gracias.')),
    h('section.card.band.c-inv', null, items.length ? table([
      [L('Invoice', 'Factura'), (i) => h('a', { href: '/invoices/' + i.id }, h('strong', null, i.number))], [L('Date', 'Fecha'), (i) => date(i.issue_date), 'nowrap'], [L('Due', 'Vence'), (i) => date(i.due_date), 'nowrap'],
      [L('Total', 'Total'), (i) => money(i.total), 'right num'], [L('Balance', 'Saldo'), (i) => money(i.status === 'void' ? 0 : i.total - i.paid), 'right num'], [L('Status', 'Estado'), statusTag, 'right'],
    ], items, (i) => app.go('/invoices/' + i.id)) : empty(L('Your invoices will appear here.', 'Sus facturas aparecerán aquí.')))];
}

export async function invoice(app, id) {
  const i = await get('/invoices/' + id);
  return [h('div.row.between.no-print', null, h('a.back', { href: '/invoices' }, L('← All invoices', '← Todas las facturas')), btn(L('Download PDF', 'Descargar PDF'), 'main', () => downloadPdf(i))), add(h('div.gap'), [invoicePaper(i)]), i.payments.length ? paymentsCard(i) : null];
}
export const paymentsCard = (i, action) => h('section.card.gap.no-print', null, h('h2', null, L('Payments', 'Pagos')), h('ul.list', null, i.payments.map((p) => h('li', null, h('div.grow', null, h('strong.num', null, money(p.amount)), h('p.small.muted', null, [date(p.paid_on), p.method].filter(Boolean).join(', '))), action?.(p)))));
