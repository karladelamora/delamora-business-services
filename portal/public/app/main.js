// Starts the portal: who is signed in, which page to show, and the header around it.
import { h, icon, btn, form, field, input, area, select, toast, dialog, confirm, password } from './ui.js';
import { L, setLang, getLang, stamp, stampTime, date, dateTime } from './lang.js';
import { get, post, api, onSignedOut, passwordKey } from './api.js';
import { signIn, forgot, welcome, enterCode, enroll, langSwitch, newPasswordFields, recoveryCodes } from './signin.js';
import * as client from './client.js';
import * as admin from './admin.js';
import * as sign from './sign.js';

const root = document.getElementById('app');
const app = { user: null, unread: 0, stage: null, render, start, go, signOut };

const CLIENT = [['/', 'Home', 'Inicio', ''], ['/documents', 'Documents', 'Documentos', 'c-docs'], ['/signatures', 'Signatures', 'Firmas', 'c-sign'], ['/appointments', 'Appointments', 'Citas', 'c-appt'], ['/invoices', 'Invoices', 'Facturas', 'c-inv']];
const ADMIN = [['/', 'Overview', 'Resumen', ''], ['/clients', 'Clients', 'Clientes', ''], ['/documents', 'Documents', 'Documentos', 'c-docs'], ['/signatures', 'Signatures', 'Firmas', 'c-sign'], ['/appointments', 'Appointments', 'Citas', 'c-appt'], ['/invoices', 'Invoices', 'Facturas', 'c-inv'], ['/settings', 'Settings', 'Configuración', '']];

function pageFor(path) {
  const [, a = '', b, c] = path.split('/');
  const isAdmin = app.user.role === 'admin';
  if (a === 'security') return security;
  if (a === 'profile') return profile;
  if (isAdmin) {
    if (a === 'clients' && b) return () => admin.client(app, b);
    if (a === 'invoices' && b === 'new') return () => admin.newInvoice(app);
    if (a === 'invoices' && b && c === 'edit') return () => admin.editInvoice(app, b);
    if (a === 'invoices' && b) return () => admin.invoice(app, b);
    if (a === 'signatures' && b) return b === 'new' ? () => sign.newSignature(app) : () => sign.adminSignature(app, b);
    return { '': admin.overview, signatures: sign.adminSignatures, clients: admin.clients, documents: admin.documents, appointments: admin.appointments, invoices: admin.invoices, settings: admin.settings }[a];
  }
  if (a === 'invoices' && b) return () => client.invoice(app, b);
  if (a === 'signatures' && b) return () => sign.signature(app, b);
  return { '': client.dashboard, signatures: sign.signatures, documents: client.documents, appointments: client.appointments, invoices: client.invoices }[a];
}

