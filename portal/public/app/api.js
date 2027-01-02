// Calls to the portal's API, and the slow password stretching done on this device.
import { L } from './lang.js';

const MESSAGES = {
  bad_login: ['That email and password don’t match. Please try again.', 'El correo y la contraseña no coinciden. Intente de nuevo.'],
  bad_code: ['That code didn’t work. Wait for the next one in your app and try again.', 'Ese código no funcionó. Espere el siguiente en su aplicación e intente de nuevo.'],
  bad_password: ['Your current password isn’t right.', 'Su contraseña actual no es correcta.'],
  bad_link: ['This link has expired or was already used. Ask for a new one.', 'Este enlace venció o ya se usó. Solicite uno nuevo.'],
  bot_check: ['We couldn’t complete the security check. Please try again.', 'No pudimos completar la verificación de seguridad. Intente de nuevo.'],
  too_many: ['Too many tries. Please wait 15 minutes and try again.', 'Demasiados intentos. Espere 15 minutos e intente de nuevo.'],
  signed_out: ['You were signed out for your security. Please sign in again.', 'Se cerró su sesión por seguridad. Inicie sesión de nuevo.'],
  bad_email: ['Please check the email address.', 'Revise el correo electrónico.'],
  email_used: ['Someone already has an account with that email.', 'Ya existe una cuenta con ese correo.'],
  need_name: ['Please enter a name.', 'Escriba un nombre.'],
  need_topic: ['Please tell us what the appointment is about.', 'Indique el motivo de la cita.'],
  need_category: ['Choose at least one kind of document.', 'Elija al menos un tipo de documento.'],
  need_note: ['Please say what needs to change.', 'Indique qué se debe cambiar.'],
  bad_date: ['Please check the date.', 'Revise la fecha.'],
  past_date: ['Please choose a date and time in the future.', 'Elija una fecha y hora futuras.'],
  due_first: ['The due date can’t be before the invoice date.', 'La fecha de vencimiento no puede ser anterior a la fecha de la factura.'],
  file_type: ['That kind of file can’t be uploaded, or its contents don’t match its name. Use PDF, photos, Excel, Word, CSV or bank files (OFX, QBO).', 'Ese tipo de archivo no se puede subir, o su contenido no coincide con su nombre. Use PDF, fotos, Excel, Word, CSV o archivos bancarios (OFX, QBO).'],
  file_big: ['That file is over 25 MB. Please split it or make it smaller.', 'El archivo pesa más de 25 MB. Divídalo o redúzcalo.'],
  file_empty: ['That file is empty.', 'Ese archivo está vacío.'],
  uploads_off: ['Uploads aren’t turned on yet. Please try again later.', 'Las cargas aún no están activadas. Intente más tarde.'],
  storage_full: ['Uploads are paused right now. We’ve been notified. Please call us if it’s urgent.', 'Las cargas están en pausa. Ya recibimos el aviso. Llámenos si es urgente.'],
  bad_items: ['Each line needs a description, a quantity and a price.', 'Cada línea necesita descripción, cantidad y precio.'],
  bad_discount: ['The discount can’t be more than the subtotal.', 'El descuento no puede ser mayor que el subtotal.'],
  bad_tax: ['Please check the tax rate.', 'Revise la tasa de impuesto.'],
  bad_amount: ['The payment must be more than zero and no more than the balance due.', 'El pago debe ser mayor que cero y no mayor que el saldo.'],
  zero_total: ['The total must be more than zero before you can send it.', 'El total debe ser mayor que cero para enviarla.'],
  not_draft: ['This invoice was already sent, so it can’t be changed. Make a copy instead.', 'Esta factura ya se envió y no se puede cambiar. Haga una copia.'],
  number_used: ['Those invoice numbers are already used. Set a higher next number in Settings.', 'Esos números de factura ya se usaron. Ponga un número siguiente mayor en Configuración.'],
  pdf_only: ['Only PDF files can be signed.', 'Solo se pueden firmar archivos PDF.'],
  need_title: ['Please name the document.', 'Escriba el nombre del documento.'],
  need_consent: ['Please tick the box to agree before signing.', 'Marque la casilla para aceptar antes de firmar.'],
  need_signature: ['Please draw your signature again, or type it.', 'Dibuje su firma de nuevo o escríbala.'],
  sign_closed: ['This document can’t be signed or changed anymore. Refresh the page to see its status.', 'Este documento ya no se puede firmar ni cambiar. Actualice la página para ver su estado.'],
  file_changed: ['The document changed while you were reading. Refresh the page and read it again.', 'El documento cambió mientras lo leía. Actualice la página y léalo de nuevo.'],
  being_signed: ['A client is being asked to sign this. Cancel that request first.', 'Un cliente tiene pendiente firmar este documento. Primero cancele esa solicitud.'],
  has_payments: ['This invoice has payments, so it can’t be voided. Remove the payments first.', 'Esta factura tiene pagos y no se puede anular. Quite primero los pagos.'],
  reminded_today: ['You already sent a reminder for this today.', 'Ya envió un recordatorio de esto hoy.'],
  client_off: ['Turn this client’s access back on first.', 'Primero reactive el acceso de este cliente.'],
  not_found: ['We couldn’t find that. It may have been removed.', 'No lo encontramos. Es posible que se haya eliminado.'],
  offline: ['We couldn’t reach the portal. Check your internet connection and try again.', 'No pudimos conectar con el portal. Revise su conexión a internet e intente de nuevo.'],
  server: ['Something went wrong on our side. Please try again in a minute.', 'Algo falló de nuestro lado. Intente de nuevo en un minuto.'],
  invalid: ['Please check what you entered and try again.', 'Revise lo que escribió e intente de nuevo.'],
};
export class ApiError extends Error {
  constructor(code, status) { super(L(...(MESSAGES[code] || MESSAGES.server))); this.code = code; this.status = status; }
}
let signedOut = () => {};
export const onSignedOut = (fn) => { signedOut = fn; };
function raise(code, status) {
  const e = new ApiError(code, status);
  if (code === 'signed_out') signedOut(e);
  return e;
}

export async function api(method, path, body) {
  let r;
  try {
    r = await fetch('/api' + path, { method, credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  } catch { throw new ApiError('offline', 0); }
  const data = await r.json().catch(() => ({ error: 'server' }));
  if (!r.ok) throw raise(data.error, r.status);
  return data;
}
export const get = (path) => api('GET', path);
export const post = (path, body = {}) => api('POST', path, body);

// XMLHttpRequest, because fetch can't report upload progress.
export function upload(path, file, onProgress) {
  return new Promise((yes, no) => {
    const x = new XMLHttpRequest();
    x.open('PUT', '/api' + path);
    x.setRequestHeader('Content-Type', 'application/octet-stream');
    x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    x.onerror = () => no(new ApiError('offline', 0));
    x.onload = () => {
      let data = {}; try { data = JSON.parse(x.responseText); } catch { /* not JSON */ }
      if (x.status === 200) yes(data); else no(raise(data.error || 'server', x.status));
    };
    x.send(file);
  });
}

// Stretch the password here with 600,000 rounds, salted by the email address. The
// password itself never leaves this device.
export async function passwordKey(email, password) {
  const enc = new TextEncoder();
  const base = await crypto.subtle.importKey('raw', enc.encode(password.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', iterations: 600000, salt: enc.encode('delamora-portal:' + email.trim().toLowerCase()) }, base, 256);
  return btoa(String.fromCharCode(...new Uint8Array(bits))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
