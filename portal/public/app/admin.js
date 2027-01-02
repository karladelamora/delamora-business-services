// Karla's side: clients, documents, appointments, invoices and settings.
import { h, add, btn, form, field, input, area, select, tick, toast, confirm, dialog, table, tabs, copyBox } from './ui.js';
import { L, CATEGORIES, date, dateTime, month, money, fileSize, stamp, stampTime, today } from './lang.js';
import { get, post, api } from './api.js';
import { statusTag, invoicePaper, downloadPdf } from './invoice.js';
import { head, empty, place, MODES, apptTag, requestTitle, dueTag, uploader, uploadPath, whenField, paymentsCard } from './client.js';

const who = (x) => x.business || x.name;
const fileLink = (d) => h('a', { href: `/api/documents/${d.id}/file`, download: true }, h('strong', null, d.filename));
const cents = (v) => { const n = Number(String(v).replace(/[$,\s]/g, '')); return v !== '' && Number.isFinite(n) ? Math.round(n * 100) : NaN; };
const amountText = (c) => (c / 100).toFixed(2);
const stop = (en, es) => { const e = new Error(L(en, es)); e.code = 'form'; throw e; };

export async function overview(app) {
  const d = await get('/admin/overview');
  const warn = [];
  if (d.mail.failed) warn.push(h('p.note.bad', null, L(`${d.mail.failed} emails couldn’t be delivered this week. Clients still see everything in the portal. `, `${d.mail.failed} correos no se pudieron entregar esta semana. Los clientes igual ven todo en el portal. `), h('a', { href: '/settings' }, L('See settings', 'Ver configuración'))));
  else if (d.mail.waiting) warn.push(h('p.note.warn', null, L(`${d.mail.waiting} emails are waiting to go out. If this stays here, email may not be connected yet.`, `${d.mail.waiting} correos están por enviarse. Si esto continúa, es posible que el correo aún no esté conectado.`)));
  if (d.pastRetention) warn.push(h('p.note.warn', null, L(`${d.pastRetention} documents are past the time you keep them. `, `${d.pastRetention} documentos ya pasaron el tiempo de conservación. `), h('a', { href: '/documents#old' }, L('Review them', 'Revisarlos'))));
  return [head(L('Overview', 'Resumen'), L('What needs your attention today.', 'Lo que necesita su atención hoy.'), h('a.btn.main', { href: '/invoices/new' }, L('New invoice', 'Nueva factura'))), h('div.stack', null, warn),
    h('div.grid.cols-3.gap', null,
      h('a.card.band.stat.c-docs', { href: '/documents' }, h('span.muted', null, L('Waiting on clients for', 'En espera de clientes')), h('b', null, d.requests.n === 1 ? L('1 document', '1 documento') : L(`${d.requests.n} documents`, `${d.requests.n} documentos`)), h('span.small', null, L(`${d.requests.late} past their due date`, `${d.requests.late} con fecha vencida`), d.signatures ? L(`, ${d.signatures} to be signed`, `, ${d.signatures} por firmar`) : '')),
      h('a.card.band.stat.c-inv', { href: '/invoices' }, h('span.muted', null, L('Owed to you', 'Por cobrar')), h('b', null, money(d.money.open)), h('span.small', null, d.money.overdue ? L(`${money(d.money.overdue)} is past due`, `${money(d.money.overdue)} vencido`) : L('Nothing past due', 'Nada vencido'), d.drafts ? L(`, ${d.drafts} drafts to send`, `, ${d.drafts} borradores por enviar`) : '')),
      h('a.card.band.stat.c-appt', { href: '/appointments' }, h('span.muted', null, L('Appointment requests', 'Solicitudes de cita')), h('b', null, String(d.appointments.filter((a) => a.status === 'requested').length)), h('span.small', null, L('waiting for your answer', 'esperan su respuesta')))),
    h('div.grid.cols-2.gap', null,
      h('section.card', null, h('h2', null, L('New documents to review', 'Documentos nuevos por revisar')), d.documents.length ? h('ul.list', null, d.documents.map((x) => h('li', null, h('div.grow', null, fileLink(x), h('p.small.muted', null, `${who(x)}, ${CATEGORIES()[x.category]}`)), h('a.btn.soft.sm', { href: '/clients/' + x.user_id }, L('Open client', 'Abrir cliente'))))) : empty(L('You’ve reviewed everything.', 'Ya revisó todo.'))),
      h('section.card', null, h('h2', null, L('Appointments', 'Citas')), d.appointments.length ? h('ul.list', null, d.appointments.map((a) => h('li', null, h('div.grow', null, h('a', { href: '/appointments' }, h('strong', null, who(a))), h('p.small.muted', null, `${dateTime(a.confirmed_at || a.option1)}, ${a.topic}`)), apptTag(a)))) : empty(L('No requests or upcoming appointments.', 'No hay solicitudes ni citas próximas.'))))];
}

