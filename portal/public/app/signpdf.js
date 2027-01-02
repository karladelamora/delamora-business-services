// Reading a PDF on screen, and drawing the signed copy. Both happen on this device.
import { h, save } from './ui.js';
import { L } from './lang.js';
import { pdfTools } from './paper.js';

// The signature's box, in PDF points: the mark, a line, and the name and date under it.
export const BOX = { w: 190, h: 60, line: 22 };
export const PAD = { w: 600, h: 200 };

export const sha256 = async (bytes) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
export const readFile = async (documentId) => {
  const r = await fetch(`/api/documents/${documentId}/file`);
  if (!r.ok) throw Object.assign(new Error(L('We couldn’t open the document. Please try again.', 'No pudimos abrir el documento. Intente de nuevo.')), { code: 'file' });
  return new Uint8Array(await r.arrayBuffer());
};

// Every page as a picture, drawn when it comes near the screen. `onPage` gets each page's
// element and its viewport, to place signature boxes on top.
export async function pdfPages(bytes, onPage) {
  const pdfjs = await import('/vendor/pdfjs/view.js');
  pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/worker.js';
  const doc = await pdfjs.getDocument({ data: bytes.slice(), useWasm: false, wasmUrl: '/vendor/pdfjs/', standardFontDataUrl: '/vendor/pdfjs/fonts/', enableXfa: false }).promise;
  const el = h('div.pages'), draw = new Map();
  const near = new IntersectionObserver((items) => { for (const i of items) if (i.isIntersecting) { near.unobserve(i.target); draw.get(i.target)().catch(console.error); } }, { rootMargin: '800px' });
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n), view = page.getViewport({ scale: 1 });
    const canvas = h('canvas', { role: 'img', 'aria-label': L(`Page ${n} of ${doc.numPages}`, `Página ${n} de ${doc.numPages}`), width: 1, height: 1 });
    const sheet = h('div.sheet', null, canvas); sheet.style.aspectRatio = `${view.width} / ${view.height}`;
    draw.set(sheet, async () => {
      // Sharp enough to zoom into on a phone, within what phones can hold.
      const scale = Math.min(2200 / Math.max(view.width, view.height), Math.max(2, devicePixelRatio) * (sheet.clientWidth || view.width) / view.width), v = page.getViewport({ scale });
      canvas.width = Math.floor(v.width); canvas.height = Math.floor(v.height);
      await page.render({ canvas, viewport: v }).promise;
    });
    onPage?.(sheet, view, n - 1, page.rotate);
    el.append(sheet); near.observe(sheet);
  }
  return el;
}
// A signature box drawn over a page. Positions are kept in the PDF's own coordinates.
export function placeBox(sheet, view, place, content) {
  const [x, y] = view.convertToViewportPoint(place.x, place.y);
  const b = h('div.sign-box', null, content);
  Object.assign(b.style, { left: (x / view.width) * 100 + '%', top: ((y - BOX.h) / view.height) * 100 + '%', width: (BOX.w / view.width) * 100 + '%', height: (BOX.h / view.height) * 100 + '%' });
  sheet.append(b);
  return b;
}
export function placeAt(view, index, rotate, vx, vy) { // from a tap to a box whose line sits there
  const x = Math.max(4, Math.min(view.width - BOX.w - 4, vx - 12)), y = Math.max(BOX.h + 4, Math.min(view.height - 4, vy + BOX.line));
  const [px, py] = view.convertToPdfPoint(x, y);
  return { p: index, x: Math.round(px * 100) / 100, y: Math.round(py * 100) / 100, r: ((rotate % 360) + 360) % 360 };
}

// Smooth curves through the drawn points.
export function linePath(l) {
  let d = `M${l[0]} ${l[1]}`;
  if (l.length < 6) return d + `L${l[2]} ${l[3]}`;
  for (let i = 2; i < l.length - 2; i += 2) d += `Q${l[i]} ${l[i + 1]} ${(l[i] + l[i + 2]) / 2} ${(l[i + 1] + l[i + 3]) / 2}`;
  return d + `L${l.at(-2)} ${l.at(-1)}`;
}

