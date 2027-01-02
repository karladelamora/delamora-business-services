// How an invoice looks, on screen and as a PDF. The PDF is drawn on this device.
import { h, save } from './ui.js';
import { L, getLang, money, date } from './lang.js';

const WORDS = {
  en: { invoice: 'Invoice', draft: 'Draft', number: 'Invoice number', issued: 'Invoice date', due: 'Due date', billTo: 'Bill to', from: 'From', desc: 'Description', qty: 'Qty', price: 'Price', amount: 'Amount', subtotal: 'Subtotal', discount: 'Discount', tax: 'Tax', total: 'Total', paid: 'Paid', balance: 'Balance due', how: 'How to pay', notes: 'Notes', thanks: 'Thank you for your business.', page: (a, b) => `Page ${a} of ${b}`, PAID: 'PAID', VOID: 'VOID', DRAFT: 'DRAFT' },
  es: { invoice: 'Factura', draft: 'Borrador', number: 'Número de factura', issued: 'Fecha de factura', due: 'Fecha de vencimiento', billTo: 'Facturar a', from: 'De', desc: 'Descripción', qty: 'Cant.', price: 'Precio', amount: 'Importe', subtotal: 'Subtotal', discount: 'Descuento', tax: 'Impuesto', total: 'Total', paid: 'Pagado', balance: 'Saldo pendiente', how: 'Cómo pagar', notes: 'Notas', thanks: 'Gracias por su preferencia.', page: (a, b) => `Página ${a} de ${b}`, PAID: 'PAGADA', VOID: 'ANULADA', DRAFT: 'BORRADOR' },
};
const qty = (n) => String(n / 1000);
const pct = (n) => `${n / 1000}%`;
const fullDate = (v, lang) => new Date(v + 'T12:00').toLocaleDateString(lang === 'es' ? 'es-US' : 'en-US', { year: 'numeric', month: 'long', day: 'numeric' });
const billLines = (b) => [b.business || b.name, b.business && b.name, ...(b.address || '').split('\n'), b.email].filter(Boolean);
const fromLines = (f) => [...(f.address || '').split('\n'), f.phone, f.email].filter(Boolean);
const totals = (i, w) => [
  (i.discount || i.tax) ? [w.subtotal, money(i.subtotal)] : null,
  i.discount ? [w.discount, '-' + money(i.discount)] : null,
  i.tax ? [`${w.tax} (${pct(i.tax_rate)})`, money(i.tax)] : null,
  [w.total, money(i.total)], i.paid ? [w.paid, '-' + money(i.paid)] : null,
].filter(Boolean);

export function statusTag(i) {
  if (i.status === 'draft') return h('span.tag', null, L('Draft', 'Borrador'));
  if (i.status === 'void') return h('span.tag', null, L('Void', 'Anulada'));
  if (i.status === 'paid') return h('span.tag.g', null, L('Paid', 'Pagada'));
  if (i.overdue) return h('span.tag.r', null, L('Past due', 'Vencida'));
  return h('span.tag.y', null, i.paid ? L('Partly paid', 'Pago parcial') : L('Due', 'Por pagar'));
}

export function invoicePaper(i) {
  const w = WORDS[getLang()];
  const facts = (title, lines) => h('div', null, h('h3', null, title), lines.map((l, n) => h('p', { class: 'pre' }, n ? l : h('strong', null, l))));
  return h('article.paper', null, h('div.caps', { 'aria-hidden': 'true' }, [1, 2, 3, 4, 5].map(() => h('i'))), h('div.in', null,
    h('div.paper-head', null, h('div', null, h('h1', null, i.number ? `${w.invoice} ${i.number}` : w.draft), i.status !== 'draft' && h('p', null, statusTag(i))), h('img', { src: '/img/logo.png', alt: i.from.name, width: 150, height: 105 })),
    h('div.facts', null, facts(w.billTo, billLines(i.bill_to)), facts(w.from, [i.from.name, ...fromLines(i.from)]), h('div', null, h('h3', null, w.issued), h('p', null, date(i.issue_date)), h('h3.gap', null, w.due), h('p', null, h('strong', null, date(i.due_date))))),
    h('table.table', null, h('thead', null, h('tr', null, [w.desc, w.qty, w.price, w.amount].map((t, n) => h('th', { scope: 'col', class: n ? 'right' : null }, t)))),
      h('tbody', null, i.items.map((x) => h('tr', null, h('td', { 'data-l': w.desc, class: 'pre' }, x.description), h('td.right.num', { 'data-l': w.qty }, qty(x.qty)), h('td.right.num', { 'data-l': w.price }, money(x.unit)), h('td.right.num', { 'data-l': w.amount }, money(x.amount)))))),
    h('div.sum.num', null, totals(i, w).map(([a, b]) => h('div', null, h('span', null, a), h('span', null, b))), h('div.due', null, h('span', null, w.balance), h('span', null, money(i.status === 'void' ? 0 : i.total - i.paid)))),
    i.notes && h('div.gap', null, h('h3', null, w.notes), h('p.pre', null, i.notes)),
    i.from.payment_info && i.status !== 'paid' && i.status !== 'void' && h('div.note.gap', null, h('h3', null, w.how), h('p.pre', null, i.from.payment_info))));
}

