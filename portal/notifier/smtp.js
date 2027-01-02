// A minimal SMTP sender over TLS, for the Zoho mailbox the business already pays for.
import { connect } from 'cloudflare:sockets';

const enc = new TextEncoder();
const b64 = (text) => { let s = ''; for (const b of enc.encode(text)) s += String.fromCharCode(b); return btoa(s); };
const wrap = (s) => s.replace(/.{76}(?=.)/g, '$&\r\n');
const header = (text) => `=?UTF-8?B?${b64(text.replace(/[\r\n]+/g, ' '))}?=`;
function encodedHeader(text) { // split long subjects into several encoded words
  const parts = []; let cur = '';
  for (const ch of text) { if (enc.encode(cur + ch).length > 42) { parts.push(cur); cur = ''; } cur += ch; }
  parts.push(cur);
  return parts.map(header).join('\r\n ');
}

export async function openMailer(env) {
  const socket = connect({ hostname: env.SMTP_HOST, port: Number(env.SMTP_PORT || 465) }, { secureTransport: env.SMTP_LOCAL_TEST === '1' ? 'off' : 'on', allowHalfOpen: false });
  const reader = socket.readable.getReader();
  const writer = socket.writable.getWriter();
  const dec = new TextDecoder();
  let buffer = '';
  async function reply(expect) {
    let timer;
    const timeout = new Promise((_, no) => { timer = setTimeout(() => no(new Error('smtp timeout')), 15000); });
    try {
      for (;;) {
        const m = buffer.match(/^(?:\d{3}-[^\n]*\n)*(\d{3})(?: [^\n]*)?\r?\n/);
        if (m) {
          buffer = buffer.slice(m[0].length);
          if (!m[1].startsWith(expect)) { const e = new Error('smtp ' + m[1]); e.smtp = Number(m[1]); throw e; }
          return;
        }
        const { value, done } = await Promise.race([reader.read(), timeout]);
        if (done) throw new Error('smtp closed');
        buffer += dec.decode(value, { stream: true });
      }
    } finally { clearTimeout(timer); }
  }
  const say = async (line, expect) => { await writer.write(enc.encode(line + '\r\n')); await reply(expect); };
  const close = () => socket.close().catch(() => {});

  try {
    await reply('2');
    await say('EHLO portal.delamorabusiness.com', '2');
    await say('AUTH PLAIN ' + b64(`\0${env.SMTP_USER}\0${env.SMTP_PASS}`), '2');
  } catch (e) { await close(); throw e; }

  return {
    async send({ to, subject, plain, html }) {
      if (/[\s<>]/.test(to)) throw new Error('bad address');
      const edge = 'dlm' + crypto.randomUUID().replace(/-/g, '');
      const message = [
        `From: ${header(env.MAIL_NAME || 'De La Mora Business Services')} <${env.MAIL_FROM || env.SMTP_USER}>`,
        `To: <${to}>`, `Subject: ${encodedHeader(subject)}`, `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
        `Message-ID: <${crypto.randomUUID()}@delamorabusiness.com>`, 'Auto-Submitted: auto-generated', 'MIME-Version: 1.0',
        `Content-Type: multipart/alternative; boundary="${edge}"`, '',
        `--${edge}`, 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', wrap(b64(plain)),
        `--${edge}`, 'Content-Type: text/html; charset=utf-8', 'Content-Transfer-Encoding: base64', '', wrap(b64(html)),
        `--${edge}--`, '.',
      ].join('\r\n');
      try {
        await say(`MAIL FROM:<${env.MAIL_FROM || env.SMTP_USER}>`, '2');
        await say(`RCPT TO:<${to}>`, '2');
        await say('DATA', '3');
        await say(message, '2');
      } catch (e) {
        if (e.smtp) await say('RSET', '2').catch(() => {});
        throw e;
      }
    },
    async close() { await say('QUIT', '2').catch(() => {}); await close(); },
  };
}