const WORDS = {
  en: { title: 'Signature record', intro: 'This page records the electronic signature on the document before it.', doc: 'Document', file: 'File', id: 'Record number', print: 'Document fingerprint (SHA-256)', by: 'Signed by', email: 'Email', sent: 'Sent', opened: 'First opened', signed: 'Signed', how: 'Signed in with', account: 'A private portal account protected by a password and an authenticator app', where: 'Signed from', agreed: 'The signer agreed to this statement', sender: 'Requested by', kept: 'Kept in the client portal of De La Mora Business Services, (619) 800-5102.', part: 'signed' },
  es: { title: 'Constancia de firma', intro: 'Esta página registra la firma electrónica del documento que la precede.', doc: 'Documento', file: 'Archivo', id: 'Número de registro', print: 'Huella digital del documento (SHA-256)', by: 'Firmado por', email: 'Correo electrónico', sent: 'Enviado', opened: 'Abierto por primera vez', signed: 'Firmado', how: 'Ingresó con', account: 'Una cuenta privada del portal, protegida con contraseña y aplicación de autenticación', where: 'Firmado desde', agreed: 'La persona aceptó esta declaración', sender: 'Solicitado por', kept: 'Se conserva en el portal de clientes de De La Mora Business Services, (619) 800-5102.', part: 'firmado' },
};
const at = (s, lang, style = 'long') => new Date(s * 1000).toLocaleString(lang === 'es' ? 'es-US' : 'en-US', style === 'short' ? { timeZone: 'America/Los_Angeles', dateStyle: 'medium' } : { timeZone: 'America/Los_Angeles', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short' });

export async function buildSigned(s, bytes) {
  const { PDFDocument, pushGraphicsState, popGraphicsState, concatTransformationMatrix, LineCapStyle } = await import('/vendor/pdf.js');
  const pdf = await PDFDocument.load(bytes), t = await pdfTools(pdf), w = WORDS[s.signer.lang], who = s.signer;
  const script = await pdf.embedFont(new Uint8Array(await (await fetch('/fonts/pdf-script-600.ttf')).arrayBuffer()), { subset: false });
  const mark = (page, x, y, width, height) => { // bottom left corner and the space it may fill
    if (who.mark.type === 'typed') {
      const name = t.clean(who.name, script), size = Math.min(height * 0.8, width / Math.max(1, script.widthOfTextAtSize(name, 1)));
      page.drawText(name, { x, y: y + size * 0.25, font: script, size, color: t.NAVY });
      return;
    }
    const all = who.mark.lines.flat(), xs = all.filter((_, i) => i % 2 === 0), ys = all.filter((_, i) => i % 2);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)], scale = Math.min(width / Math.max(40, x1 - x0), height / Math.max(40, y1 - y0));
    for (const l of who.mark.lines) page.drawSvgPath(linePath(l), { x: x - x0 * scale, y: y + y1 * scale, scale, borderColor: t.NAVY, borderWidth: 1.5 / scale, borderLineCap: LineCapStyle.Round });
  };
  const pages = pdf.getPages();
  for (const b of s.places) {
    const page = pages[b.p], a = (b.r * Math.PI) / 180;
    if (!page) continue;
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), b.x, b.y));
    mark(page, 6, BOX.line + 2, BOX.w - 12, BOX.h - BOX.line - 4);
    page.drawLine({ start: { x: 0, y: BOX.line }, end: { x: BOX.w, y: BOX.line }, thickness: 0.8, color: t.MUTED });
    const under = t.wrap([who.name, who.role].filter(Boolean).join(', '), BOX.w, t.bold, 7.5)[0];
    t.text(page, under, 0, 12, { font: t.bold, size: 7.5, color: t.NAVY });
    t.text(page, `${w.signed}: ${at(s.decided_at, who.lang, 'short')}`, 0, 2.5, { size: 7, color: t.MUTED });
    page.pushOperators(popGraphicsState());
  }

  const W = 612, H = 792, M = 54; let page = pdf.addPage([W, H]), y = H - 180;
  t.capsules(page, H - 10, 10);
  page.drawImage(t.pic, { x: M, y: H - 116, width: 110, height: (110 * t.pic.height) / t.pic.width });
  t.text(page, w.title, W - M, H - 66, { font: t.head, size: 24, color: t.NAVY, right: true });
  t.text(page, w.intro, M, H - 148, { color: t.MUTED });
  t.round(page, M, y - 92, W - 2 * M, 104, 10, t.TINT);
  mark(page, M + 18, y - 54, 300, 56);
  page.drawLine({ start: { x: M + 18, y: y - 58 }, end: { x: M + 330, y: y - 58 }, thickness: 0.8, color: t.MUTED });
  t.text(page, t.wrap([who.name, who.role].filter(Boolean).join(', '), 440, t.bold, 11)[0], M + 18, y - 76, { font: t.bold, size: 11, color: t.NAVY });
  y -= 122;
  const fact = (label, value) => {
    const names = t.wrap(label, 145, t.bold, 9), lines = t.wrap(value, W - 2 * M - 160), tall = Math.max(names.length, lines.length) * 14;
    if (y - tall < 70) { page = pdf.addPage([W, H]); t.capsules(page, H - 10, 10); y = H - 60; }
    names.forEach((l, n) => t.text(page, l, M, y - n * 14, { size: 9, font: t.bold, color: t.MUTED }));
    lines.forEach((l, n) => t.text(page, l, M + 160, y - n * 14, { color: t.NAVY }));
    y -= tall + 7;
  };
  fact(w.doc, s.title); fact(w.file, s.filename); fact(w.sender, 'De La Mora Business Services');
  fact(w.by, [who.name, who.role].filter(Boolean).join(', ')); fact(w.email, who.email); fact(w.how, w.account); fact(w.where, [who.device, 'IP ' + who.ip].filter(Boolean).join(', '));
  fact(w.sent, at(s.created_at, who.lang)); if (s.viewed_at) fact(w.opened, at(s.viewed_at, who.lang)); fact(w.signed, at(s.decided_at, who.lang));
  fact(w.agreed, `“${who.consent}”`); fact(w.print, s.sha256); fact(w.id, s.id);
  t.text(page, w.kept, M, 36, { size: 8.5, color: t.MUTED });
  return pdf.save();
}
export async function downloadSigned(s) {
  const bytes = await readFile(s.document_id);
  if (await sha256(bytes) !== s.sha256) throw Object.assign(new Error(L('The stored file doesn’t match the one that was signed. Please call us.', 'El archivo guardado no coincide con el que se firmó. Llámenos.')), { code: 'file' });
  save(await buildSigned(s, bytes), s.filename.replace(/\.pdf$/i, '') + ` (${WORDS[s.signer.lang].part}).pdf`, 'application/pdf');
}
// Karla's side checks a file before sending it: locked or damaged PDFs can't be signed.
export async function checkPdf(bytes) {
  const { PDFDocument } = await import('/vendor/pdf.js');
  try { await PDFDocument.load(bytes); } catch { throw Object.assign(new Error(L('This PDF is locked or damaged, so it can’t be signed here. Print it to a new PDF and choose that one.', 'Este PDF está bloqueado o dañado y no se puede firmar aquí. Imprímalo como un PDF nuevo y elija ese.')), { code: 'file' }); }
}
