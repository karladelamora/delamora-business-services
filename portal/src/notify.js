// Notifications: one row each, shown in the portal and emailed by the notifier Worker.
// Emails never carry amounts, file names or document contents, only a link to sign in.
import { now, uuid, encrypt } from './util.js';

export function notificationStatement(env, userId, kind, data = {}, { link = '', delay = 0, email = true, hidden = false, secret = null, id = uuid() } = {}) {
  const t = now();
  return env.DB.prepare(
    `INSERT INTO notifications (id, user_id, kind, data, link, read_at, created_at, email, send_after, secret)
     VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .bind(id, userId, kind, JSON.stringify(data), link, hidden ? t : null, t, email ? 'pending' : 'none', t + delay, secret);
}

export async function notify(ctx, userId, kind, data = {}, options = {}) {
  const id = uuid();
  const secret = options.secret ? await encrypt(ctx.env, options.secret, 'mail:' + id) : null;
  await notificationStatement(ctx.env, userId, kind, data, { ...options, id, secret }).run();
  if (!options.delay) ctx.sendMail = true;
}

export async function notifyAdmins(ctx, kind, data, options) {
  const { results } = await ctx.env.DB.prepare("SELECT id FROM users WHERE role = 'admin' AND status = 'active'").all();
  for (const a of results) await notify(ctx, a.id, kind, data, options);
}

// Several uploads in a row become one notice: later files raise the count on the
// notice that is still waiting to go out.
export async function notifyUpload(ctx, client) {
  const r = await ctx.env.DB.prepare(
    `UPDATE notifications SET data = json_set(data, '$.count', json_extract(data, '$.count') + 1), read_at = NULL
     WHERE kind = 'docs_uploaded' AND email = 'pending' AND attempts = 0 AND send_after > ? AND json_extract(data, '$.clientId') = ?`)
    .bind(now(), client.id).run();
  if (!r.meta.changes) {
    await notifyAdmins(ctx, 'docs_uploaded', { clientId: client.id, client: client.business || client.name, count: 1 },
      { link: '/clients/' + client.id, delay: 600 });
  }
}

export async function audit(ctx, action, actor, subject) {
  await ctx.env.DB.prepare('INSERT INTO audit_log (at, actor, action, subject, ip) VALUES (?,?,?,?,?)')
    .bind(now(), actor, action, subject, ctx.ip).run();
}

// ---- email wording ---------------------------------------------------------------
const MONTHS = {
  en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  es: ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'],
};
export function longDate(v, lang) { // 'YYYY-MM-DD' or 'YYYY-MM-DDTHH:MM'
  if (!v) return '';
  const [y, m, d] = v.slice(0, 10).split('-').map(Number);
  let s = lang === 'es' ? `${d} de ${MONTHS.es[m - 1]} de ${y}` : `${MONTHS.en[m - 1]} ${d}, ${y}`;
  if (v.length > 10) {
    const h = Number(v.slice(11, 13));
    const ampm = lang === 'es' ? (h < 12 ? 'a. m.' : 'p. m.') : (h < 12 ? 'AM' : 'PM');
    s += `, ${h % 12 || 12}:${v.slice(14, 16)} ${ampm}`;
  }
  return s;
}

// kind: { en: [subject, text, button], es: [...] }
const WORDS = {
  invite: {
    en: () => ['Your client portal is ready', 'Karla has set up a private portal where you can share documents, see your invoices and request appointments. Use the button below to create your password. The link works once and expires in 7 days.', 'Set up my account'],
    es: () => ['Su portal de cliente está listo', 'Karla preparó un portal privado donde puede compartir documentos, ver sus facturas y solicitar citas. Use el botón para crear su contraseña. El enlace funciona una sola vez y vence en 7 días.', 'Configurar mi cuenta'],
  },
  reset: {
    en: () => ['Reset your portal password', 'Use the button below to choose a new password. The link works once and expires in 1 hour. If you didn’t ask for this, you can ignore this email.', 'Choose a new password'],
    es: () => ['Restablezca su contraseña del portal', 'Use el botón para elegir una nueva contraseña. El enlace funciona una sola vez y vence en 1 hora. Si usted no lo solicitó, puede ignorar este correo.', 'Elegir nueva contraseña'],
  },
  password_changed: {
    en: () => ['Your portal password was changed', 'If this wasn’t you, call us right away.', 'Review my security'],
    es: () => ['Se cambió su contraseña del portal', 'Si no fue usted, llámenos de inmediato.', 'Revisar mi seguridad'],
  },
  new_sign_in: {
    en: (d) => ['New sign-in to your portal', `Your account was just used on ${d.device || 'a device'} with your authenticator code. If this wasn’t you, change your password and call us.`, 'Review my security'],
    es: (d) => ['Nuevo inicio de sesión en su portal', `Su cuenta se acaba de usar en ${d.device || 'un dispositivo'} con su código de autenticación. Si no fue usted, cambie su contraseña y llámenos.`, 'Revisar mi seguridad'],
  },
  doc_request: {
    en: (d) => ['We need some documents from you', `There ${d.count === 1 ? 'is 1 new document request' : `are ${d.count} new document requests`} in your portal${d.due ? `, due ${longDate(d.due, 'en')}` : ''}.`, 'See what’s needed'],
    es: (d) => ['Necesitamos algunos documentos', `Hay ${d.count === 1 ? '1 nueva solicitud de documentos' : `${d.count} nuevas solicitudes de documentos`} en su portal${d.due ? `, con fecha límite el ${longDate(d.due, 'es')}` : ''}.`, 'Ver lo que se necesita'],
  },
  doc_reminder: {
    en: (d) => ['Reminder: documents still needed', `We’re still waiting for ${d.count === 1 ? '1 document' : `${d.count} documents`} to keep your books up to date.`, 'Upload documents'],
    es: (d) => ['Recordatorio: faltan documentos', `Todavía esperamos ${d.count === 1 ? '1 documento' : `${d.count} documentos`} para mantener su contabilidad al día.`, 'Subir documentos'],
  },
  doc_returned: {
    en: () => ['A document needs another look', 'We reviewed a document you sent and need something changed. The details are in your portal.', 'See the details'],
    es: () => ['Un documento necesita revisión', 'Revisamos un documento que envió y necesitamos un cambio. Los detalles están en su portal.', 'Ver los detalles'],
  },
  doc_shared: {
    en: () => ['Karla shared a document with you', 'A new document is waiting in your portal.', 'Open my documents'],
    es: () => ['Karla compartió un documento con usted', 'Hay un nuevo documento en su portal.', 'Abrir mis documentos'],
  },
  sign_request: {
    en: () => ['A document is ready for your signature', 'Karla asked you to sign a document. Sign in to read it and sign it from your computer or phone.', 'Read and sign'],
    es: () => ['Un documento está listo para su firma', 'Karla le pidió firmar un documento. Inicie sesión para leerlo y firmarlo desde su computadora o teléfono.', 'Leer y firmar'],
  },
  sign_reminder: {
    en: () => ['Reminder: a document needs your signature', 'A document is still waiting for your signature in your portal.', 'Read and sign'],
    es: () => ['Recordatorio: un documento necesita su firma', 'Un documento todavía espera su firma en su portal.', 'Leer y firmar'],
  },
  sign_copy: {
    en: () => ['Your signed document is ready', 'The document was signed. You can download your copy from your portal at any time. If you didn’t sign it, call us right away.', 'Get my copy'],
    es: () => ['Su documento firmado está listo', 'El documento quedó firmado. Puede descargar su copia desde su portal cuando quiera. Si usted no lo firmó, llámenos de inmediato.', 'Obtener mi copia'],
  },
  sign_done: {
    en: (d) => [`${d.client} signed a document`, 'The signed copy is ready in the portal.', 'See the signed document'],
    es: (d) => [`${d.client} firmó un documento`, 'La copia firmada está lista en el portal.', 'Ver el documento firmado'],
  },
  sign_declined: {
    en: (d) => [`${d.client} chose not to sign a document`, 'Their reason, if they gave one, is in the portal.', 'See the details'],
    es: (d) => [`${d.client} decidió no firmar un documento`, 'El motivo, si lo indicó, está en el portal.', 'Ver los detalles'],
  },
  appt_confirmed: {
    en: (d) => ['Your appointment is confirmed', `Your appointment is set for ${longDate(d.at, 'en')} Pacific time.`, 'See the details'],
    es: (d) => ['Su cita está confirmada', `Su cita es el ${longDate(d.at, 'es')}, hora del Pacífico.`, 'Ver los detalles'],
  },
  appt_declined: {
    en: () => ['About your appointment request', 'We can’t make the times you chose. Please see our note and pick another time.', 'Choose another time'],
    es: () => ['Sobre su solicitud de cita', 'No podemos en los horarios que eligió. Vea nuestra nota y elija otro horario.', 'Elegir otro horario'],
  },
  appt_cancelled: {
    en: (d) => ['Your appointment was cancelled', `Your appointment on ${longDate(d.at, 'en')} was cancelled. You can request a new time in your portal.`, 'Request a new time'],
    es: (d) => ['Su cita fue cancelada', `Su cita del ${longDate(d.at, 'es')} fue cancelada. Puede solicitar otro horario en su portal.`, 'Solicitar otro horario'],
  },
  appt_reminder: {
    en: (d) => ['Reminder: your appointment', `You have an appointment on ${longDate(d.at, 'en')} Pacific time.`, 'See the details'],
    es: (d) => ['Recordatorio de su cita', `Tiene una cita el ${longDate(d.at, 'es')}, hora del Pacífico.`, 'Ver los detalles'],
  },
  invoice_sent: {
    en: (d) => [`Invoice ${d.number} is ready`, `A new invoice is in your portal. It’s due ${longDate(d.due, 'en')}.`, 'View my invoice'],
    es: (d) => [`La factura ${d.number} está lista`, `Hay una nueva factura en su portal. Vence el ${longDate(d.due, 'es')}.`, 'Ver mi factura'],
  },
  invoice_due: {
    en: (d) => [`Reminder: invoice ${d.number} is due soon`, `Invoice ${d.number} is due ${longDate(d.due, 'en')}. If you’ve already paid, thank you, and please ignore this.`, 'View my invoice'],
    es: (d) => [`Recordatorio: la factura ${d.number} vence pronto`, `La factura ${d.number} vence el ${longDate(d.due, 'es')}. Si ya pagó, gracias, y por favor ignore este aviso.`, 'Ver mi factura'],
  },
  invoice_overdue: {
    en: (d) => [`Invoice ${d.number} is past due`, `Invoice ${d.number} was due ${longDate(d.due, 'en')}. If you’ve already paid, thank you, and please ignore this.`, 'View my invoice'],
    es: (d) => [`La factura ${d.number} está vencida`, `La factura ${d.number} venció el ${longDate(d.due, 'es')}. Si ya pagó, gracias, y por favor ignore este aviso.`, 'Ver mi factura'],
  },
  payment_received: {
    en: (d) => ['Thank you, we received your payment', `We recorded your payment for invoice ${d.number}.`, 'View my invoice'],
    es: (d) => ['Gracias, recibimos su pago', `Registramos su pago de la factura ${d.number}.`, 'Ver mi factura'],
  },
  docs_uploaded: {
    en: (d) => [`${d.client} sent ${d.count === 1 ? 'a document' : `${d.count} documents`}`, 'They’re ready for you to review in the portal.', 'Review documents'],
    es: (d) => [`${d.client} envió ${d.count === 1 ? 'un documento' : `${d.count} documentos`}`, 'Ya puede revisarlos en el portal.', 'Revisar documentos'],
  },
  appt_requested: {
    en: (d) => [`${d.client} requested an appointment`, `First choice: ${longDate(d.at, 'en')} Pacific time.`, 'Answer the request'],
    es: (d) => [`${d.client} solicitó una cita`, `Primera opción: ${longDate(d.at, 'es')}, hora del Pacífico.`, 'Responder la solicitud'],
  },
  appt_client_cancelled: {
    en: (d) => [`${d.client} cancelled an appointment`, `It was for ${longDate(d.at, 'en')} Pacific time.`, 'See appointments'],
    es: (d) => [`${d.client} canceló una cita`, `Era para el ${longDate(d.at, 'es')}, hora del Pacífico.`, 'Ver citas'],
  },
  draft_ready: {
    en: (d) => [`Monthly invoice ready for ${d.client}`, 'A draft was prepared from your monthly schedule. Check it and press Send.', 'Review the draft'],
    es: (d) => [`Factura mensual lista para ${d.client}`, 'Se preparó un borrador según su programación mensual. Revíselo y presione Enviar.', 'Revisar el borrador'],
  },
  storage_full: {
    en: () => ['Portal storage is almost full', 'Uploads stop at 9 GB so you stay within Cloudflare’s free 10 GB. Delete documents you no longer need to keep.', 'Review old documents'],
    es: () => ['El almacenamiento del portal está casi lleno', 'Las cargas se detienen en 9 GB para mantenerse dentro de los 10 GB gratis de Cloudflare. Elimine los documentos que ya no necesite.', 'Revisar documentos antiguos'],
  },
};

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function renderEmail({ kind, data, lang, name, url, portal }) {
  const [subject, text, button] = WORDS[kind][lang === 'es' ? 'es' : 'en'](data);
  const hello = lang === 'es' ? `Hola, ${name}:` : `Hi ${name},`;
  const safety = lang === 'es'
    ? 'Por su seguridad, nunca le pediremos su contraseña ni su código por correo o teléfono.'
    : 'For your security, we’ll never ask for your password or code by email or phone.';
  const plain = `${hello}\n\n${text}\n\n${button}: ${url}\n\n${safety}\n\nDe La Mora Business Services\n(619) 800-5102\n`;
  const html = `<!doctype html><html lang="${lang}"><body style="margin:0;background:#F8FAFD;padding:24px 12px;font-family:Inter,Arial,sans-serif;color:#334155">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border:1px solid #E2E8F0;border-radius:20px">
<tr><td style="padding:28px 32px 8px"><img src="${portal}/img/logo.png" width="130" alt="De La Mora Business Services" style="display:block;border:0"></td></tr>
<tr><td style="padding:16px 32px 0"><h1 style="margin:0;font-size:22px;line-height:1.3;color:#0B2545">${esc(subject)}</h1></td></tr>
<tr><td style="padding:14px 32px 0;font-size:16px;line-height:1.6">${esc(hello)}<br><br>${esc(text)}</td></tr>
<tr><td style="padding:24px 32px 28px"><a href="${esc(url)}" style="display:inline-block;background:#004AAD;color:#fff;text-decoration:none;font-weight:bold;font-size:16px;padding:13px 26px;border-radius:999px">${esc(button)}</a></td></tr>
<tr><td style="padding:18px 32px 26px;border-top:1px solid #E2E8F0;font-size:13px;line-height:1.5;color:#64748B">${esc(safety)}<br><br>De La Mora Business Services, (619) 800-5102</td></tr>
</table></td></tr></table></body></html>`;
  return { subject, plain, html };
}