const NOTICES = (n) => {
  const d = n.data, soon = (v) => (v?.length > 10 ? dateTime(v) : date(v));
  return {
    password_changed: L('Your password was changed', 'Se cambió su contraseña'), new_sign_in: L(`New sign-in: ${d.device || 'a device'}`, `Nuevo inicio de sesión: ${d.device || 'un dispositivo'}`), doc_request: L('We need documents from you', 'Necesitamos documentos de usted'), doc_reminder: L('Documents are still needed', 'Aún faltan documentos'), doc_returned: L('A document needs another look', 'Un documento necesita revisión'), doc_shared: L('Karla shared a document with you', 'Karla compartió un documento con usted'),
    sign_request: L('A document is ready for your signature', 'Un documento está listo para su firma'), sign_reminder: L('A document still needs your signature', 'Un documento todavía necesita su firma'), sign_zoho: L('A document is coming by email from Zoho Sign', 'Le llegará un documento por correo de Zoho Sign'), sign_copy: L('Your signed document is ready', 'Su documento firmado está listo'), sign_done: L(`${d.client} signed a document`, `${d.client} firmó un documento`), sign_declined: L(`${d.client} chose not to sign a document`, `${d.client} decidió no firmar un documento`),
    appt_confirmed: L('Appointment confirmed: ', 'Cita confirmada: ') + soon(d.at), appt_declined: L('Please choose another appointment time', 'Elija otro horario para su cita'), appt_cancelled: L('Appointment cancelled: ', 'Cita cancelada: ') + soon(d.at), appt_reminder: L('Coming up: ', 'Próxima cita: ') + soon(d.at), invoice_sent: L(`Invoice ${d.number} is ready`, `La factura ${d.number} está lista`), invoice_due: L(`Invoice ${d.number} is due ${soon(d.due)}`, `La factura ${d.number} vence el ${soon(d.due)}`), invoice_overdue: L(`Invoice ${d.number} is past due`, `La factura ${d.number} está vencida`), payment_received: L(`Payment received for ${d.number}`, `Pago recibido de ${d.number}`),
    docs_uploaded: d.count === 1 ? L(`${d.client} sent a document`, `${d.client} envió un documento`) : L(`${d.client} sent ${d.count} documents`, `${d.client} envió ${d.count} documentos`), appt_requested: L(`${d.client} requested an appointment`, `${d.client} solicitó una cita`), appt_client_cancelled: L(`${d.client} cancelled an appointment`, `${d.client} canceló una cita`), draft_ready: L(`Monthly invoice ready for ${d.client}`, `Factura mensual lista para ${d.client}`), storage_full: L('Storage is almost full, and uploads are paused', 'El almacenamiento está casi lleno y las cargas están en pausa'),
  }[n.kind] || n.kind;
};

function header() {
  const items = app.user.role === 'admin' ? ADMIN : CLIENT, here = location.pathname;
  const nav = h('nav.nav', { 'aria-label': L('Main', 'Principal') }, items.map(([path, en, es, cls]) => h('a', { class: cls, href: path, 'aria-current': (path === '/' ? here === '/' : here.startsWith(path)) ? 'page' : null }, L(en, es))));
  const dot = app.unread ? h('span.dot', null, String(app.unread)) : null;
  const pop = (button, build) => {
    const box = h('div.pop', null, button); let open = null;
    const close = () => { open?.remove(); open = null; button.setAttribute('aria-expanded', 'false'); document.removeEventListener('click', outside); };
    const outside = (e) => { if (!box.contains(e.target) || e.target.closest('a')) close(); };
    button.setAttribute('aria-expanded', 'false');
    button.addEventListener('click', async () => { if (open) { close(); return; } open = h('div.pop-body', null, await build()); box.append(open); button.setAttribute('aria-expanded', 'true'); document.addEventListener('click', outside); });
    box.addEventListener('keydown', (e) => { if (e.key === 'Escape' && open) { close(); button.focus(); } });
    return box;
  };
  const bell = pop(h('button.icon-btn', { type: 'button', 'aria-label': L(`Notifications, ${app.unread} new`, `Notificaciones, ${app.unread} nuevas`) }, icon('bell'), dot), async () => {
    const { items: list } = await get('/notifications'); await post('/notifications/read'); app.unread = 0; dot?.remove();
    return list.length ? list.map((n) => h('a', { href: n.link || '/', class: n.read_at ? null : 'new' }, NOTICES(n), h('span.small.muted', null, stampTime(n.created_at)))) : h('p', null, L('Nothing new.', 'Nada nuevo.'));
  });
  const me = pop(h('button.icon-btn', { type: 'button', 'aria-label': L('My account', 'Mi cuenta') }, icon('user')), () => [h('p', null, h('strong', null, app.user.name), h('span.small.muted', null, app.user.email)), h('a', { href: '/profile' }, L('My details', 'Mis datos')), h('a', { href: '/security' }, L('Password and saved devices', 'Contraseña y dispositivos guardados')), h('button', { type: 'button', onclick: signOut }, L('Sign out', 'Cerrar sesión'))]);
  const menu = h('button.icon-btn.menu-btn', { type: 'button', 'aria-label': L('Menu', 'Menú'), 'aria-expanded': 'false', onclick: () => menu.setAttribute('aria-expanded', String(nav.classList.toggle('open'))) }, icon('menu'));
  return h('header.top', null, h('div.wrap', null, h('a.logo', { href: '/' }, h('img', { src: '/img/logo.png', alt: 'De La Mora Business Services', width: 89, height: 62 })), nav, h('span.spacer'),
    langSwitch((lang) => { app.user.lang = lang; render(); api('PATCH', '/me', app.user).catch(() => {}); }), bell, me, menu));
}

