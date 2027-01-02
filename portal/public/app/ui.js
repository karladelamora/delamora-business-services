// Small building blocks. Text is always set as text, never as HTML.
import { L } from './lang.js';

export function h(tag, props, ...kids) {
  const [name, ...classes] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (classes.length) el.className = classes.join(' ');
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked' || k === 'disabled') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  add(el, kids);
  return el;
}
export function add(el, kids) { for (const k of [kids].flat(9)) if (k != null && k !== false) el.append(k); return el; }

export function toast(text) {
  document.querySelector('.toast')?.remove();
  const el = h('div.toast', { role: 'status' }, text);
  document.body.append(el);
  setTimeout(() => el.remove(), 4500);
}

let fieldId = 0;
export function field(label, input, hint) {
  input.id ||= 'f' + ++fieldId;
  return h('div.field', null, h('label', { for: input.id }, label), input.wrap || input, hint && h('p.hint', null, hint));
}
export const input = (props) => h('input.input', { type: 'text', ...props });
export const area = (props) => h('textarea.input', props);
export function select(options, value, props) {
  const el = h('select.input', props, Object.entries(options).map(([v, text]) => h('option', { value: v }, text)));
  if (value != null) el.value = value;
  return el;
}
export const tick = (label, props) => { const box = h('input', { type: 'checkbox', ...props }); const el = h('label.check', null, box, h('span', null, label)); el.box = box; return el; };
export function password(props) {
  const el = h('input.input', { type: 'password', required: true, ...props });
  const show = h('button', { type: 'button', onclick: () => { const on = el.type === 'password'; el.type = on ? 'text' : 'password'; show.textContent = on ? L('Hide', 'Ocultar') : L('Show', 'Mostrar'); } }, L('Show', 'Mostrar'));
  el.wrap = h('div.pw', null, el, show);
  return el;
}

// Runs an action from a button: no double clicks, and errors are shown.
export async function busy(button, work, onError = (e) => toast(e.message)) {
  if (button.disabled) return undefined;
  button.disabled = true;
  try { return await work(); } catch (e) {
    if (!e.code) console.error(e);
    onError(e.code ? e : { message: L('Something went wrong. Please try again.', 'Algo salió mal. Intente de nuevo.') });
    return undefined;
  } finally { button.disabled = false; }
}
export function btn(text, style, work, props) {
  const b = h('button.btn.' + style, { type: 'button', ...props }, text);
  b.addEventListener('click', () => busy(b, () => work(b)));
  return b;
}
// A form that shows its error next to the button.
export function form(kids, submitText, onSubmit, { style = 'main', extra, wide } = {}) {
  const error = h('p.note.bad', { role: 'alert', hidden: true });
  const submit = h('button.btn.' + style + (wide ? '.wide' : ''), { type: 'submit' }, submitText);
  const el = h('form.stack', { novalidate: true }, kids, error, h('div.row', null, submit, extra));
  el.addEventListener('submit', (e) => {
    e.preventDefault(); error.hidden = true;
    const bad = el.querySelector(':invalid:not(fieldset)');
    if (bad) { error.textContent = bad.dataset.error || L('Please fill in the highlighted field.', 'Complete el campo marcado.'); error.hidden = false; bad.focus(); return; }
    busy(submit, onSubmit, (err) => { error.textContent = err.message; error.hidden = false; });
  });
  return el;
}
export function dialog(title, build) {
  const d = h('dialog', { 'aria-label': title });
  const close = () => { d.close(); };
  d.addEventListener('close', () => d.remove());
  add(d, [h('h2', null, title), build(close)]);
  document.body.append(d); d.showModal();
  return close;
}
export function confirm(title, text, yes, style = 'danger') {
  return new Promise((done) => {
    let answer = false;
    dialog(title, (close) => [h('p', null, text), h('div.row.gap', null,
      btn(yes, style, () => { answer = true; close(); }), btn(L('Keep it as is', 'Dejar como está'), 'soft', close))]);
    document.querySelector('dialog:last-of-type').addEventListener('close', () => done(answer));
  });
}
export const copyBox = (text) => h('div.row', null, h('code.secret.grow', null, text),
  btn(L('Copy', 'Copiar'), 'soft.sm', async () => { await navigator.clipboard.writeText(text); toast(L('Copied', 'Copiado')); }));
export function save(data, name, type) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = h('a', { href: url, download: name }); document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
export function tabs(items, current, pick) {
  return h('div.tabs', { role: 'group' }, Object.entries(items).map(([k, text]) => h('button', { type: 'button', 'aria-pressed': String(k === current), onclick: () => pick(k) }, text)));
}
// columns: [label, (row) => content, class]
export function table(columns, rows, go) {
  return h('table.table', null,
    h('thead', null, h('tr', null, columns.map(([label, , cls]) => h('th', { class: cls, scope: 'col' }, label)))),
    h('tbody', null, rows.map((r) => h('tr', go ? { 'data-go': true, onclick: (e) => { if (!e.target.closest('a,button')) go(r); } } : null,
      columns.map(([label, cell, cls]) => h('td', { class: cls, 'data-l': label }, cell(r)))))));
}
const P = {
  bell: 'M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0', user: 'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8', menu: 'M3 6h18M3 12h18M3 18h18',
};
export function icon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [k, v] of Object.entries({ width: 22, height: 22, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) s.setAttribute(k, v);
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', P[name]); s.append(p);
  return s;
}