// ---- clients --------------------------------------------------------------------
function clientFields(c = {}) {
  const f = {
    name: input({ value: c.name || '', required: true, maxlength: 100, autocomplete: 'off', 'data-error': L('Please enter the client’s name.', 'Escriba el nombre del cliente.') }), business: input({ value: c.business || '', maxlength: 150 }),
    phone: input({ type: 'tel', value: c.phone || '', maxlength: 40 }), address: area({ maxlength: 300 }), lang: select({ en: 'English', es: 'Español' }, c.lang || 'en'),
  };
  f.address.value = c.address || '';
  return { f, value: () => Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value])) };
}
const STATUS = (s) => ({ active: h('span.tag.g', null, L('Active', 'Activo')), invited: h('span.tag.y', null, L('Invited', 'Con invitación')), disabled: h('span.tag', null, L('Access off', 'Sin acceso')) })[s];
function showInvite(url, name) {
  dialog(L('Invitation ready', 'Invitación lista'), (close) => h('div.stack', null,
    h('p', null, L(`We’re emailing ${name} this link. You can also send it yourself by text. It works once, for 7 days, and only ${name} should open it.`, `Enviaremos este enlace a ${name} por correo. También puede mandarlo usted por mensaje. Funciona una vez, por 7 días, y solo ${name} debe abrirlo.`)), copyBox(url), btn(L('Done', 'Listo'), 'main', close)));
}
export async function clients(app) {
  const { items } = await get('/admin/clients');
  const addClient = () => dialog(L('Add a client', 'Agregar cliente'), (close) => {
    const { f, value } = clientFields(), email = input({ type: 'email', required: true, maxlength: 200, autocomplete: 'off', 'data-error': L('Please enter a valid email.', 'Escriba un correo válido.') });
    return form([h('div.two', null, field(L('Name', 'Nombre'), f.name), field(L('Business', 'Negocio'), f.business), field(L('Email', 'Correo electrónico'), email), field(L('Phone', 'Teléfono'), f.phone)), field(L('Address, for invoices', 'Dirección, para facturas'), f.address), field(L('Language for emails and invoices', 'Idioma para correos y facturas'), f.lang)], L('Add and invite', 'Agregar e invitar'), async () => {
      const r = await post('/admin/clients', { ...value(), email: email.value }); close(); await app.go('/clients/' + r.id); showInvite(r.url, value().name);
    }, { extra: btn(L('Cancel', 'Cancelar'), 'soft', close) });
  });
  return [head(L('Clients', 'Clientes'), null, btn(L('Add a client', 'Agregar cliente'), 'main', addClient)),
    h('section.card', null, items.length ? table([
      [L('Client', 'Cliente'), (c) => [h('a', { href: '/clients/' + c.id }, h('strong', null, who(c))), c.business && h('p.small.muted', null, c.name)]], [L('Waiting for', 'En espera'), (c) => (c.waiting ? L(`${c.waiting} documents`, `${c.waiting} documentos`) : '')],
      [L('To review', 'Por revisar'), (c) => (c.to_review ? h('span.tag.b', null, String(c.to_review)) : '')], [L('Balance', 'Saldo'), (c) => money(c.balance), 'right num'], [L('Last sign-in', 'Último ingreso'), (c) => stamp(c.last_login_at), 'nowrap'], [L('Account', 'Cuenta'), (c) => STATUS(c.status), 'right'],
    ], items, (c) => app.go('/clients/' + c.id)) : empty(L('Add your first client and they’ll get an invitation.', 'Agregue su primer cliente y recibirá una invitación.')))];
}