let turn = 0;
async function render() {
  const mine = ++turn, path = location.pathname;
  document.title = L('Client Portal | De La Mora Business Services', 'Portal de clientes | De La Mora Business Services');
  if (path === '/welcome' && location.hash.length > 1) { await welcome(root, app); return; }
  if (app.stage === 'mfa') { await enterCode(root, app); return; }
  if (app.stage === 'enroll') { await enroll(root, app); return; }
  if (!app.user) { if (path === '/forgot') forgot(root, app); else signIn(root, app, app.message); app.message = null; return; }
  const page = pageFor(path) || (() => [client.head(L('Page not found', 'Página no encontrada')), h('a.btn.main', { href: '/' }, L('Go to the start', 'Ir al inicio'))]);
  let content;
  try { content = await page(app); } catch (e) {
    if (e.code === 'signed_out') return;
    if (!e.code) console.error(e);
    content = [client.head(L('We couldn’t open this page', 'No pudimos abrir esta página'), e.code ? e.message : null), btn(L('Try again', 'Intentar de nuevo'), 'main', render)];
  }
  if (mine !== turn) return; // the person already moved on
  const same = root.dataset.path === path, y = scrollY;
  root.dataset.path = path;
  root.replaceChildren(header(), h('main', null, h('div.wrap', null, [content].flat(9).filter(Boolean))), h('footer', null, h('div.wrap.row.between', null, h('span', null, 'De La Mora Business Services, San Diego County, CA'), h('span', null, h('a', { href: 'tel:+16198005102' }, '(619) 800-5102'), ' · ', h('a', { href: 'https://delamorabusiness.com/' }, 'delamorabusiness.com')))));
  scrollTo(0, same ? y : 0);
}
async function go(path) { history.pushState(null, '', path); await render(); }
async function start() {
  const me = await get('/me');
  app.stage = me.stage; app.user = me.user || null; app.unread = me.unread || 0;
  if (app.user && app.user.lang !== getLang()) setLang(app.user.lang);
  if (app.user && ['/welcome', '/forgot'].includes(location.pathname)) history.replaceState(null, '', '/');
  await render();
}
async function signOut() { await post('/auth/logout').catch(() => {}); app.user = null; app.stage = null; await go('/'); }
onSignedOut((e) => { if (!app.user && !app.stage) return; app.user = null; app.stage = null; app.message = e.message; document.querySelectorAll('dialog').forEach((d) => d.close()); render(); });

addEventListener('popstate', render);
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href]');
  if (!a || a.target || a.hasAttribute('download') || e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
  const url = new URL(a.href);
  if (url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  e.preventDefault(); go(url.pathname + url.search + url.hash);
});

// ---- pages everyone has ----------------------------------------------------------
async function profile() {
  const u = app.user, f = { name: input({ value: u.name, required: true, maxlength: 100, autocomplete: 'name' }), business: input({ value: u.business, maxlength: 150 }), phone: input({ type: 'tel', value: u.phone, maxlength: 40 }), address: area({ maxlength: 300 }), lang: select({ en: 'English', es: 'Español' }, u.lang) };
  f.address.value = u.address;
  return [client.head(L('My details', 'Mis datos')), h('section.card', null, form([h('div.two', null, field(L('Name', 'Nombre'), f.name), field(L('Business', 'Negocio'), f.business), field(L('Email', 'Correo electrónico'), input({ value: u.email, readonly: true }), L('To change your email, please call us.', 'Para cambiar su correo, llámenos.')), field(L('Phone', 'Teléfono'), f.phone)), field(L('Address', 'Dirección'), f.address), field(L('Language for emails and invoices', 'Idioma para correos y facturas'), f.lang)], L('Save', 'Guardar'), async () => {
    const v = Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value])); await api('PATCH', '/me', v); Object.assign(app.user, v); setLang(v.lang); await render(); toast(L('Saved', 'Guardado'));
  }))];
}

