// Sign-in, first-time setup and password reset.
import { h, form, field, input, password, tick, btn, save, toast } from './ui.js';
import { L, setLang, getLang } from './lang.js';
import { get, post, passwordKey, ApiError } from './api.js';

let config;
const loadConfig = async () => (config ||= await get('/config'));

export function langSwitch(onchange) {
  return h('div.lang', { role: 'group', 'aria-label': 'Language / Idioma' }, [['en', 'English'], ['es', 'Español']].map(([k, text]) =>
    h('button', { type: 'button', lang: k, 'aria-pressed': String(getLang() === k), onclick: () => { setLang(k); onchange(k); } }, text)));
}

function gate(root, app, ...kids) {
  root.replaceChildren(h('div.gate', null,
    h('div.gate-art', null, [1, 2, 3, 4].map((n) => h('span.pill.p' + n)), h('div', null,
      h('h1', null, L('Your books and your paperwork, in one private place.', 'Su contabilidad y sus documentos, en un solo lugar privado.')),
      h('p', null, L('Share documents, see your invoices and request time with Karla.', 'Comparta documentos, vea sus facturas y solicite tiempo con Karla.')))),
    h('div.gate-form', null,
      h('div.top-row', null, h('a.logo', { href: 'https://delamorabusiness.com/' }, h('img', { src: '/img/logo.png', alt: 'De La Mora Business Services', width: 89, height: 62 })), langSwitch(() => app.render())),
      h('main.inner.stack', null, kids),
      h('p.small.muted', null, L('Need help? Call ', '¿Necesita ayuda? Llame al '), h('a', { href: 'tel:+16198005102' }, '(619) 800-5102')))));
}