function lastMonth() { const [y, m] = today().split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`; }
const categoryTicks = (chosen) => { const t = Object.entries(CATEGORIES()).filter(([k]) => !['report', 'agreement'].includes(k)).map(([k, text]) => tick(text, { value: k, checked: chosen.includes(k) })); return { el: h('div.checks', null, t), value: () => t.filter((x) => x.box.checked).map((x) => x.box.value) }; };

let clientTab = 'documents', tabFor = '';
export async function client(app, id) {
  const d = await get('/admin/clients/' + id), c = d.client;
  if (tabFor !== id) { clientTab = 'documents'; tabFor = id; }
  const ask = () => dialog(L('Request documents', 'Solicitar documentos'), (close) => {
    const cats = categoryTicks(c.monthly_docs.length ? c.monthly_docs : ['bank_statement', 'credit_card', 'receipts']), period = input({ type: 'month', value: lastMonth(), placeholder: 'YYYY-MM' }), due = input({ type: 'date', value: today(10), min: today() }), note = area({ maxlength: 500 });
    return form([h('fieldset', null, h('legend', null, L('Which documents?', '¿Qué documentos?')), cats.el), h('div.two', null, field(L('For the month of', 'Del mes de'), period), field(L('Needed by', 'Para el'), due)), field(L('Note to the client (optional)', 'Nota para el cliente (opcional)'), note)], L('Send request', 'Enviar solicitud'), async () => {
      await post(`/admin/clients/${id}/requests`, { categories: cats.value(), period: period.value, due_date: due.value || null, note: note.value }); close(); toast(L('Request sent', 'Solicitud enviada')); await app.render();
    }, { extra: btn(L('Cancel', 'Cancelar'), 'soft', close) });
  });
  const share = () => dialog(L(`Share a file with ${who(c)}`, `Compartir un archivo con ${who(c)}`), (close) => {
    const kind = select(CATEGORIES(), 'report'), period = input({ type: 'month', value: '', placeholder: 'YYYY-MM' });
    return h('div.stack', null, h('div.two', null, field(L('What is it?', '¿Qué es?'), kind), field(L('Month (optional)', 'Mes (opcional)'), period)), uploader(uploadPath(`/admin/clients/${id}/documents`, () => ({ category: kind.value, period: period.value })), async () => { close(); await app.render(); }), btn(L('Close', 'Cerrar'), 'soft', close));
  });
  const giveBack = (r) => dialog(L('Ask for a change', 'Pedir un cambio'), (close) => {
    const note = area({ required: true, maxlength: 500, 'data-error': L('Please say what needs to change.', 'Indique qué se debe cambiar.') });
    return form([h('p', null, requestTitle(r)), field(L('What should the client fix or add?', '¿Qué debe corregir o agregar el cliente?'), note)], L('Send back', 'Devolver'), async () => { await post('/admin/requests/' + r.id, { action: 'return', note: note.value }); close(); await app.render(); });
  });
  const again = async () => { if (await confirm(L('Send a fresh sign-in link?', '¿Enviar un nuevo enlace de acceso?'), L(`Use this if ${c.name} lost their phone or never set up the account. Their current password, authenticator and saved devices stop working right away. Make sure it’s really them asking.`, `Úselo si ${c.name} perdió su teléfono o nunca configuró la cuenta. Su contraseña, autenticador y dispositivos guardados dejan de funcionar de inmediato. Confirme que de verdad es el cliente quien lo pide.`), L('Send new link', 'Enviar enlace'), 'main')) { const r = await post(`/admin/clients/${id}/invite`); await app.render(); showInvite(r.url, c.name); } };
  const access = async () => { const on = c.status === 'disabled'; if (on || await confirm(L('Turn off access?', '¿Quitar el acceso?'), L(`${c.name} will be signed out everywhere and can’t sign in. Their documents and invoices are kept.`, `Se cerrará la sesión de ${c.name} y no podrá entrar. Sus documentos y facturas se conservan.`), L('Turn off access', 'Quitar acceso'))) { await post(`/admin/clients/${id}/access`, { on }); await app.render(); } };
  const views = {
    documents: () => [
      h('section.card.band.c-docs', null, h('div.row.between', null, h('h2', null, L('Requested', 'Solicitados')), h('div.row', null, btn(L('Request documents', 'Solicitar documentos'), 'main.sm', ask), btn(L('Share a file', 'Compartir archivo'), 'soft.sm', share), h('a.btn.soft.sm', { href: '/signatures/new?client=' + id }, L('Ask for a signature', 'Pedir una firma')))),
        d.requests.length ? h('ul.list', null, d.requests.map((r) => h('li', null, h('div.grow', null, h('strong', null, requestTitle(r)), r.note && h('p.small.muted.pre', null, r.note)), dueTag(r),
          r.status === 'submitted' ? [btn(L('Accept', 'Aceptar'), 'main.sm', async () => { await post('/admin/requests/' + r.id, { action: 'accept' }); await app.render(); }), btn(L('Ask for a change', 'Pedir un cambio'), 'soft.sm', () => giveBack(r))] : null,
          r.status === 'open' ? btn(L('Remove', 'Quitar'), 'danger.sm', async () => { await api('DELETE', '/admin/requests/' + r.id); await app.render(); }) : null))) : empty(L('You haven’t requested anything yet.', 'Aún no ha solicitado nada.'))),
      h('section.card.gap', null, h('h2', null, L('Files', 'Archivos')), docTable(app, d.documents)),
    ],
    invoices: () => [
      h('section.card.band.c-inv', null, h('div.row.between', null, h('h2', null, L('Invoices', 'Facturas')), h('a.btn.main.sm', { href: '/invoices/new?client=' + id }, L('New invoice', 'Nueva factura'))), d.invoices.length ? invoiceTable(app, d.invoices, false) : empty(L('No invoices yet.', 'Aún no hay facturas.'))),
      h('section.card.gap', null, h('h2', null, L('Monthly invoices', 'Facturas mensuales')), d.recurring.length ? h('ul.list', null, d.recurring.map((r) => h('li', null, h('div.grow', null, h('strong', null, r.items[0].description), h('p.small.muted', null, L(`Day ${r.day} of each month. Next draft: ${date(r.next_date)}`, `Día ${r.day} de cada mes. Próximo borrador: ${date(r.next_date)}`))), h('span.num', null, money(r.items.reduce((n, i) => n + i.amount, 0) - r.discount)), btn(L('Stop', 'Detener'), 'danger.sm', async () => { if (await confirm(L('Stop this monthly invoice?', '¿Detener esta factura mensual?'), L('Invoices already created stay as they are.', 'Las facturas ya creadas no cambian.'), L('Stop it', 'Detener'))) { await api('DELETE', '/admin/recurring/' + r.id); await app.render(); } })))) : empty(L('To set one up, start a new invoice and choose “Repeat every month”.', 'Para crear una, empiece una nueva factura y elija “Repetir cada mes”.'))),
    ],
    details: () => {
      const { f, value } = clientFields(c), monthly = categoryTicks(c.monthly_docs);
      return [h('section.card', null, h('h2', null, L('Details', 'Datos')), form([h('div.two', null, field(L('Name', 'Nombre'), f.name), field(L('Business', 'Negocio'), f.business), field(L('Email', 'Correo electrónico'), input({ value: c.email, readonly: true })), field(L('Phone', 'Teléfono'), f.phone)), field(L('Address, for invoices', 'Dirección, para facturas'), f.address), field(L('Language for emails and invoices', 'Idioma para correos y facturas'), f.lang),
        h('fieldset', null, h('legend', null, L('Request these automatically at the start of every month', 'Solicitar esto automáticamente al inicio de cada mes')), h('p.small.muted', null, L('The client is asked for last month’s papers, due on the 10th, with reminders.', 'Se le piden al cliente los documentos del mes anterior, para el día 10, con recordatorios.')), monthly.el)], L('Save', 'Guardar'), async () => { await api('PATCH', '/admin/clients/' + id, { ...value(), monthly_docs: monthly.value() }); toast(L('Saved', 'Guardado')); await app.render(); })),
      h('section.card.gap', null, h('h2', null, L('Account access', 'Acceso a la cuenta')), h('div.row', null, c.status !== 'disabled' && btn(L('Send a fresh sign-in link', 'Enviar nuevo enlace de acceso'), 'soft', again), btn(c.status === 'disabled' ? L('Turn access back on', 'Reactivar acceso') : L('Turn off access', 'Quitar acceso'), c.status === 'disabled' ? 'main' : 'danger', access)))];
    },
  };
  return [h('a.back', { href: '/clients' }, L('← All clients', '← Todos los clientes')), h('div.page-head', null, h('div.row', null, h('h1', null, who(c)), STATUS(c.status)), h('p.muted', null, [c.business && c.name, c.email, c.phone].filter(Boolean).join(', '))),
    tabs({ documents: L('Documents', 'Documentos'), invoices: L('Invoices', 'Facturas'), details: L('Details', 'Datos') }, clientTab, (k) => { clientTab = k; app.render(); }), views[clientTab]()];
}

// ---- documents ---------------------------------------------------------------------------
function docTable(app, docs, withClient) {
  if (!docs.length) return empty(L('No files here.', 'No hay archivos.'));
  const remove = async (x) => { if (await confirm(L('Delete this document for good?', '¿Eliminar este documento para siempre?'), L(`${x.filename} can’t be recovered. Your records setting says to keep it until ${date(x.keep_until)}.`, `${x.filename} no se podrá recuperar. Según su configuración, debe conservarse hasta el ${date(x.keep_until)}.`), L('Delete for good', 'Eliminar'))) { await api('DELETE', '/admin/documents/' + x.id); await app.render(); } };
  return table([
    [L('Document', 'Documento'), (x) => [fileLink(x), h('p.small.muted', null, [withClient && who(x), x.from_admin && L('Shared by you', 'Compartido por usted')].filter(Boolean).join(', '))]], [L('Kind', 'Tipo'), (x) => CATEGORIES()[x.category]], [L('Month', 'Mes'), (x) => month(x.period)], [L('Size', 'Tamaño'), (x) => fileSize(x.size), 'nowrap'], [L('Added', 'Agregado'), (x) => stamp(x.created_at), 'nowrap'],
    ['', (x) => h('div.row', null, x.status === 'new' ? btn(L('Mark reviewed', 'Marcar revisado'), 'soft.sm', async () => { await post(`/admin/documents/${x.id}/reviewed`); await app.render(); }) : null, btn(L('Delete', 'Eliminar'), 'danger.sm', () => remove(x))), 'right'],
  ], docs);
}
let docTab = 'new';
export async function documents(app) {
  const d = await get('/admin/documents');
  if (location.hash === '#old') { docTab = 'old'; history.replaceState(null, '', '/documents'); }
  const sets = { new: d.items.filter((x) => x.status === 'new'), old: d.items.filter((x) => x.keep_until < today()), all: d.items };
  return [head(L('Documents', 'Documentos'), L('To request or share files, open the client.', 'Para solicitar o compartir archivos, abra el cliente.')),
    tabs({ new: L(`To review (${sets.new.length})`, `Por revisar (${sets.new.length})`), waiting: L(`Waiting on clients (${d.requests.length})`, `En espera de clientes (${d.requests.length})`), old: L(`Past keeping time (${sets.old.length})`, `Conservación vencida (${sets.old.length})`), all: L('All files', 'Todos') }, docTab, (k) => { docTab = k; app.render(); }),
    h('section.card.band.c-docs', null, docTab === 'waiting' ? (d.requests.length ? h('ul.list', null, d.requests.map((r) => h('li', null, h('div.grow', null, h('a', { href: '/clients/' + r.user_id }, h('strong', null, who(r))), h('p.small.muted', null, requestTitle(r))), dueTag(r)))) : empty(L('Nothing is outstanding.', 'No hay nada pendiente.'))) : docTable(app, sets[docTab], true))];
}

// ---- appointments ---------------------------------------------------------------------------
export async function appointments(app) {
  const { items } = await get('/admin/appointments');
  const answer = (a) => dialog(a.status === 'confirmed' ? L('Change the appointment', 'Cambiar la cita') : L('Confirm the appointment', 'Confirmar la cita'), (close) => {
    const when = whenField(L('Day and time (Pacific)', 'Día y hora (Pacífico)'), a.confirmed_at || a.option1, true), where = input({ value: a.location || '', maxlength: 300, placeholder: a.mode === 'video' ? 'https://' : '' }), note = area({ maxlength: 500 });
    note.value = a.reply || '';
    return form([h('p', null, `${who(a)}: ${a.topic}`), when.el, a.option2 && !a.confirmed_at ? h('p.small.muted', null, L('Their second choice: ', 'Su segunda opción: ') + dateTime(a.option2)) : null, field({ video: L('Meeting link', 'Enlace de la reunión'), phone: L('Number to call', 'Número para llamar'), in_person: L('Where', 'Lugar') }[a.mode], where), field(L('Note (optional)', 'Nota (opcional)'), note)], L('Confirm', 'Confirmar'), async () => {
      await post('/admin/appointments/' + a.id, { action: 'confirm', at: when.value, location: where.value, reply: note.value }); close(); toast(L('Confirmed. The client will be told.', 'Confirmada. Se avisará al cliente.')); await app.render();
    }, { extra: btn(L('Close', 'Cerrar'), 'soft', close) });
  });
  const refuse = (a, action) => dialog(action === 'decline' ? L('Ask for another time', 'Pedir otro horario') : L('Cancel the appointment', 'Cancelar la cita'), (close) => {
    const note = area({ maxlength: 500 });
    return form([field(L('Note to the client (optional)', 'Nota para el cliente (opcional)'), note)], action === 'decline' ? L('Send', 'Enviar') : L('Cancel appointment', 'Cancelar cita'), async () => { await post('/admin/appointments/' + a.id, { action, reply: note.value }); close(); await app.render(); }, { style: action === 'decline' ? 'main' : 'danger' });
  });
  return [head(L('Appointments', 'Citas'), L('All times are Pacific.', 'Todas las horas son del Pacífico.')), h('section.card.band.c-appt', null, items.length ? h('ul.list', null, items.map((a) => h('li', null,
    h('div.grow', null, h('a', { href: '/clients/' + a.user_id }, h('strong', null, who(a))), h('p', null, a.topic), h('p.small', null, `${dateTime(a.confirmed_at || a.option1)}, ${MODES()[a.mode]}${a.mode === 'phone' && a.phone ? ', ' + a.phone : ''}`), a.status === 'requested' && a.option2 && h('p.small.muted', null, L('or ', 'o ') + dateTime(a.option2)), a.notes && h('p.small.muted.pre', null, a.notes), a.location && h('p.small', null, place(a.location))), apptTag(a),
    a.status === 'requested' ? [btn(L('Confirm', 'Confirmar'), 'main.sm', () => answer(a)), btn(L('Ask for another time', 'Pedir otro horario'), 'soft.sm', () => refuse(a, 'decline'))] : null,
    a.status === 'confirmed' && a.confirmed_at.slice(0, 10) >= today() ? [btn(L('Change', 'Cambiar'), 'soft.sm', () => answer(a)), btn(L('Cancel', 'Cancelar'), 'danger.sm', () => refuse(a, 'cancel'))] : null))) : empty(L('When a client requests a time, it shows up here.', 'Cuando un cliente solicite un horario, aparecerá aquí.')))];
}

// ---- invoices ----------------------------------------------------------------------------------
function invoiceTable(app, items, withClient = true) {
  return table([
    [L('Invoice', 'Factura'), (i) => [h('a', { href: '/invoices/' + i.id }, h('strong', null, i.number || L('Draft', 'Borrador'))), withClient && h('p.small.muted', null, who(i))]], [L('Date', 'Fecha'), (i) => date(i.issue_date), 'nowrap'], [L('Due', 'Vence'), (i) => date(i.due_date), 'nowrap'], [L('Total', 'Total'), (i) => money(i.total), 'right num'],
    [L('Balance', 'Saldo'), (i) => money(['void', 'draft'].includes(i.status) ? 0 : i.total - i.paid), 'right num'], [L('Status', 'Estado'), (i) => [statusTag(i), i.status === 'sent' && i.viewed_at ? h('p.small.muted', null, L('Seen ', 'Vista ') + stamp(i.viewed_at)) : null], 'right'],
  ], items, (i) => app.go('/invoices/' + i.id));
}
let invTab = 'all';
export async function invoices(app) {
  const { items } = await get('/admin/invoices');
  const sets = { all: items, draft: items.filter((i) => i.status === 'draft'), open: items.filter((i) => i.status === 'sent'), late: items.filter((i) => i.overdue), paid: items.filter((i) => i.status === 'paid') };
  return [head(L('Invoices', 'Facturas'), null, h('a.btn.main', { href: '/invoices/new' }, L('New invoice', 'Nueva factura'))),
    tabs({ all: L('All', 'Todas'), draft: L(`Drafts (${sets.draft.length})`, `Borradores (${sets.draft.length})`), open: L(`To collect (${sets.open.length})`, `Por cobrar (${sets.open.length})`), late: L(`Past due (${sets.late.length})`, `Vencidas (${sets.late.length})`), paid: L('Paid', 'Pagadas') }, invTab, (k) => { invTab = k; app.render(); }),
    h('section.card.band.c-inv', null, sets[invTab].length ? invoiceTable(app, sets[invTab]) : empty(L('No invoices here.', 'No hay facturas aquí.')))];
}

async function invoiceEditor(app, inv, clientId) {
  const all = inv ? [] : (await get('/admin/clients')).items.filter((c) => c.status !== 'disabled');
  if (!inv && !all.length) return [head(L('New invoice', 'Nueva factura')), empty(h('a', { href: '/clients' }, L('Add a client first.', 'Primero agregue un cliente.')))];
  const pick = inv ? null : select({ '': L('Choose a client', 'Elija un cliente'), ...Object.fromEntries(all.map((c) => [c.id, who(c)])) }, clientId || '', { required: true, 'data-error': L('Please choose a client.', 'Elija un cliente.') });
  const issue = input({ type: 'date', value: inv?.issue_date || today(), required: true }), due = input({ type: 'date', value: inv?.due_date || today(15), required: true });
  const discount = input({ class: 'input num', inputmode: 'decimal', value: inv?.discount ? amountText(inv.discount) : '', placeholder: '0.00' }), tax = input({ class: 'input num', inputmode: 'decimal', value: inv?.tax_rate ? String(inv.tax_rate / 1000) : '', placeholder: '0' });
  const notes = area({ maxlength: 1500 }); notes.value = inv?.notes || '';
  const rows = h('div'), sum = h('div.sum.num'), lines = [];
  const amount = (l) => { const n = Math.round((Math.round(Number(l.qty.value || 'x') * 1000) * cents(l.price.value)) / 1000); return Number.isFinite(n) ? n : 0; };
  function update() {
    const sub = lines.reduce((n, l) => { const a = amount(l); l.total.textContent = money(a); return n + a; }, 0), off = cents(discount.value) || 0, t = Math.round((Math.max(0, sub - off) * Math.round((Number(tax.value) || 0) * 1000)) / 100000);
    sum.replaceChildren(h('div', null, h('span', null, 'Subtotal'), h('span', null, money(sub))), off ? h('div', null, h('span', null, L('Discount', 'Descuento')), h('span', null, '-' + money(off))) : '', t ? h('div', null, h('span', null, L('Tax', 'Impuesto')), h('span', null, money(t))) : '', h('div.due', null, h('span', null, 'Total'), h('span', null, money(Math.max(0, sub - off) + t))));
  }
  function addLine(x = {}) {
    const l = { desc: area({ rows: 1, maxlength: 300, required: true, 'aria-label': L('Description', 'Descripción'), placeholder: L('Monthly bookkeeping', 'Contabilidad mensual'), 'data-error': L('Each line needs a description.', 'Cada línea necesita una descripción.') }), qty: input({ class: 'input num', inputmode: 'decimal', value: x.qty ? String(x.qty / 1000) : '1', 'aria-label': L('Quantity', 'Cantidad') }), price: input({ class: 'input num', inputmode: 'decimal', value: x.unit != null ? amountText(x.unit) : '', placeholder: '0.00', required: true, 'aria-label': L('Price', 'Precio'), 'data-error': L('Each line needs a price.', 'Cada línea necesita un precio.') }), total: h('div.amount') };
    l.desc.value = x.description || '';
    l.el = h('div.item', null, l.desc, h('div', { 'data-l': L('Quantity', 'Cantidad') }, l.qty), h('div', { 'data-l': L('Price', 'Precio') }, l.price), l.total, h('button.x', { type: 'button', 'aria-label': L('Remove line', 'Quitar línea'), onclick: () => { if (lines.length > 1) { lines.splice(lines.indexOf(l), 1); l.el.remove(); update(); } } }, '×'));
    lines.push(l); rows.append(l.el); update();
  }
  (inv?.items || [{}]).forEach(addLine);
  const repeat = inv ? null : tick(L('Repeat every month', 'Repetir cada mes')), day = select(Object.fromEntries(Array.from({ length: 28 }, (_, n) => [n + 1, String(n + 1)])), '1');
  const dayField = h('div', { hidden: true }, field(L('Prepare a draft on this day of each month', 'Preparar un borrador este día de cada mes'), day, L('You’ll get a notice to check it and press Send. This is added to the invoice you’re making now.', 'Recibirá un aviso para revisarlo y enviarlo. Esto se agrega a la factura que está creando ahora.')));
  repeat?.box.addEventListener('change', () => { dayField.hidden = !repeat.box.checked; });
  async function saveIt() {
    const body = { user_id: pick?.value, issue_date: issue.value, due_date: due.value, notes: notes.value, discount: discount.value ? cents(discount.value) : 0, tax_rate: Math.round(Number(tax.value || 0) * 1000), items: lines.map((l) => ({ description: l.desc.value, qty: Math.round(Number(l.qty.value || 'x') * 1000), unit: cents(l.price.value) })) };
    if (body.items.some((x) => !(x.qty > 0) || !(x.unit >= 0))) stop('Please check the quantities and prices. Use numbers only.', 'Revise las cantidades y precios. Use solo números.');
    if (Number.isNaN(body.discount) || Number.isNaN(body.tax_rate)) stop('Please check the discount and tax.', 'Revise el descuento y el impuesto.');
    const { id } = inv ? await api('PUT', '/admin/invoices/' + inv.id, body) : await post('/admin/invoices', body);
    if (repeat?.box.checked) await post(`/admin/clients/${pick.value}/recurring`, { ...body, day: Number(day.value), due_days: Math.max(0, Math.min(90, Math.round((new Date(due.value) - new Date(issue.value)) / 864e5))) });
    await app.go('/invoices/' + id);
  }
  const f = form([h('div.two', null, inv ? field(L('Client', 'Cliente'), input({ value: who(inv.bill_to), readonly: true })) : field(L('Client', 'Cliente'), pick), h('div.two', null, field(L('Invoice date', 'Fecha de factura'), issue), field(L('Due date', 'Fecha de vencimiento'), due))),
    h('div', null, h('div.item.head', { 'aria-hidden': 'true' }, [L('Description', 'Descripción'), L('Quantity', 'Cantidad'), L('Price', 'Precio')].map((t) => h('span', null, t)), h('span.right', null, L('Amount', 'Importe')), h('span')), rows), btn(L('Add a line', 'Agregar línea'), 'soft.sm', () => { addLine(); lines.at(-1).desc.focus(); }),
    h('div.grid.cols-2', null, field(L('Notes on the invoice (optional)', 'Notas en la factura (opcional)'), notes), h('div.two', null, field(L('Discount ($)', 'Descuento ($)'), discount), field(L('Tax (%)', 'Impuesto (%)'), tax))), sum, repeat && h('div', null, repeat, dayField)], L('Save and preview', 'Guardar y ver'), saveIt, { extra: h('a.btn.soft', { href: inv ? '/invoices/' + inv.id : '/invoices' }, L('Cancel', 'Cancelar')) });
  f.addEventListener('input', update);
  return [head(inv ? L('Edit draft', 'Editar borrador') : L('New invoice', 'Nueva factura'), L('Nothing is sent until you press Send on the next screen.', 'No se envía nada hasta que presione Enviar en la siguiente pantalla.')), h('section.card.band.c-inv', null, f)];
}
export const newInvoice = (app) => invoiceEditor(app, null, new URLSearchParams(location.search).get('client'));
export const editInvoice = async (app, id) => { const i = await get('/admin/invoices/' + id); if (i.status !== 'draft') return invoice(app, id); return invoiceEditor(app, i); };

export async function invoice(app, id) {
  const i = await get('/admin/invoices/' + id), base = '/admin/invoices/' + id;
  const act = (text, style, work) => btn(text, style, work);
  const pay = () => dialog(L('Record a payment', 'Registrar un pago'), (close) => {
    const amount = input({ class: 'input num', inputmode: 'decimal', value: amountText(i.total - i.paid), required: true }), on = input({ type: 'date', value: today(), max: today(), required: true }), how = input({ maxlength: 60, placeholder: L('Zelle, check, cash', 'Zelle, cheque, efectivo') });
    return form([h('div.two', null, field(L('Amount', 'Importe'), amount), field(L('Date received', 'Fecha de recibido'), on)), field(L('How it was paid (optional)', 'Forma de pago (opcional)'), how)], L('Save payment', 'Guardar pago'), async () => { const a = cents(amount.value); if (!(a > 0)) stop('Please check the amount.', 'Revise el importe.'); await post(base + '/payments', { amount: a, paid_on: on.value, method: how.value }); close(); await app.render(); });
  });
  const send = async () => { if (await confirm(L('Send this invoice?', '¿Enviar esta factura?'), L(`${who(i.bill_to)} will see it in the portal and get an email. After this it can’t be edited.`, `${who(i.bill_to)} la verá en el portal y recibirá un correo. Después ya no se puede editar.`), L('Send invoice', 'Enviar factura'), 'hot')) { const r = await post(base + '/send'); await app.render(); toast(L(`Invoice ${r.number} sent`, `Factura ${r.number} enviada`)); } };
  const copy = act(L('Make a copy', 'Hacer una copia'), 'soft', async () => { const r = await post(base + '/copy'); await app.go(`/invoices/${r.id}/edit`); });
  const buttons = i.status === 'draft' ? [act(L('Send invoice', 'Enviar factura'), 'hot', send), h('a.btn.soft', { href: `/invoices/${id}/edit` }, L('Edit', 'Editar'))] : i.status === 'sent' ? [act(L('Record a payment', 'Registrar un pago'), 'main', pay), act(L('Send a reminder', 'Enviar recordatorio'), 'soft', async () => { await post(base + '/remind'); toast(L('Reminder sent', 'Recordatorio enviado')); }), copy] : [copy];
  const undo = i.status === 'draft' ? act(L('Delete draft', 'Eliminar borrador'), 'danger', async () => { if (await confirm(L('Delete this draft?', '¿Eliminar este borrador?'), L('It was never sent.', 'Nunca se envió.'), L('Delete draft', 'Eliminar borrador'))) { await api('DELETE', base); await app.go('/invoices'); } })
    : i.status === 'sent' && !i.paid ? act(L('Void', 'Anular'), 'danger', async () => { if (await confirm(L('Void this invoice?', '¿Anular esta factura?'), L('It stays on record marked as void, and nothing is owed on it.', 'Queda registrada como anulada y no se debe nada.'), L('Void invoice', 'Anular factura'))) { await post(base + '/void'); await app.render(); } }) : null;
  return [h('a.back.no-print', { href: '/invoices' }, L('← All invoices', '← Todas las facturas')), h('div.row.no-print', null, buttons, act(L('Download PDF', 'Descargar PDF'), 'soft', () => downloadPdf(i)), undo),
    i.status === 'draft' && !i.from.payment_info ? h('p.note.warn.gap', null, L('Your invoices don’t say how to pay yet. ', 'Sus facturas aún no indican cómo pagar. '), h('a', { href: '/settings' }, L('Add it in Settings', 'Agréguelo en Configuración'))) : null, add(h('div.gap'), [invoicePaper(i)]),
    i.payments.length ? paymentsCard(i, (p) => btn(L('Remove', 'Quitar'), 'danger.sm', async () => { if (await confirm(L('Remove this payment?', '¿Quitar este pago?'), money(p.amount), L('Remove', 'Quitar'))) { await api('DELETE', '/admin/payments/' + p.id); await app.render(); } })) : null];
}

// ---- settings --------------------------------------------------------------------------------------
const ACTIONS = () => ({
  login: L('Signed in', 'Inició sesión'), login_saved_device: L('Signed in on a saved device', 'Inició sesión en un dispositivo guardado'), login_device_saved: L('Signed in and saved the device', 'Inició sesión y guardó el dispositivo'), login_failed: L('Wrong email or password', 'Correo o contraseña incorrectos'), code_failed: L('Wrong code', 'Código incorrecto'), authenticator_added: L('Set up the authenticator', 'Configuró el autenticador'), password_set: L('Created a password', 'Creó una contraseña'), password_changed: L('Changed the password', 'Cambió la contraseña'), reset_requested: L('Asked for a password reset', 'Solicitó restablecer la contraseña'),
  document_uploaded: L('Uploaded a document', 'Subió un documento'), document_downloaded: L('Opened a document', 'Abrió un documento'), document_deleted: L('Deleted a document', 'Eliminó un documento'), documents_requested: L('Requested documents', 'Solicitó documentos'), client_added: L('Added a client', 'Agregó un cliente'), client_updated: L('Changed a client’s details', 'Cambió datos de un cliente'), sign_in_reset: L('Sent a fresh sign-in link', 'Envió un nuevo enlace de acceso'), access_on: L('Turned access on', 'Activó un acceso'), access_off: L('Turned access off', 'Quitó un acceso'),
  signature_requested: L('Asked for a signature', 'Pidió una firma'), signature_opened: L('Opened a document to sign', 'Abrió un documento por firmar'), signature_signed: L('Signed a document', 'Firmó un documento'), signature_declined: L('Chose not to sign', 'Decidió no firmar'), signature_cancelled: L('Cancelled a signature request', 'Canceló una solicitud de firma'), signature_filed: L('Filed a copy signed in Zoho', 'Archivó una copia firmada en Zoho'),
  invoice_sent: L('Sent an invoice', 'Envió una factura'), invoice_voided: L('Voided an invoice', 'Anuló una factura'), payment_recorded: L('Recorded a payment', 'Registró un pago'), payment_removed: L('Removed a payment', 'Quitó un pago'), settings_changed: L('Changed settings', 'Cambió la configuración'), device_removed: L('Removed a saved device', 'Quitó un dispositivo guardado'), signed_out_everywhere: L('Signed out everywhere', 'Cerró sesión en todas partes'), recovery_codes_replaced: L('Made new recovery codes', 'Creó nuevos códigos de recuperación'),
});
export async function settings(app) {
  const d = await get('/admin/settings'), s = d.settings;
  const f = { business_name: input({ value: s.business_name, required: true, maxlength: 120 }), business_email: input({ type: 'email', value: s.business_email }), business_phone: input({ value: s.business_phone }), business_address: area({ maxlength: 300 }), payment_info: area({ maxlength: 800, rows: 4, placeholder: L('Example: Zelle to (619) 800-5102, or a check payable to De La Mora Business Services', 'Ejemplo: Zelle al (619) 800-5102, o cheque a nombre de De La Mora Business Services') }), invoice_prefix: input({ value: s.invoice_prefix, maxlength: 12 }), invoice_next: input({ inputmode: 'numeric', value: s.invoice_next, required: true, pattern: '\\d{1,7}' }), retention_years: input({ inputmode: 'numeric', value: s.retention_years, required: true, pattern: '\\d{1,2}' }) };
  f.business_address.value = s.business_address; f.payment_info.value = s.payment_info;
  return [head(L('Settings', 'Configuración')), h('div.grid.cols-2', null,
    h('section.card', null, h('h2', null, L('Your invoices', 'Sus facturas')), form([field(L('How clients pay you', 'Cómo le pagan sus clientes'), f.payment_info, L('This is printed on every invoice you send from now on.', 'Aparece en cada factura que envíe de ahora en adelante.')), h('div.two', null, field(L('Number starts with', 'El número empieza con'), f.invoice_prefix), field(L('Next number', 'Siguiente número'), f.invoice_next)), field(L('Business name', 'Nombre del negocio'), f.business_name), h('div.two', null, field(L('Email', 'Correo electrónico'), f.business_email), field(L('Phone', 'Teléfono'), f.business_phone)), field(L('Address', 'Dirección'), f.business_address),
      field(L('Years to keep documents', 'Años para conservar documentos'), f.retention_years, L('Applies to new uploads. When the time passes, the portal tells you. It never deletes a document by itself.', 'Aplica a documentos nuevos. Cuando pasa el tiempo, el portal le avisa. Nunca elimina un documento por sí solo.'))], L('Save', 'Guardar'), async () => { await api('PUT', '/admin/settings', { ...Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value])), invoice_next: Number(f.invoice_next.value), retention_years: Number(f.retention_years.value) }); toast(L('Saved', 'Guardado')); })),
    h('div.stack', null, h('section.card', null, h('h2', null, L('Emails, last 30 days', 'Correos, últimos 30 días')), h('p', null, L(`${d.mail.sent} sent, ${d.mail.waiting} waiting, ${d.mail.failed} not delivered`, `${d.mail.sent} enviados, ${d.mail.waiting} en espera, ${d.mail.failed} sin entregar`))),
      h('section.card', null, h('h2', null, L('Recent activity', 'Actividad reciente')), h('ul.list', null, d.activity.slice(0, 25).map((a) => h('li', null, h('div.grow', null, h('strong', null, a.name ? who(a) : L('Unknown person', 'Persona desconocida')), h('p.small.muted', null, ACTIONS()[a.action] || a.action)), h('span.small.muted', null, stampTime(a.at)))))))) ];
}