async function security() {
  const s = await get('/security'), np = newPasswordFields(), current = password({ autocomplete: 'current-password', 'data-error': L('Please enter your current password.', 'Escriba su contraseña actual.') });
  const change = form([field(L('Current password', 'Contraseña actual'), current), np.fields], L('Change password', 'Cambiar contraseña'), async () => {
    const next = np.value(), [a, b] = await Promise.all([passwordKey(app.user.email, current.value), passwordKey(app.user.email, next)]);
    await post('/auth/password', { current: a, key: b }); toast(L('Password changed. Saved devices were cleared.', 'Contraseña cambiada. Se quitaron los dispositivos guardados.')); await render();
  });
  const renew = () => dialog(L('New recovery codes', 'Nuevos códigos de recuperación'), (close) => {
    const code = input({ inputmode: 'numeric', autocomplete: 'one-time-code', required: true, maxlength: 16 }), box = h('div.stack');
    box.append(form([h('p', null, L('Your old codes will stop working.', 'Sus códigos anteriores dejarán de funcionar.')), field(L('Code from your authenticator app', 'Código de su aplicación de autenticación'), code)], L('Make new codes', 'Crear códigos'), async () => { const r = await post('/security/recovery-codes', { code: code.value }); box.replaceChildren(...recoveryCodes(r.codes, async () => { close(); await render(); }).slice(1)); }));
    return box;
  });
  return [client.head(L('Password and saved devices', 'Contraseña y dispositivos guardados')), h('div.grid.cols-2', null,
    h('div.stack', null, h('section.card', null, h('h2', null, L('Saved devices', 'Dispositivos guardados')), h('p.muted', null, L('These only need your password to sign in. Remove any you don’t recognize or no longer use.', 'Estos solo necesitan su contraseña para entrar. Quite los que no reconozca o ya no use.')),
      s.devices.length ? h('ul.list', null, s.devices.map((d) => h('li', null, h('div.grow', null, h('strong', null, d.device || L('Device', 'Dispositivo')), d.current ? [' ', h('span.tag.g', null, L('This one', 'Este'))] : null, h('p.small.muted', null, L(`Last used ${stamp(d.last_used_at)}, saved until ${stamp(d.expires_at)}`, `Último uso: ${stamp(d.last_used_at)}, guardado hasta ${stamp(d.expires_at)}`))), btn(L('Remove', 'Quitar'), 'danger.sm', async () => { await api('DELETE', '/security/devices/' + d.id); await render(); })))) : client.empty(L('No saved devices. Tick “Save this computer or phone” the next time you enter a code.', 'No hay dispositivos guardados. Marque “Guardar esta computadora o teléfono” la próxima vez que escriba un código.')),
      h('div.gap', null, btn(L('Sign out everywhere else', 'Cerrar sesión en los demás'), 'soft', async () => { if (await confirm(L('Sign out everywhere else?', '¿Cerrar sesión en los demás?'), L('All other devices are signed out, and every saved device will need a code again.', 'Se cerrará la sesión en los demás dispositivos, y todos los guardados pedirán un código de nuevo.'), L('Sign out', 'Cerrar sesión'), 'main')) { await post('/security/sign-out-everywhere'); await render(); } }))),
      h('section.card', null, h('h2', null, L('Recovery codes', 'Códigos de recuperación')), h('p', null, L(`You have ${s.recoveryLeft} unused codes for when you don’t have your phone.`, `Tiene ${s.recoveryLeft} códigos sin usar para cuando no tenga su teléfono.`)), btn(L('Make new codes', 'Crear códigos nuevos'), 'soft', renew))),
    h('section.card', null, h('h2', null, L('Change your password', 'Cambie su contraseña')), change))];
}

start().catch((e) => { root.replaceChildren(h('div.wrap', null, h('div.page-head', null, h('h1', null, 'De La Mora Business Services'), h('p', null, e.message || '')), btn(L('Try again', 'Intentar de nuevo'), 'main', () => location.reload()))); });
