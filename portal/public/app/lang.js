// English and Spanish side by side: L('English', 'Español').
const KEY = 'dlm-lang';
let lang = 'en';
try { lang = localStorage.getItem(KEY) || (navigator.language?.startsWith('es') ? 'es' : 'en'); } catch { /* storage blocked */ }
document.documentElement.lang = lang;
export const getLang = () => lang;
export const L = (en, es) => (lang === 'es' ? es : en);
export function setLang(v) {
  lang = v === 'es' ? 'es' : 'en';
  document.documentElement.lang = lang;
  try { localStorage.setItem(KEY, lang); } catch { /* storage blocked */ }
}
const loc = () => (lang === 'es' ? 'es-US' : 'en-US');
const local = (v) => new Date(v.length > 10 ? v : v + 'T12:00');
export const date = (v) => (v ? local(v).toLocaleDateString(loc(), { month: 'short', day: 'numeric', year: 'numeric' }) : '');
export const dateTime = (v) => (v ? local(v).toLocaleString(loc(), { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
export const stamp = (s) => (s ? new Date(s * 1000).toLocaleDateString(loc(), { month: 'short', day: 'numeric', year: 'numeric' }) : '');
export const stampTime = (s) => (s ? new Date(s * 1000).toLocaleString(loc(), { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
export const month = (p) => { if (!p) return ''; const s = local(p + '-01').toLocaleDateString(loc(), { month: 'long', year: 'numeric' }); return s[0].toUpperCase() + s.slice(1); };
export const money = (c) => (c / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
export const fileSize = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB');
export function today(add = 0) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date());
  const d = new Date(p + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + add);
  return d.toISOString().slice(0, 10);
}
export const CATEGORIES = () => ({
  bank_statement: L('Bank statements', 'Estados de cuenta bancarios'), credit_card: L('Credit card statements', 'Estados de tarjetas de crédito'),
  receipts: L('Receipts', 'Recibos'), sales: L('Sales reports', 'Reportes de ventas'), payroll: L('Payroll reports', 'Reportes de nómina'),
  bills: L('Bills and vendor invoices', 'Facturas de proveedores'), inventory: L('Inventory counts', 'Conteos de inventario'), loan: L('Loan statements', 'Estados de préstamos'),
  tax: L('Tax documents', 'Documentos de impuestos'), report: L('Financial reports', 'Reportes financieros'), agreement: L('Agreements', 'Contratos'), other: L('Other', 'Otro'),
});