const asset = async (path) => new Uint8Array(await (await fetch(path)).arrayBuffer());

export async function buildPdf(i) {
  const [{ PDFDocument, rgb, fontkit }, regular, semi, display, logo] = await Promise.all([
    import('/vendor/pdf.js'), asset('/fonts/pdf-inter-400.ttf'), asset('/fonts/pdf-inter-600.ttf'), asset('/fonts/pdf-jakarta-800.ttf'), asset('/img/logo-pdf.jpg'),
  ]);
  const w = WORDS[i.lang] || WORDS.en;
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const [body, bold, head] = await Promise.all([regular, semi, display].map((f) => pdf.embedFont(f, { subset: false })));
  const pic = await pdf.embedJpg(logo);
  const hex = (s) => rgb(...[1, 3, 5].map((n) => parseInt(s.slice(n, n + 2), 16) / 255));
  const NAVY = hex('#0B2545'), TEXT = hex('#334155'), MUTED = hex('#5B6B80'), LINE = hex('#E2E8F0'), TINT = hex('#F0F8FD'), WHITE = hex('#FFFFFF');
  const W = 612, H = 792, M = 48, R = W - M;
  const covered = new Map();
  // Characters the fonts don't have would break the file, so they become '?'.
  const clean = (s, font) => {
    if (!covered.has(font)) covered.set(font, new Set(font.getCharacterSet()));
    const set = covered.get(font);
    return [...String(s).normalize('NFC')].map((c) => (set.has(c.codePointAt(0)) ? c : '?')).join('');
  };
  let page, y;
  const text = (s, x, yy, { font = body, size = 10, color = TEXT, right = false } = {}) => {
    const t = clean(s, font);
    page.drawText(t, { x: right ? x - font.widthOfTextAtSize(t, size) : x, y: yy, font, size, color });
  };
  const wrap = (s, width, font = body, size = 10) => String(s).split('\n').flatMap((para) => {
    const out = []; let cur = '';
    for (let word of clean(para, font).split(' ')) {
      const fits = (t) => font.widthOfTextAtSize(t, size) <= width;
      if (fits(cur ? cur + ' ' + word : word)) { cur = cur ? cur + ' ' + word : word; continue; }
      if (cur) out.push(cur);
      while (!fits(word)) { let n = word.length - 1; while (n > 1 && !fits(word.slice(0, n))) n--; out.push(word.slice(0, n)); word = word.slice(n); }
      cur = word;
    }
    return [...out, cur];
  });
  const round = (x, yy, ww, hh, r, color) => page.drawSvgPath(`M${r} 0H${ww - r}A${r} ${r} 0 0 1 ${ww} ${r}V${hh - r}A${r} ${r} 0 0 1 ${ww - r} ${hh}H${r}A${r} ${r} 0 0 1 0 ${hh - r}V${r}A${r} ${r} 0 0 1 ${r} 0Z`, { x, y: yy + hh, color });
  const capsules = (yy, hh) => { // the logo's colored band across the page
    let x = 0;
    for (const [part, color] of [[2, '#87CDE7'], [2.2, '#2FA5D5'], [1.4, '#F4772B'], [2.4, '#F8AF00'], [3, '#FDD34D']]) { const ww = (part / 11) * W; page.drawRectangle({ x, y: yy, width: ww + 0.5, height: hh, color: hex(color) }); x += ww; }
  };
  const COL = { qty: 372, price: 462, amount: R - 12 };
  const tableHead = () => {
    round(M, y - 8, R - M, 26, 8, NAVY);
    const o = { font: bold, size: 9.5, color: WHITE };
    text(w.desc, M + 12, y + 1.5, o); text(w.qty, COL.qty, y + 1.5, { ...o, right: true }); text(w.price, COL.price, y + 1.5, { ...o, right: true }); text(w.amount, COL.amount, y + 1.5, { ...o, right: true });
    y -= 28;
  };
  const newPage = (withHead) => { page = pdf.addPage([W, H]); capsules(H - 10, 10); y = H - 56; if (withHead) tableHead(); };
  const room = (need, withHead = false) => { if (y - need < 64) newPage(withHead); };

  // First page: logo, number and dates, who it's for
  newPage();
  page.drawImage(pic, { x: M, y: H - 128, width: 126, height: (126 * pic.height) / pic.width });
  text(w.invoice, R, H - 66, { font: head, size: 28, color: NAVY, right: true });
  if (i.number) text(i.number, R, H - 86, { font: bold, size: 12, color: hex('#004AAD'), right: true });
  const stampWord = { paid: [w.PAID, '#166534', '#DCFCE7'], void: [w.VOID, '#B91C1C', '#FEE2E2'], draft: [w.DRAFT, '#475569', '#E2E8F0'] }[i.status];
  if (stampWord) { const ww = bold.widthOfTextAtSize(stampWord[0], 10) + 24; round(R - ww, H - 116, ww, 20, 10, hex(stampWord[2])); text(stampWord[0], R - 12, H - 109.5, { font: bold, size: 10, color: hex(stampWord[1]), right: true }); }
  y = H - 164;
  const block = (x, title, lines, width) => {
    text(title, x, y, { font: bold, size: 9, color: MUTED }); let yy = y - 16;
    lines.forEach((l, n) => { for (const part of wrap(l, width, n ? body : bold, n ? 10 : 11)) { text(part, x, yy, n ? {} : { font: bold, size: 11, color: NAVY }); yy -= 14; } });
    return yy;
  };
  const a = block(M, w.billTo, billLines(i.bill_to), 180), b = block(M + 200, w.from, [i.from.name, ...fromLines(i.from)], 170);
  block(M + 392, w.issued, [fullDate(i.issue_date, i.lang)], 124);
  const top = y; y -= 42; block(M + 392, w.due, [fullDate(i.due_date, i.lang)], 124); const c = y - 30; y = top;
  y = Math.min(a, b, c) - 22;

  tableHead();
  for (const x of i.items) {
    const lines = wrap(x.description, 268);
    room(Math.min(lines.length, 6) * 14 + 12, true);
    text(qty(x.qty), COL.qty, y, { right: true }); text(money(x.unit), COL.price, y, { right: true }); text(money(x.amount), COL.amount, y, { font: bold, color: NAVY, right: true });
    for (const l of lines) { if (y < 64) newPage(true); text(l, M + 12, y); y -= 14; }
    page.drawLine({ start: { x: M, y: y + 3 }, end: { x: R, y: y + 3 }, thickness: 0.7, color: LINE }); y -= 13;
  }

  const sums = totals(i, w);
  room(sums.length * 18 + 58); y -= 4;
  for (const [label, value] of sums) { text(label, 356, y); text(value, COL.amount, y, { right: true, font: bold, color: NAVY }); y -= 18; }
  y -= 8;
  round(344, y - 20, R - 344, 32, 10, NAVY);
  text(w.balance, 356, y - 8, { font: head, size: 12, color: WHITE }); text(money(i.status === 'void' ? 0 : i.total - i.paid), COL.amount, y - 8, { font: head, size: 14, color: WHITE, right: true });
  y -= 52;

  const section = (title, content, tinted) => {
    const lines = wrap(content, R - M - 28);
    room(Math.min(lines.length * 14 + 40, 600));
    if (tinted && y - lines.length * 14 - 40 > 40) round(M, y - lines.length * 14 - 14, R - M, lines.length * 14 + 32, 10, TINT);
    text(title, M + 14, y, { font: head, size: 11, color: NAVY }); y -= 17;
    for (const l of lines) { if (y < 60) newPage(); text(l, M + 14, y); y -= 14; }
    y -= 26;
  };
  if (i.from.payment_info && !['paid', 'void'].includes(i.status)) section(w.how, i.from.payment_info, true);
  if (i.notes) section(w.notes, i.notes);

  const pages = pdf.getPages();
  pages.forEach((p, n) => { page = p; text(n === pages.length - 1 ? w.thanks : i.from.name, M, 30, { size: 9, color: MUTED }); text(w.page(n + 1, pages.length), R, 30, { size: 9, color: MUTED, right: true }); });
  pdf.setTitle(`${w.invoice} ${i.number || ''}`.trim()); pdf.setAuthor(i.from.name); pdf.setCreator('De La Mora Portal'); pdf.setProducer('De La Mora Portal'); pdf.setLanguage(i.lang);
  return pdf.save();
}
export async function downloadPdf(i) {
  const word = (WORDS[i.lang] || WORDS.en).invoice;
  save(await buildPdf(i), `${word}-${(i.number || 'draft').replace(/[^\w-]/g, '_')}.pdf`, 'application/pdf');
}
