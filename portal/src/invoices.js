// Invoice arithmetic in whole cents, shared by the API and the monthly schedule.
import { fail, check } from './util.js';

export function cleanInvoice(body) {
  if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 60) fail(400, 'bad_items');
  const items = body.items.map((i) => {
    const description = check.text(i?.description, 300, { required: true, code: 'bad_items' });
    const qty = check.int(i.qty, 1, 9999999, 'bad_items');        // thousandths: 1.5 hours is 1500
    const unit = check.int(i.unit, 0, 100000000, 'bad_items');    // cents
    return { description, qty, unit, amount: Math.round((qty * unit) / 1000) };
  });
  const subtotal = items.reduce((n, i) => n + i.amount, 0);
  const discount = check.int(body.discount ?? 0, 0, subtotal, 'bad_discount');
  const tax_rate = check.int(body.tax_rate ?? 0, 0, 30000, 'bad_tax'); // 7.75% is 7750
  const tax = Math.round(((subtotal - discount) * tax_rate) / 100000);
  const total = subtotal - discount + tax;
  check.int(total, 0, 1000000000, 'bad_items');
  return { items, subtotal, discount, tax_rate, tax, total, notes: check.text(body.notes, 1500) };
}