// The Turnstile check: a promise for a fresh token each time the form is sent.
async function humanCheck(box, action) {
  const { sitekey } = await loadConfig();
  if (!window.turnstile) {
    await new Promise((yes, no) => {
      const s = h('script', { src: 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit' });
      s.onload = yes; s.onerror = () => no(new ApiError('bot_check', 0)); document.head.append(s);
    });
  }
  let token = '', wake = null;
  const id = window.turnstile.render(box, {
    sitekey, action, language: getLang(), theme: 'light', size: 'flexible',
    callback: (t) => { token = t; wake?.(); }, 'expired-callback': () => { token = ''; }, 'error-callback': () => { token = ''; wake?.(); return true; },
  });
  return {
    async token() {
      if (!token) await new Promise((yes) => { wake = yes; setTimeout(yes, 15000); });
      if (!token) throw new ApiError('bot_check', 0);
      return token;
    },
    reset() { token = ''; window.turnstile.reset(id); },
  };
}

export function signIn(root, app, message) {
  const email = input({ type: 'email', autocomplete: 'username', required: true, maxlength: 200, 'data-error': L('Please enter your email address.', 'Escriba su correo electrónico.') });
  const pass = password({ autocomplete: 'current-password', 'data-error': L('Please enter your password.', 'Escriba su contraseña.') });
  const box = h('div');
  const check = humanCheck(box, 'login'); check.catch(() => {});
  gate(root, app, h('h2', null, L('Sign in to your portal', 'Inicie sesión en su portal')),
    message && h('p.note', null, message),
    form([field(L('Email', 'Correo electrónico'), email), field(L('Password', 'Contraseña'), pass), box], L('Sign in', 'Iniciar sesión'), async () => {
      const c = await check;
      try {
        const [key, turnstile] = await Promise.all([passwordKey(email.value, pass.value), c.token()]);
        await post('/auth/login', { email: email.value, key, turnstile });
      } catch (e) { c.reset(); throw e; }
      await app.start();
    }, { wide: true }),
    h('p', null, h('a', { href: '/forgot' }, L('I forgot my password', 'Olvidé mi contraseña'))),
    h('p.small.muted', null, L('Accounts are by invitation. New here? ', 'Las cuentas son por invitación. ¿Es nuevo? '), h('a', { href: 'https://delamorabusiness.com/#contact' }, L('Request a free consultation', 'Solicite una consulta gratis'))));
}

export function forgot(root, app) {
  const email = input({ type: 'email', autocomplete: 'username', required: true, maxlength: 200, 'data-error': L('Please enter your email address.', 'Escriba su correo electrónico.') });
  const box = h('div');
  const check = humanCheck(box, 'forgot'); check.catch(() => {});
  gate(root, app, h('h2', null, L('Reset your password', 'Restablezca su contraseña')),
    form([field(L('Email', 'Correo electrónico'), email), box], L('Email me a link', 'Enviarme un enlace'), async () => {
      const c = await check;
      try { await post('/auth/forgot', { email: email.value, turnstile: await c.token() }); } catch (e) { c.reset(); throw e; }
      gate(root, app, h('h2', null, L('Check your email', 'Revise su correo')),
        h('p', null, L('If that address has an account, a reset link is on its way. It works for 1 hour. Look in your spam folder too.', 'Si esa dirección tiene una cuenta, le enviamos un enlace. Funciona por 1 hora. Revise también la carpeta de spam.')),
        h('a.btn.soft', { href: '/' }, L('Back to sign in', 'Volver a iniciar sesión')));
    }, { wide: true }),
    h('p', null, h('a', { href: '/' }, L('Back to sign in', 'Volver a iniciar sesión'))));
}

const COMMON = /^(.)\1+$|password|contrase|12345|qwerty|delamora/i;
export function newPasswordFields() {
  const a = password({ autocomplete: 'new-password', minlength: 12, maxlength: 200, 'data-error': L('Use at least 12 characters.', 'Use al menos 12 caracteres.') });
  const b = password({ autocomplete: 'new-password', maxlength: 200, 'data-error': L('Type the same password again.', 'Escriba la misma contraseña otra vez.') });
  return {
    fields: [field(L('New password', 'Nueva contraseña'), a, L('At least 12 characters. Three or four unrelated words work well.', 'Al menos 12 caracteres. Tres o cuatro palabras sin relación funcionan bien.')), field(L('New password again', 'Repita la nueva contraseña'), b)],
    value() {
      const stop = (en, es) => { const e = new Error(L(en, es)); e.code = 'form'; throw e; };
      if (a.value.length < 12) stop('Use at least 12 characters.', 'Use al menos 12 caracteres.');
      if (COMMON.test(a.value)) stop('That password is too easy to guess. Please choose another.', 'Esa contraseña es muy fácil de adivinar. Elija otra.');
      if (a.value !== b.value) stop('The two passwords don’t match.', 'Las dos contraseñas no coinciden.');
      return a.value;
    },
  };
}

export async function welcome(root, app) {
  const token = location.hash.slice(1);
  let link;
  try { link = await post('/auth/link', { token }); } catch (e) {
    gate(root, app, h('h2', null, L('This link no longer works', 'Este enlace ya no funciona')), h('p', null, e.message),
      h('div.row', null, h('a.btn.main', { href: '/' }, L('Go to sign in', 'Ir a iniciar sesión')), h('a.btn.soft', { href: '/forgot' }, L('Get a reset link', 'Obtener un enlace'))));
    return;
  }
  const np = newPasswordFields();
  gate(root, app, h('h2', null, link.kind === 'invite' ? L(`Welcome, ${link.name}`, `Le damos la bienvenida, ${link.name}`) : L('Choose a new password', 'Elija una nueva contraseña')),
    link.kind === 'invite' && h('p', null, L('Two quick steps: create a password, then connect an authenticator app on your phone.', 'Dos pasos rápidos: cree una contraseña y conecte una aplicación de autenticación en su teléfono.')),
    form([field(L('Email', 'Correo electrónico'), input({ type: 'email', value: link.email, readonly: true, autocomplete: 'username' })), np.fields], L('Save and continue', 'Guardar y continuar'), async () => {
      await post('/auth/link/use', { token, key: await passwordKey(link.email, np.value()) });
      history.replaceState(null, '', '/');
      await app.start();
    }, { wide: true }));
}

const codeInput = () => input({ class: 'input code-input', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 16, required: true, 'data-error': L('Please enter the code.', 'Escriba el código.') });
async function saveTick() {
  const { deviceDays } = await loadConfig();
  return tick(L(`Save this computer or phone for ${deviceDays} days, so I only need my password here. Don’t use this on a shared device.`, `Guardar esta computadora o teléfono por ${deviceDays} días, para usar solo mi contraseña aquí. No lo use en un dispositivo compartido.`));
}

export async function enterCode(root, app) {
  const code = codeInput(), keep = await saveTick();
  gate(root, app, h('h2', null, L('Enter your code', 'Escriba su código')),
    h('p', null, L('Open your authenticator app and type the 6-digit code for De La Mora Portal.', 'Abra su aplicación de autenticación y escriba el código de 6 dígitos de De La Mora Portal.')),
    form([field(L('Code', 'Código'), code), keep], L('Continue', 'Continuar'), async () => {
      await post('/auth/code', { code: code.value, save: keep.box.checked });
      await app.start();
    }, { wide: true }),
    h('p.small.muted', null, L('Lost your phone? Type one of your recovery codes instead, or call us.', '¿Perdió su teléfono? Escriba uno de sus códigos de recuperación, o llámenos.')),
    h('p', null, h('button.link', { type: 'button', onclick: () => app.signOut() }, L('Use a different account', 'Usar otra cuenta'))));
  code.focus();
}

export async function qrImage(text) {
  const { default: qrcode } = await import('/vendor/qrcode.js');
  const q = qrcode(0, 'M'); q.addData(text); q.make();
  const n = q.getModuleCount(); let d = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) d += `M${x} ${y}h1v1h-1z`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges"><path fill="#0B2545" d="${d}"/></svg>`;
  return h('img.qr', { src: 'data:image/svg+xml,' + encodeURIComponent(svg), alt: L('QR code for your authenticator app', 'Código QR para su aplicación de autenticación') });
}

export async function enroll(root, app) {
  const { secret, uri } = await post('/auth/enroll/start');
  const code = codeInput(), keep = await saveTick();
  gate(root, app, h('h2', null, L('Protect your account', 'Proteja su cuenta')),
    h('p', null, L('Your documents are private, so signing in takes a code from your phone.', 'Sus documentos son privados, así que para entrar se usa un código de su teléfono.')),
    h('p', null, h('strong', null, '1. '), L('Install an authenticator app, such as Google Authenticator or Microsoft Authenticator.', 'Instale una aplicación de autenticación, como Google Authenticator o Microsoft Authenticator.')),
    h('p', null, h('strong', null, '2. '), L('Scan this square with the app. On this phone already? ', 'Escanee este cuadro con la aplicación. ¿Ya está en su teléfono? '), h('a', { href: uri }, L('Open it in the app', 'Ábralo en la aplicación')), '.'),
    await qrImage(uri),
    h('details', null, h('summary', null, L('I can’t scan it', 'No puedo escanearlo')), h('p.small', null, L('Type this key into the app:', 'Escriba esta clave en la aplicación:')), h('p.secret', null, secret.replace(/(.{4})(?=.)/g, '$1 '))),
    form([field(h('span', null, '3. ', L('Type the 6-digit code it shows', 'Escriba el código de 6 dígitos que aparece')), code), keep], L('Finish setup', 'Terminar'), async () => {
      const { codes } = await post('/auth/enroll/verify', { code: code.value, save: keep.box.checked });
      gate(root, app, ...recoveryCodes(codes, () => app.start()));
    }, { wide: true }));
}

export function recoveryCodes(codes, done) {
  const ok = tick(L('I saved these codes somewhere safe', 'Guardé estos códigos en un lugar seguro'));
  return [h('h2', null, L('Save your recovery codes', 'Guarde sus códigos de recuperación')),
    h('p', null, L('If you lose your phone, each of these codes signs you in once. We won’t show them again.', 'Si pierde su teléfono, cada código le permite entrar una vez. No los mostraremos de nuevo.')),
    h('ul.codes', null, codes.map((c) => h('li', null, c))),
    btn(L('Download the codes', 'Descargar los códigos'), 'soft', () => save('De La Mora Portal\n' + L('Recovery codes, each works once:', 'Códigos de recuperación, cada uno sirve una vez:') + '\n\n' + codes.join('\n') + '\n', 'delamora-portal-codes.txt', 'text/plain')),
    ok,
    btn(L('Continue', 'Continuar'), 'main.wide', async () => { if (!ok.box.checked) { toast(L('Please save your codes first.', 'Primero guarde sus códigos.')); return; } await done(); })];
}
