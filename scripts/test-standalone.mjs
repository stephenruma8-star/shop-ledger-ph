// Standalone store test: loads src/mobile-standalone/store.js in a vm
// sandbox, drives it with the node:sqlite driver, and asserts every
// feature end to end (sales math, returns prorate, loyalty, voids,
// payments, expenses, petty cash, suppliers/PO, reports, photos, CSV).
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { makeNodeDriver } from '../src/mobile-standalone/driver-node.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(resolve(root, 'src', 'mobile-standalone', 'store.js'), 'utf8');
const sandbox = { console };
vm.createContext(sandbox);
vm.runInContext(src + '\nthis.__api = { localApi, initStore, setStoreDriver, setPrinterFn };', sandbox);
const { localApi, initStore } = sandbox.__api;

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; }
  else { fail++; console.error('FAIL - ' + name); }
}
async function throws(status, fn, name) {
  try { await fn(); fail++; console.error('FAIL (no throw) - ' + name); }
  catch (e) { ok(e && e.status === status, name + ' [got ' + (e && e.status) + ']'); }
}
async function throwsJson(status, fn, name) {
  try { await fn(); fail++; console.error('FAIL (no throw) - ' + name); }
  catch (e) { ok(e && e.status === status && e.json && e.json.success === false, name); }
}

const driver = makeNodeDriver();
await initStore(driver);
const A = (m, p, b, over) => localApi(over || m, p, b);

// settings
const s0 = await A('GET', '/api/settings');
ok(s0.shopName === 'My Sari-Sari Store' && s0.currency === '₱', 'settings defaults');
await A('POST', '/api/settings', { key: 'shopName', value: 'Tindahan' }, 'PUT');
ok((await A('GET', '/api/settings')).shopName === 'Tindahan', 'settings edit');
await throws(400, () => A('POST', '/api/settings', { key: 'smsApiKey', value: 'x' }, 'PUT'), 'settings allowlist');

// clients
await throws(400, () => A('POST', '/api/clients', { name: '' }), 'client name required');
const c1 = await A('POST', '/api/clients', { name: 'Maria', phone: '0917', address: 'St', dueDate: '2026-12-31', isSC: true });
ok(c1.success && c1.id, 'client add');
const c2 = await A('POST', '/api/clients', { name: 'Walk Client' });
const all = await A('GET', '/api/clients');
ok(Array.isArray(all) && all.length === 2 && all[0].balance === 0, 'clients list raw array');
await A('POST', '/api/clients/' + c1.id, { name: 'Maria C', phone: '0918' }, 'PUT');
await throws(404, () => A('POST', '/api/clients/9999', { name: 'X' }, 'PUT'), 'client edit 404');
const balC = await A('POST', '/api/clients', { name: 'Balance Edit', balance: 50 });
ok(balC.success && balC.id, 'balance-edit client add');
await A('POST', '/api/clients/' + balC.id, { name: 'Balance Edit', phone: '', address: '', dueDate: '', balance: 175.25 }, 'PUT');
let balH = await A('GET', '/api/clients/' + balC.id + '/history');
ok(balH.client.balance === 175.25, 'client edit updates balance');
await A('POST', '/api/clients/' + balC.id, { name: 'Balance Edit', balance: 0 }, 'PUT');
ok((await A('POST', '/api/clients/' + balC.id, {}, 'DELETE')).success, 'balance-edited client cleanup');
const h0 = await A('GET', '/api/clients/' + c1.id + '/history');
ok(h0.client && h0.client.name === 'Maria C' && h0.sales.length === 0, 'history empty');

// inventory
const it1 = await A('POST', '/api/inventory', { name: 'Rice', sellPrice: 50, costPrice: 40, stock: 100, sku: 'R1', barcode: 'B1', variants: [{ name: '1kg', stock: 60 }, { name: '5kg', stock: 40 }] });
ok(it1.success, 'inventory add variants (stock=100)');
await throws(400, () => A('POST', '/api/inventory', { name: 'rice', sellPrice: 1 }), 'dup name rejected');
await throws(400, () => A('POST', '/api/inventory', { name: 'Other', sku: 'r1' }), 'dup sku rejected');
const it2 = await A('POST', '/api/inventory', { name: 'Oil', sellPrice: 30, stock: 50 });
const inv = await A('GET', '/api/inventory');
ok(inv.length === 2 && inv[0].name === 'Oil' && inv[0].hasImage === false && inv[1].variants.length === 2, 'inventory compact sorted');
const adj = await A('POST', '/api/inventory/adjust', { id: it2.id, stock: 45 });
ok(adj.success && adj.before === 50 && adj.stock === 45, 'stocktake adjust');
const val = await A('GET', '/api/inventory/valuation');
ok(val.units === 145 && val.costValue === 40 * 100 && val.retailValue === 50 * 100 + 30 * 45, 'valuation');
await throws(400, () => A('POST', '/api/inventory/' + it2.id + '/photo', { image: 'nope' }), 'photo validation');
const photo = 'data:image/jpeg;base64,' + 'A'.repeat(1000);
await A('POST', '/api/inventory/' + it2.id + '/photo', { image: photo });
const imgs = await A('GET', '/api/inventory/images?ids=' + it2.id + ',' + it1.id);
ok(imgs[it2.id] === photo && imgs[it1.id] === null, 'images map');
const alerts = await A('GET', '/api/alerts');
ok(alerts.outCount === 0 && alerts.lowCount === 0, 'alerts empty');

// quick presets
const q1 = await A('POST', '/api/quick-items', { name: 'Rice 1kg', price: 50 });
ok((await A('GET', '/api/quick-items')).length === 1, 'quick add/list');
await A('POST', '/api/quick-items/' + q1.id, {}, 'DELETE');
ok((await A('GET', '/api/quick-items')).length === 0, 'quick delete');

// sale: 2 Rice @50 + 3 Oil @30 intRate 10 (Oil backdated 30 days so the
// monthly rate applies in full, desktop-style), discount 5, GCash (credit)
const _p2 = (n) => String(n).padStart(2, '0');
const _nowD = new Date();
const _backD = new Date(_nowD.getFullYear(), _nowD.getMonth(), _nowD.getDate() - 30);
const monthAgo = _backD.getFullYear() + '-' + _p2(_backD.getMonth() + 1) + '-' + _p2(_backD.getDate());
const sale = await A('POST', '/api/sales', {
  clientId: c1.id,
  items: [
    { description: 'Rice', qty: 2, unitCost: 50, intRate: 0, invId: it1.id },
    { description: 'Oil', qty: 3, unitCost: 30, intRate: 10, invId: it2.id, date: monthAgo }
  ],
  paymentMethod: 'GCash', discount: 5
});
ok(sale.success && sale.invoiceNo === 'INV-00001', 'sale invoice');
const det = await A('GET', '/api/transactions/INV-00001');
ok(det.subtotal === 190 && det.totalInterest === 9 && det.grandTotal === 194 && det.status === 'pending', 'sale math');
ok(det.items[1].amount === 99, 'line amount with interest');
const invAfter = await A('GET', '/api/inventory');
ok(invAfter.find(i => i.name === 'Rice').stock === 98, 'stock decremented');
const h1 = await A('GET', '/api/clients/' + c1.id + '/history');
ok(h1.client.balance === 194 && h1.client.loyaltyPoints === 194 && h1.sales.length === 1, 'balance + loyalty + history');
ok(h1.sales[0].items.length === 2 && h1.sales[0].items[1].description === 'Oil', 'history includes purchased items');
// cash sale with same-day rated item: accrues rate/30 (desktop parity)
const cs = await A('POST', '/api/sales', { items: [{ description: 'Oil', qty: 1, unitCost: 30, intRate: 10, invId: it2.id }], paymentMethod: 'Cash' });
ok(cs.invoiceNo === 'INV-00002', 'cash sale invoice');
const csDet = await A('GET', '/api/transactions/INV-00002');
ok(Math.abs(csDet.totalInterest - 0.1) < 1e-9 && Math.abs(csDet.grandTotal - 30.1) < 1e-9, 'same-day interest prorated');
ok((await A('GET', '/api/clients/' + c1.id + '/history')).client.balance === 194, 'cash sale adds no balance');
await throws(400, () => A('POST', '/api/sales', { items: [] }), 'sale needs items');
const txns = await A('GET', '/api/transactions?limit=100');
const cashTx = txns.find(t => t.invoiceNo === 'INV-00002');
ok(txns.length === 2 && cashTx && cashTx.items === 1, 'transactions list');

// payments
await A('POST', '/api/payments', { clientId: c1.id, amount: 100 });
let h2 = await A('GET', '/api/clients/' + c1.id + '/history');
ok(h2.client.balance === 94 && h2.payments.length === 1 && h2.payments[0].type === 'Partial', 'payment partial');
await A('POST', '/api/payments/' + h2.payments[0].id, { amount: 120, date: '2026-01-02' }, 'PUT');
h2 = await A('GET', '/api/clients/' + c1.id + '/history');
ok(h2.client.balance === 74, 'payment edit rebalances');
ok(h2.payments[0].date === '2026-01-02', 'payment edit can change the date');
await A('POST', '/api/payments/' + h2.payments[0].id, {}, 'DELETE');
h2 = await A('GET', '/api/clients/' + c1.id + '/history');
ok(h2.client.balance === 194 && h2.payments.length === 0, 'payment delete refunds balance');
// overpay becomes a credit (negative balance) and delete reverses exactly
await A('POST', '/api/payments', { clientId: c1.id, amount: 500 });
h2 = await A('GET', '/api/clients/' + c1.id + '/history');
ok(h2.client.balance === -306 && h2.payments.length === 1, 'overpay becomes a 306 credit');
await A('POST', '/api/payments/' + h2.payments[0].id, {}, 'DELETE');
h2 = await A('GET', '/api/clients/' + c1.id + '/history');
ok(h2.client.balance === 194 && h2.payments.length === 0, 'overpay delete reverses exactly');

// returns: partial 1 Rice from INV-00001 (unit 50, origSub 199, discount 5)
const ret = await A('POST', '/api/returns', { invoiceNo: 'INV-00001', items: [{ invId: it1.id, description: 'Rice', qty: 1 }] });
ok(ret.success && ret.invoiceNo === 'INV-00003', 'partial return invoice');
const retDet = await A('GET', '/api/transactions/' + ret.invoiceNo);
const expectSub = 50, expectDisc = 5 * (50 / 199);
ok(Math.abs(retDet.subtotal - (-expectSub)) < 1e-9 && Math.abs(retDet.grandTotal - (-(expectSub - expectDisc))) < 1e-9 && retDet.status === 'return', 'return prorate math');
ok((await A('GET', '/api/inventory')).find(i => i.name === 'Rice').stock === 99, 'return restocks');
ok((await A('GET', '/api/clients/' + c1.id + '/history')).client.balance < 194, 'return reduces credit');
await throws(400, () => A('POST', '/api/returns', { invoiceNo: 'INV-00001', items: [{ invId: it1.id, description: 'Rice', qty: 99 }] }), 'return over-qty rejected');

// void cash sale INV-00002 (1 Oil)
await A('POST', '/api/void', { invoiceNo: 'INV-00002' });
ok((await A('GET', '/api/transactions/INV-00002')).status === 'voided', 'void marks');
ok((await A('GET', '/api/inventory')).find(i => i.name === 'Oil').stock === 42, 'void restocks');
await throws(404, () => A('POST', '/api/void', { invoiceNo: 'INV-00002' }), 'double void rejected');

// expenses + petty
await A('POST', '/api/expenses', { description: 'Rent', amount: 5000, category: 'Rent', payee: 'LL' });
ok((await A('GET', '/api/expenses')).length === 1, 'expense add');
const e1 = (await A('GET', '/api/expenses'))[0];
await A('POST', '/api/expenses/' + e1.id, { description: 'Rent!', amount: 4500, category: 'Rent' }, 'PUT');
await A('POST', '/api/expenses/' + e1.id, {}, 'DELETE');
ok((await A('GET', '/api/expenses')).length === 0, 'expense edit/delete');
const p1 = await A('POST', '/api/petty-cash', { amount: 1000 });
ok(p1.balance === 1000, 'petty top-up');
await throwsJson(400, () => A('POST', '/api/petty-cash', { amount: 1500, dir: 'withdraw' }), 'petty insufficient');
await A('POST', '/api/petty-cash', { amount: 200, dir: 'withdraw' });
ok((await A('GET', '/api/petty-cash')).balance === 800, 'petty withdraw');

// suppliers + PO
const sup = await A('POST', '/api/suppliers', { name: 'Acme', contact: 'C' });
const po = await A('POST', '/api/purchase-orders', { supplierId: sup.id, items: [{ invId: it2.id, name: 'Oil', price: 20, qty: 10 }] });
ok(po.poNo === 'PO-00001', 'PO number');
const poId = (await A('GET', '/api/purchase-orders')).find(p => p.poNo === 'PO-00001').id;
const rec = await A('POST', '/api/purchase-orders/' + poId + '/receive', {});
ok(rec.poNo === 'PO-00001', 'PO receive');
ok((await A('GET', '/api/inventory')).find(i => i.name === 'Oil').stock === 52, 'PO receive adds stock');
await throwsJson(400, async () => A('POST', '/api/purchase-orders/' + poId + '/receive', {}), 'double receive rejected');
await A('POST', '/api/supplier-payments', { supplierId: sup.id, amount: 100, paymentMethod: 'GCash' });
const supDet = await A('GET', '/api/suppliers/' + sup.id + '/payments');
  ok(supDet.purchased === 200 && supDet.paid === 100 && supDet.owed === 100, 'supplier balances');
  await throws(400, () => A('POST', '/api/purchase-orders', { supplierId: sup.id, items: [{ name: 'Bad', price: 5, qty: -2 }] }), 'negative PO qty rejected');
  await throws(400, () => A('POST', '/api/purchase-orders', { supplierId: sup.id, items: [{ name: 'Bad', price: -5, qty: 2 }] }), 'negative PO price rejected');
  // pending POs are not debt yet: list owed matches the received-only detail
  const poPend = await A('POST', '/api/purchase-orders', { supplierId: sup.id, items: [{ name: 'Later', price: 50, qty: 4 }] });
  ok((await A('GET', '/api/suppliers')).find(s => s.id === sup.id).owed === 100, 'pending PO excluded from list owed');
  const supEdit = await A('POST', '/api/suppliers/' + sup.id, { name: 'Acme Prime', contact: '0917', email: 'a@b.c', address: 'Manila' }, 'PUT');
  ok(supEdit.success, 'supplier edit');
  const supAfter = (await A('GET', '/api/suppliers')).find(s => s.id === sup.id);
  ok(supAfter.name === 'Acme Prime' && supAfter.contact === '0917' && supAfter.email === 'a@b.c' && supAfter.address === 'Manila', 'supplier edit fields persisted');
  await throws(400, () => A('POST', '/api/suppliers/' + sup.id, { name: '' }, 'PUT'), 'supplier edit requires name');
  await throws(404, () => A('POST', '/api/suppliers/999999', { name: 'Ghost' }, 'PUT'), 'supplier edit 404');
  await A('POST', '/api/purchase-orders/' + (await A('GET', '/api/purchase-orders')).find(p => p.poNo === poPend.poNo).id, {}, 'DELETE');

// loyalty redeem (Maria has 194 pts from the ₱194 sale)
const red = await A('POST', '/api/clients/' + c1.id + '/redeem', {});
ok(red.points === 100 && red.discount === 1 && red.remaining === 94, 'loyalty redeem');
await throwsJson(400, () => A('POST', '/api/clients/' + c2.id + '/redeem', {}), 'redeem needs 100pts');

// stats / reports / audit / version / csv / sms
const stats = await A('GET', '/api/stats');
ok(stats.todaySales > 0 && stats.totalUtang > 0 && stats.recent.length > 0, 'stats');
const rep = await A('GET', '/api/reports');
ok(rep.month && rep.week.length === 7 && rep.topItems.length > 0, 'reports');
const csv = await A('GET', '/api/reports/export.csv?month=' + rep.monthStr);
ok(csv.success && csv.csv.charCodeAt(0) === 0xFEFF && csv.csv.includes('EXPENSES'), 'csv bom+sections');
ok((await A('GET', '/api/audit?limit=100')).length > 10, 'audit trail');
const v1 = await A('GET', '/api/version');
await A('POST', '/api/expenses', { description: 'X', amount: 1 });
ok((await A('GET', '/api/version')).v === v1.v + 1, 'version bumps on mutation');
const sms = await A('POST', '/api/sms-reminders', {});
ok(sms.success && sms.total >= 1 && sms.texts.length >= 1 && sms.texts[0].text.includes('₱'), 'sms reminder texts');

// print: no printer -> 502 shape; stub printer -> success
await throwsJson(502, () => A('POST', '/api/print-thermal', { transactionId: 'INV-00001' }), 'print without printer');
let printedLines = null;
sandbox.__api.setPrinterFn(async (lines) => { printedLines = lines; return { success: true }; });
ok((await A('POST', '/api/print-thermal', { transactionId: 'INV-00001' })).success, 'print with stub');
ok(printedLines.some(l => l && l.text === 'OFFICIAL RECEIPT'), 'receipt body built');
await A('POST', '/api/settings', { key: 'receiptHeaderText', value: 'Brgy Hall St' }, 'PUT');
await A('POST', '/api/print-thermal', { transactionId: 'INV-00001' });
ok(printedLines[0].text === 'Brgy Hall St', 'receipt header prints first when set');

// deletes with safety rules
await throws(400, () => A('POST', '/api/inventory/' + it1.id, {}, 'DELETE'), 'delete item with sales history blocked');
const tmp = await A('POST', '/api/inventory', { name: 'Temp Item', sellPrice: 5, stock: 3 });
await A('POST', '/api/quick-items', { name: 'Temp preset', price: 5, invId: tmp.id });
ok((await A('POST', '/api/inventory/' + tmp.id, {}, 'DELETE')).success, 'delete unused item');
ok((await A('GET', '/api/quick-items')).length === 0, 'delete cascades to presets');
await throws(404, () => A('POST', '/api/inventory/9999', {}, 'DELETE'), 'delete item 404');
await throws(400, () => A('POST', '/api/clients/' + c1.id, {}, 'DELETE'), 'delete client with balance blocked');
const tmpC = await A('POST', '/api/clients', { name: 'Temp Client' });
ok((await A('POST', '/api/clients/' + tmpC.id, {}, 'DELETE')).success, 'delete clean client');
const histC = await A('POST', '/api/clients', { name: 'Hist Client' });
await A('POST', '/api/payments', { clientId: histC.id, amount: 50 });
ok((await A('GET', '/api/clients/' + histC.id + '/history')).client.balance === -50, 'payment on zero balance becomes a 50 credit');
await throws(400, () => A('POST', '/api/clients/' + histC.id, {}, 'DELETE'), 'delete client with payment history blocked');
const poId2 = (await A('POST', '/api/purchase-orders', { supplierId: sup.id, items: [{ name: 'X', price: 1, qty: 1 }] }));
ok((await A('POST', '/api/purchase-orders/' + (await A('GET', '/api/purchase-orders')).find(p => p.poNo === poId2.poNo).id, {}, 'DELETE')).success, 'cancel pending PO');
await throws(400, () => A('POST', '/api/purchase-orders/' + poId, {}, 'DELETE'), 'delete received PO blocked');

// backup export/import round-trip
const exp = await A('GET', '/api/backup/export');
ok(exp.success && exp.backup.app === 'shop-ledger-standalone' && exp.backup.tables.clients.length >= 3, 'backup export');
const expJson = JSON.stringify(exp.backup);
await A('POST', '/api/clients', { name: 'After Backup' });
const imp = await A('POST', '/api/backup/import', { backup: JSON.parse(expJson) });
ok(imp.success && imp.counts.clients === exp.backup.tables.clients.length, 'backup import restores counts');
ok(!(await A('GET', '/api/clients')).some(c => c.name === 'After Backup'), 'import wipes newer rows');
await throws(400, () => A('POST', '/api/backup/import', { backup: { app: 'nope' } }), 'import rejects foreign backup');
await throws(400, () => A('POST', '/api/backup/import', { backup: { app: 'shop-ledger-standalone', tables: { clients: 'oops' } } }), 'import rejects corrupt tables');

// payment reference numbers
await A('POST', '/api/payments', { clientId: histC.id, amount: 25, referenceNo: 'GCash 123456' });
const hpays = (await A('GET', '/api/clients/' + histC.id + '/history')).payments;
ok(hpays.some(p => p.referenceNo === 'GCash 123456'), 'payment ref saved + returned');
const pref = hpays.find(p => p.referenceNo === 'GCash 123456');
await A('POST', '/api/payments/' + pref.id, { amount: 25, referenceNo: 'GCash 999' }, 'PUT');
ok((await A('GET', '/api/clients/' + histC.id + '/history')).payments.some(p => p.referenceNo === 'GCash 999'), 'payment ref editable');

// PO edit (pending only)
const poEdit = await A('POST', '/api/purchase-orders', { supplierId: sup.id, items: [{ name: 'Sugar', price: 10, qty: 5 }] });
const poEditId = (await A('GET', '/api/purchase-orders')).find(p => p.poNo === poEdit.poNo).id;
const poUpd = await A('POST', '/api/purchase-orders/' + poEditId, { items: [{ name: 'Sugar', price: 12, qty: 5 }] }, 'PUT');
ok(poUpd.poNo === poEdit.poNo, 'PO edit keeps number');
  ok((await A('GET', '/api/purchase-orders')).find(p => p.poNo === poEdit.poNo).total === 60, 'PO edit recomputes total');
  await throws(400, () => A('POST', '/api/purchase-orders/' + poEditId, { items: [{ name: 'Sugar', price: 12, qty: -1 }] }, 'PUT'), 'PO edit negative qty rejected');
await throws(400, () => A('POST', '/api/purchase-orders/' + poId, {}, 'PUT'), 'edit received PO blocked');

// expiring alerts
await A('POST', '/api/inventory/' + it2.id, { name: 'Oil', sellPrice: 30, stock: 52, expiryDate: '2026-10-20' }, 'PUT');
const alerts2 = await A('GET', '/api/alerts');
ok(Array.isArray(alerts2.expiring) && alerts2.expiring.some(e => e.id === it2.id) && alerts2.expiringCount >= 1, 'expiring list');

// bulk import (balances allowed, bad rows skipped)
const imp1 = await A('POST', '/api/clients/import', { clients: [
  { name: 'Imp One', phone: '0911', address: 'A', balance: 250.5 },
  { name: '', phone: 'x' },
  { name: 'Imp Two', balance: 'not-a-number' }
] });
ok(imp1.added === 2 && imp1.skipped === 1, 'bulk import counts');
ok((await A('GET', '/api/clients')).some(c => c.name === 'Imp One' && c.balance === 250.5), 'imported balance kept');
await throws(400, () => A('POST', '/api/clients/import', { clients: [] }), 'import rejects empty');
await throws(400, () => A('POST', '/api/clients/import', {}), 'import rejects missing');

// per-client rate attached to list
ok((await A('GET', '/api/clients')).find(c => c.id === c1.id).lastRate === 10, 'lastRate from rated sale');

// daily interest: first run stamps, rated debtor accrues over backdated days
const intFirst = await A('POST', '/api/interest/apply', {});
ok(intFirst.applied === 0 && intFirst.stamped === true, 'first interest run stamps date');
ok((await A('POST', '/api/interest/apply', {})).applied === 0, 'same-day rerun applies nothing');
const intC = await A('POST', '/api/clients', { name: 'Interest Client' });
await A('POST', '/api/sales', {
  clientId: intC.id,
  items: [{ description: 'Oil', qty: 2, unitCost: 30, intRate: 10, invId: it2.id, date: monthAgo }],
  paymentMethod: 'GCash'
}); // balance 66 (60 + 6 interest over 30 backdated days), rate 10
{
  const exp0 = await A('GET', '/api/backup/export');
  const bk = JSON.parse(JSON.stringify(exp0.backup));
  const past = new Date(Date.now() - 4 * 86400000);
  const pastStr = past.getFullYear() + '-' + String(past.getMonth() + 1).padStart(2, '0') + '-' + String(past.getDate()).padStart(2, '0');
  const row = bk.tables.settings.find(r => r.key === 'lastInterestDate');
  if (row) row.value = pastStr;
  else bk.tables.settings.push({ key: 'lastInterestDate', value: pastStr });
  await A('POST', '/api/backup/import', { backup: bk });
}
const intRun = await A('POST', '/api/interest/apply', {});
const intAfter = (await A('GET', '/api/clients/' + intC.id + '/history')).client;
ok(intRun.applied >= 1 && intRun.days === 4, 'interest accrues over ' + intRun.days + ' days, ' + intRun.applied + ' client(s)');
ok(Math.abs(intAfter.balance - (66 + Math.round(66 * 0.10 * (4 / 30) * 100) / 100)) < 1e-9, 'interest math matches desktop formula');

// void/return reasons stored + returned
const rvSale = await A('POST', '/api/sales', { items: [{ description: 'Oil', qty: 1, unitCost: 30, invId: it2.id }], paymentMethod: 'Cash' });
await A('POST', '/api/void', { invoiceNo: rvSale.invoiceNo, reason: 'double entry' });
ok((await A('GET', '/api/transactions/' + rvSale.invoiceNo)).voidReason === 'double entry', 'void reason stored');
const ret2 = await A('POST', '/api/returns', { invoiceNo: 'INV-00001', reason: 'changed mind' });
ok((await A('GET', '/api/transactions/' + ret2.invoiceNo)).returnReason === 'changed mind', 'return reason stored');

// CSV exports
const payCsv = await A('GET', '/api/payments/export.csv');
ok(payCsv.success && payCsv.csv.includes('Reference') && payCsv.csv.includes('GCash 999'), 'payments CSV');
const invCsv = await A('GET', '/api/inventory/export.csv');
ok(invCsv.success && invCsv.csv.includes('Cost Price') && invCsv.csv.includes('Rice'), 'inventory CSV');

// settings fields round-trip
await A('POST', '/api/settings', { key: 'receiptHeaderText', value: 'Brgy 123' }, 'PUT');
await A('POST', '/api/settings', { key: 'vatRate', value: '12' }, 'PUT');
await A('POST', '/api/settings', { key: 'thermalPort', value: '9101' }, 'PUT');
await A('POST', '/api/settings', { key: 'pointsPerPeso', value: '2' }, 'PUT');
const sAfter = await A('GET', '/api/settings');
ok(sAfter.receiptHeaderText === 'Brgy 123' && sAfter.vatRate === 12 && sAfter.thermalPort === '9101' && sAfter.pointsPerPeso === 2, 'settings fields');

// migration: a 4.0/4.1 ledger whose payments table lacks referenceNo
{
  const { makeNodeDriver: mk } = await import('../src/mobile-standalone/driver-node.mjs');
  const old = mk();
  await old.exec('CREATE TABLE payments (id INTEGER PRIMARY KEY AUTOINCREMENT, clientId INTEGER, amount REAL DEFAULT 0, date TEXT, type TEXT, notes TEXT, createdAt TEXT)');
  await old.exec('CREATE TABLE settings (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT UNIQUE NOT NULL, value TEXT)');
  const vm2 = (await import('node:vm')).default;
  const sb2 = { console };
  vm2.createContext(sb2);
  const fs2 = (await import('node:fs')).default;
  vm2.runInContext(fs2.readFileSync('src/mobile-standalone/store.js', 'utf8') + '\nthis.__m = { localApi, initStore };', sb2);
  await sb2.__m.initStore(old);
  const cols = await old.all('PRAGMA table_info(payments)', []);
  ok(cols.some(c => c.name === 'referenceNo'), 'migration adds referenceNo');
  const r2 = await sb2.__m.localApi('POST', '/api/payments', { amount: 10, referenceNo: 'X1' });
  ok(r2.success, 'payments work after migration');
}

// void/return state machine: voided sales can't be returned, live returns void backward
const stC = await A('POST', '/api/clients', { name: 'State Client' });
const stSale = await A('POST', '/api/sales', {
  clientId: stC.id,
  items: [{ description: 'Oil', qty: 2, unitCost: 30, invId: it2.id }],
  paymentMethod: 'GCash'
}); // balance 66 (60 + 6)
await A('POST', '/api/void', { invoiceNo: stSale.invoiceNo });
ok((await A('GET', '/api/clients/' + stC.id + '/history')).client.balance === 0, 'void reverses credit balance');
await throws(400, () => A('POST', '/api/returns', { invoiceNo: stSale.invoiceNo }), 'return of voided sale rejected');
const stSale2 = await A('POST', '/api/sales', {
  clientId: stC.id,
  items: [{ description: 'Oil', qty: 2, unitCost: 30, invId: it2.id }],
  paymentMethod: 'GCash'
});
const stRet = await A('POST', '/api/returns', { invoiceNo: stSale2.invoiceNo, items: [{ invId: it2.id, description: 'Oil', qty: 1 }] });
const oilBefore = (await A('GET', '/api/inventory')).find(i => i.name === 'Oil').stock;
const balBefore = (await A('GET', '/api/clients/' + stC.id + '/history')).client.balance;
await A('POST', '/api/void', { invoiceNo: stRet.invoiceNo });
const oilAfter = (await A('GET', '/api/inventory')).find(i => i.name === 'Oil').stock;
const balAfter = (await A('GET', '/api/clients/' + stC.id + '/history')).client.balance;
ok(oilAfter === oilBefore - 1, 'void-of-return un-restocks the line');
ok(Math.abs(balAfter - (balBefore + Math.abs((await A('GET', '/api/transactions/' + stRet.invoiceNo)).grandTotal))) < 1e-9, 'void-of-return un-refunds the balance');
ok((await A('GET', '/api/transactions/' + stRet.invoiceNo)).status === 'voided', 'return marked voided');
await throws(404, () => A('POST', '/api/void', { invoiceNo: stRet.invoiceNo }), 'double void rejected');

// supplier delete rules
const supTmp = await A('POST', '/api/suppliers', { name: 'Temp Supplier' });
ok((await A('POST', '/api/suppliers/' + supTmp.id, {}, 'DELETE')).success, 'delete clean supplier');
await throws(400, () => A('POST', '/api/suppliers/' + sup.id, {}, 'DELETE'), 'delete supplier with orders blocked');

// strict qty validation
await throws(400, () => A('POST', '/api/sales', { items: [{ description: 'X', qty: 0, unitCost: 5 }] }), 'zero qty rejected');
await throws(400, () => A('POST', '/api/sales', { items: [{ description: 'X', qty: -2, unitCost: 5 }] }), 'negative qty rejected');

// launch-bug regression: initStore given an UNRESOLVED async driver (what
// the real boot passed on device) must still end up usable
{
  const { makeNodeDriver: mk2 } = await import('../src/mobile-standalone/driver-node.mjs');
  const vm3 = (await import('node:vm')).default;
  const sb3 = { console };
  vm3.createContext(sb3);
  const fs3 = (await import('node:fs')).default;
  vm3.runInContext(fs3.readFileSync('src/mobile-standalone/store.js', 'utf8') + '\nthis.__r = { localApi, initStore };', sb3);
  await sb3.__r.initStore(Promise.resolve(mk2())); // bare promise, like the old boot call
  const cc = await sb3.__r.localApi('POST', '/api/clients', { name: 'Promise Driver Client' });
  ok(cc.success && cc.id, 'unawaited async driver still works after init');
}

// parallel sales must mint distinct invoice numbers (mutex check)
  const before = (await A('GET', '/api/transactions?limit=500')).length;
  const results = await Promise.all([1, 2, 3, 4, 5].map(() =>
    A('POST', '/api/sales', { items: [{ description: 'Oil', qty: 1, unitCost: 30, invId: it2.id }], paymentMethod: 'Cash' })
  ));
  const nos = results.map(r => r.invoiceNo);
  ok(new Set(nos).size === 5 && nos.every(n => /^INV-\d{5}$/.test(n)), 'parallel sales get unique invoice numbers');
  ok((await A('GET', '/api/transactions?limit=500')).length === before + 5, 'all parallel sales persisted');

// hostile names must not break lists or detail renders
const evil = await A('POST', '/api/clients', { name: '"><img src=x onerror=alert(1)>', phone: '1' });
{
  const all = await A('GET', '/api/clients');
  ok(all.some(c => c.id === evil.id), 'hostile name stored');
  const h = await A('GET', '/api/clients/' + evil.id + '/history');
  ok(h.client.name.includes('<img'), 'name round-trips raw in API (views escape it)');
}
const evilItem = await A('POST', '/api/inventory', { name: "O'Brien \"Special\" <b>", sellPrice: 9, stock: 5 });
ok((await A('GET', '/api/inventory')).some(i => i.id === evilItem.id), 'quoted name stored');

// full return twice: second must refuse, not corrupt
const frSale = await A('POST', '/api/sales', { items: [{ description: 'Oil', qty: 1, unitCost: 30, invId: it2.id }], paymentMethod: 'Cash' });
const fr1 = await A('POST', '/api/returns', { invoiceNo: frSale.invoiceNo });
ok(fr1.success, 'full return succeeds');
await throws(400, () => A('POST', '/api/returns', { invoiceNo: frSale.invoiceNo }), 'second full return refused');

// oversell is allowed but tracked (matches desktop): stock may go negative
const osItem = await A('POST', '/api/inventory', { name: 'Oversell Item', sellPrice: 5, stock: 1 });
await A('POST', '/api/sales', { items: [{ description: 'Oversell Item', qty: 3, unitCost: 5, invId: osItem.id }], paymentMethod: 'Cash' });
ok((await A('GET', '/api/inventory')).find(i => i.id === osItem.id).stock === -2, 'oversell tracked as negative stock');

// per-line rates + variant lines (rated line backdated 30 days = full month)
const vrSale = await A('POST', '/api/sales', { items: [
  { description: 'Rice', qty: 1, unitCost: 50, intRate: 0, invId: it1.id },
  { description: 'Rice', qty: 1, unitCost: 50, intRate: 20, invId: it1.id, variantName: '1kg', date: monthAgo }
], paymentMethod: 'Cash' });
const vrDet = await A('GET', '/api/transactions/' + vrSale.invoiceNo);
ok(vrDet.subtotal === 100 && vrDet.totalInterest === 10 && vrDet.grandTotal === 110, 'per-line interest totals');
ok(vrDet.items[1].variantName === '1kg', 'variant name stored on line');
const vItem = await A('POST', '/api/inventory', { name: 'Var Item', sellPrice: 10, stock: 0, variants: [{ name: 'S', stock: 7 }, { name: 'L', stock: 5 }] });
await A('POST', '/api/sales', { items: [{ description: 'Var Item', qty: 2, unitCost: 10, invId: vItem.id, variantName: 'S' }], paymentMethod: 'Cash' });
const vAfter = await A('GET', '/api/inventory');
const vRow = vAfter.find(i => i.id === vItem.id);
ok(vRow && vRow.variants.find(v => v.name === 'S').stock === 5, 'variant stock decremented on sale');

// settle-item: pay off one line without touching the other
const setC = await A('POST', '/api/clients', { name: 'Settle Client' });
const setSale = await A('POST', '/api/sales', { clientId: setC.id, items: [
  { description: 'Rice', qty: 1, unitCost: 50, intRate: 0, invId: it1.id },
  { description: 'Oil', qty: 2, unitCost: 30, intRate: 10, invId: it2.id, date: monthAgo }
], paymentMethod: 'GCash' });
ok(setSale.success, 'settle fixture sale');
const set1 = await A('POST', '/api/sales/settle-item', { invoiceNo: setSale.invoiceNo, index: 1 });
ok(set1.success && set1.amount === 66 && set1.allSettled === false, 'settle oil line (60 + 6 interest)');
let setH = await A('GET', '/api/clients/' + setC.id + '/history');
ok(setH.client.balance === 50 && setH.payments.length === 1 && setH.payments[0].type === 'Settle', 'settle payment + balance exact');
const setDet = await A('GET', '/api/transactions/' + setSale.invoiceNo);
ok(setDet.items[1].settled && setDet.items[1].settled.amount === 66 && !setDet.items[0].settled && setDet.status === 'pending', 'line flagged, sale still pending');
await throws(400, () => A('POST', '/api/sales/settle-item', { invoiceNo: setSale.invoiceNo, index: 1 }), 'double settle rejected');
await throws(404, () => A('POST', '/api/sales/settle-item', { invoiceNo: setSale.invoiceNo, index: 9 }), 'bad line index rejected');
const walkSale = await A('POST', '/api/sales', { items: [{ description: 'Oil', qty: 1, unitCost: 30, invId: it2.id }], paymentMethod: 'Cash' });
await throws(400, () => A('POST', '/api/sales/settle-item', { invoiceNo: walkSale.invoiceNo, index: 0 }), 'walk-in needs no settling');
const set2 = await A('POST', '/api/sales/settle-item', { invoiceNo: setSale.invoiceNo, index: 0 });
ok(set2.success && set2.amount === 50 && set2.allSettled === true, 'settle last line marks sale paid');
setH = await A('GET', '/api/clients/' + setC.id + '/history');
ok(setH.client.balance === 0, 'balance zero after all settled');
ok((await A('GET', '/api/transactions/' + setSale.invoiceNo)).status === 'paid', 'sale status paid');

// opening debt at client creation + explicit Credit (Utang) payment method
const odC = await A('POST', '/api/clients', { name: 'Opening Debt', balance: 150 });
const odH = await A('GET', '/api/clients/' + odC.id + '/history');
ok(odH.client.balance === 150, 'opening balance recorded at create');
const crSale = await A('POST', '/api/sales', { clientId: odC.id, items: [{ description: 'Oil', qty: 2, unitCost: 30, invId: it2.id }], paymentMethod: 'Credit (Utang)' });
ok(crSale.success, 'credit (utang) sale accepted');
const odH2 = await A('GET', '/api/clients/' + odC.id + '/history');
ok(odH2.client.balance === 210, 'credit sale adds to opening debt (150 + 60)');
await throws(400, () => A('POST', '/api/sales', { items: [{ description: 'Oil', qty: 1, unitCost: 30, invId: it2.id }], paymentMethod: 'WeChat' }), 'unknown payment method rejected');
await A('POST', '/api/clients/' + odC.id, { name: 'Opening Debt', balance: 9999 }, 'PUT');
ok((await A('GET', '/api/clients/' + odC.id + '/history')).client.balance === 9999, 'client edit can correct balance');

// editing a sale's payment method rebalances the client (Cash -> Credit -> Cash).
// Runs last: it creates a sale, and invoice numbering is asserted earlier.
const pmC = await A('POST', '/api/clients', { name: 'PM Client' });
const pmSale = await A('POST', '/api/sales', { clientId: pmC.id, items: [{ description: 'Oil', qty: 1, unitCost: 40, invId: it2.id }], paymentMethod: 'Cash' });
ok((await A('GET', '/api/clients/' + pmC.id + '/history')).client.balance === 0, 'cash sale leaves the client at zero');
const pmUp = await A('PUT', '/api/transactions/' + pmSale.invoiceNo, { paymentMethod: 'Credit (Utang)' });
ok(pmUp.success === true && pmUp.paymentMethod === 'Credit (Utang)', 'PUT accepts Credit for a recorded sale');
ok((await A('GET', '/api/clients/' + pmC.id + '/history')).client.balance === 40, 'Cash -> Credit adds the sale to the balance');
ok((await A('GET', '/api/transactions/' + pmSale.invoiceNo)).paymentMethod === 'Credit (Utang)', 'sale detail shows the new payment method');
const pmBack = await A('PUT', '/api/transactions/' + pmSale.invoiceNo, { paymentMethod: 'Cash' });
ok(pmBack.success === true, 'PUT accepts Cash again');
ok((await A('GET', '/api/clients/' + pmC.id + '/history')).client.balance === 0, 'Credit -> Cash removes the debt again');
await throws(400, () => A('PUT', '/api/transactions/' + pmSale.invoiceNo, { paymentMethod: 'Nope' }), 'PUT rejects an unknown payment method');

// full sale edit: replace items and reconcile stock + balance
const edC = await A('POST', '/api/clients', { name: 'Edit Client' });
const edSale = await A('POST', '/api/sales', { clientId: edC.id, items: [{ description: 'Oil', qty: 2, unitCost: 30, invId: it2.id }], paymentMethod: 'Credit (Utang)' });
const edStock0 = (await A('GET', '/api/inventory')).find(i => i.id === it2.id).stock;
ok((await A('GET', '/api/clients/' + edC.id + '/history')).client.balance === 60, 'edit-test sale opens a 60 debt');
const edUpd = await A('PUT', '/api/sales/' + edSale.invoiceNo, { clientId: edC.id, items: [{ description: 'Oil', qty: 1, unitCost: 30, invId: it2.id }], paymentMethod: 'Credit (Utang)' });
ok(edUpd.success && edUpd.invoiceNo === edSale.invoiceNo, 'sale edit returns the same invoice');
ok((await A('GET', '/api/inventory')).find(i => i.id === it2.id).stock === edStock0 + 1, 'sale edit restores the dropped unit');
ok((await A('GET', '/api/clients/' + edC.id + '/history')).client.balance === 30, 'sale edit recomputes the balance (60 -> 30)');
const edDet = await A('GET', '/api/transactions/' + edSale.invoiceNo);
ok(edDet.items.length === 1 && edDet.items[0].amount === 30 && edDet.grandTotal === 30, 'sale edit rewrites lines and totals');
await A('PUT', '/api/sales/' + edSale.invoiceNo, { clientId: edC.id, items: [{ description: 'Oil', qty: 1, unitCost: 30, invId: it2.id }], paymentMethod: 'Cash' });
ok((await A('GET', '/api/clients/' + edC.id + '/history')).client.balance === 0, 'sale edit Credit -> Cash clears the debt');
await throws(400, () => A('PUT', '/api/sales/' + edSale.invoiceNo, { items: [] }), 'sale edit needs items');
await throws(404, () => A('PUT', '/api/sales/INV-99999', { items: [{ description: 'x', qty: 1, unitCost: 1 }] }), 'sale edit 404s on an unknown invoice');

// sale edit must PRESERVE a partial payment's effect. Regression: the reverse
// side used to clamp the balance at 0, which discarded the payment credit and
// snapped the balance back to the full old total.
const peC = await A('POST', '/api/clients', { name: 'Partial Edit Client' });
const peSale = await A('POST', '/api/sales', { clientId: peC.id, items: [{ description: 'Bag', qty: 1, unitCost: 100 }], paymentMethod: 'Credit (Utang)' });
ok((await A('GET', '/api/clients/' + peC.id + '/history')).client.balance === 100, 'partial-edit sale opens a 100 debt');
await A('POST', '/api/payments', { clientId: peC.id, amount: 30 });
ok((await A('GET', '/api/clients/' + peC.id + '/history')).client.balance === 70, 'partial-edit balance is 70 after a 30 payment');
await A('PUT', '/api/sales/' + peSale.invoiceNo, { clientId: peC.id, items: [{ description: 'Bag', qty: 1, unitCost: 120 }], paymentMethod: 'Credit (Utang)' });
ok((await A('GET', '/api/clients/' + peC.id + '/history')).client.balance === 90, 'partial-edit keeps the payment (70 - 100 + 120 = 90)');
// moving the edited sale to another client must also reverse the old debt exactly
const peC2 = await A('POST', '/api/clients', { name: 'Partial Edit Target' });
await A('PUT', '/api/sales/' + peSale.invoiceNo, { clientId: peC2.id, items: [{ description: 'Bag', qty: 1, unitCost: 120 }], paymentMethod: 'Credit (Utang)' });
ok((await A('GET', '/api/clients/' + peC.id + '/history')).client.balance === -30, 'partial-edit move leaves the old client a -30 credit');
ok((await A('GET', '/api/clients/' + peC2.id + '/history')).client.balance === 120, 'partial-edit move bills the new client 120');

// void and payment-method change must ALSO reverse the old total exactly, so a
// partial payment is never discarded (same bug class as the sale edit).
const vpC = await A('POST', '/api/clients', { name: 'Void Regr' });
const vpSale = await A('POST', '/api/sales', { clientId: vpC.id, items: [{ description: 'V', qty: 1, unitCost: 100 }], paymentMethod: 'Credit (Utang)' });
await A('POST', '/api/payments', { clientId: vpC.id, amount: 30 });
ok((await A('GET', '/api/clients/' + vpC.id + '/history')).client.balance === 70, 'void-regr balance is 70 after a 30 payment');
await A('POST', '/api/void', { invoiceNo: vpSale.invoiceNo, reason: 'test' });
ok((await A('GET', '/api/clients/' + vpC.id + '/history')).client.balance === -30, 'void keeps the payment (70 - 100 = -30 credit)');
const pmC2 = await A('POST', '/api/clients', { name: 'PM Change Regr' });
const pmSale2 = await A('POST', '/api/sales', { clientId: pmC2.id, items: [{ description: 'P', qty: 1, unitCost: 100 }], paymentMethod: 'Credit (Utang)' });
await A('POST', '/api/payments', { clientId: pmC2.id, amount: 30 });
await A('PUT', '/api/transactions/' + pmSale2.invoiceNo, { paymentMethod: 'Cash' });
ok((await A('GET', '/api/clients/' + pmC2.id + '/history')).client.balance === -30, 'payment-method change keeps the payment (70 - 100 = -30)');

// an overpayment credit offsets the next utang purchase
const coC = await A('POST', '/api/clients', { name: 'Credit Offset' });
await A('POST', '/api/payments', { clientId: coC.id, amount: 100 });
ok((await A('GET', '/api/clients/' + coC.id + '/history')).client.balance === -100, 'overpayment becomes a 100 credit');
await A('POST', '/api/sales', { clientId: coC.id, items: [{ description: 'Sugar', qty: 1, unitCost: 30 }], paymentMethod: 'Credit (Utang)' });
ok((await A('GET', '/api/clients/' + coC.id + '/history')).client.balance === -70, 'a 30 utang draws the credit down (-100 + 30 = -70)');

// A past due date is stale when the client owes nothing: starting a new credit
// sale clears it instead of making the fresh utang overdue on day one.
const sdC = await A('POST', '/api/clients', { name: 'Stale Due', dueDate: '2000-01-01' });
await A('POST', '/api/sales', { clientId: sdC.id, items: [{ description: 'Stale Item', qty: 1, unitCost: 30 }], paymentMethod: 'Credit (Utang)' });
const sdH = await A('GET', '/api/clients/' + sdC.id + '/history');
ok(sdH.client.balance === 30 && sdH.client.dueDate === '', 'credit sale clears a stale due date at zero balance');
// A credit balance also means nothing is outstanding.
const scC = await A('POST', '/api/clients', { name: 'Stale Credit', dueDate: '2000-01-01' });
await A('POST', '/api/payments', { clientId: scC.id, amount: 50 });
await A('POST', '/api/sales', { clientId: scC.id, items: [{ description: 'Stale Item', qty: 1, unitCost: 30 }], paymentMethod: 'Credit (Utang)' });
const scH = await A('GET', '/api/clients/' + scC.id + '/history');
ok(scH.client.balance === -20 && scH.client.dueDate === '', 'credit sale from a credit balance clears a stale due date');
// Real existing utang keeps its past due date: it is genuinely overdue.
const kdC = await A('POST', '/api/clients', { name: 'Keep Due', balance: 20, dueDate: '2000-01-01' });
await A('POST', '/api/sales', { clientId: kdC.id, items: [{ description: 'Stale Item', qty: 1, unitCost: 30 }], paymentMethod: 'Credit (Utang)' });
const kdH = await A('GET', '/api/clients/' + kdC.id + '/history');
ok(kdH.client.balance === 50 && kdH.client.dueDate === '2000-01-01', 'credit sale keeps a past due date while the client owes');
// Editing a cash sale into credit from zero clears the stale date too.
const seC = await A('POST', '/api/clients', { name: 'Edit Stale', dueDate: '2000-01-01' });
const seSale = await A('POST', '/api/sales', { clientId: seC.id, items: [{ description: 'Stale Item', qty: 1, unitCost: 40 }], paymentMethod: 'Cash' });
await A('PUT', '/api/sales/' + seSale.invoiceNo, { clientId: seC.id, items: [{ description: 'Stale Item', qty: 1, unitCost: 40 }], paymentMethod: 'Credit (Utang)' });
const seH = await A('GET', '/api/clients/' + seC.id + '/history');
ok(seH.client.balance === 40 && seH.client.dueDate === '', 'sale edit clears a stale due date when it starts the credit');
// Flipping a cash sale to credit does the same.
const pmdC = await A('POST', '/api/clients', { name: 'PM Stale', dueDate: '2000-01-01' });
const pmdSale = await A('POST', '/api/sales', { clientId: pmdC.id, items: [{ description: 'Stale Item', qty: 1, unitCost: 25 }], paymentMethod: 'Cash' });
await A('PUT', '/api/transactions/' + pmdSale.invoiceNo, { paymentMethod: 'Credit (Utang)' });
const pmdH = await A('GET', '/api/clients/' + pmdC.id + '/history');
ok(pmdH.client.balance === 25 && pmdH.client.dueDate === '', 'payment-method change clears a stale due date');

// supplier payment edit + delete
const supEP = await A('POST', '/api/suppliers', { name: 'Edit Sup' });
await A('POST', '/api/supplier-payments', { supplierId: supEP.id, amount: 100, paymentMethod: 'Cash' });
const spId = (await A('GET', '/api/suppliers/' + supEP.id + '/payments')).payments[0].id;
await A('PUT', '/api/supplier-payments/' + spId, { amount: 150, paymentMethod: 'GCash', notes: 'x' });
const supHist2 = await A('GET', '/api/suppliers/' + supEP.id + '/payments');
ok(supHist2.payments[0].amount === 150 && supHist2.payments[0].paymentMethod === 'GCash', 'supplier payment edit updates amount and method');
await throws(400, () => A('PUT', '/api/supplier-payments/' + spId, { amount: -1 }), 'supplier payment edit rejects a bad amount');
await A('DELETE', '/api/supplier-payments/' + spId);
ok((await A('GET', '/api/suppliers/' + supEP.id + '/payments')).payments.length === 0, 'supplier payment delete removes it');
await throws(404, () => A('PUT', '/api/supplier-payments/999999', { amount: 5 }), 'supplier payment edit 404s on unknown id');

// client deletion: refuses a client with history unless forced; force wipes it
const delC = await A('POST', '/api/clients', { name: 'Del Client' });
await A('POST', '/api/sales', { clientId: delC.id, items: [{ description: 'Oil', qty: 1, unitCost: 30, invId: it2.id }], paymentMethod: 'Credit (Utang)' });
ok((await A('GET', '/api/clients/' + delC.id + '/history')).sales.length === 1, 'delete-test client has a sale');
await throws(400, () => A('DELETE', '/api/clients/' + delC.id), 'client delete refuses a client with history');
const delRes = await A('DELETE', '/api/clients/' + delC.id, { force: true });
ok(delRes.success === true, 'force delete removes the client');
ok(!(await A('GET', '/api/clients')).some(c => String(c.id) === String(delC.id)), 'deleted client is gone');
ok(!(await A('GET', '/api/transactions?limit=500')).some(t => String(t.clientId) === String(delC.id)), 'force delete removes the client sales');
await throws(404, () => A('DELETE', '/api/clients/999999'), 'client delete 404s on an unknown id');

// auto-created sale item attaches invId onto transaction lines, partial expense PUT keeps metadata, PO receive + return update variants
const autoSale = await A('POST', '/api/sales', { items: [{ description: 'BrandNewCookie', qty: 2, unitCost: 15 }], paymentMethod: 'Cash' });
const autoTxn = await A('GET', '/api/transactions/' + autoSale.invoiceNo);
ok(Boolean(autoTxn.items[0].invId), 'auto-created inventory item links invId onto transaction items');
await A('POST', '/api/expenses', { description: 'Elec', amount: 100, category: 'Utilities', date: '2026-03-01', payee: 'MERALCO' });
const expU = (await A('GET', '/api/expenses')).find(e => e.description === 'Elec');
await A('POST', '/api/expenses/' + expU.id, { description: 'Elec Bill', amount: 120 }, 'PUT');
const expAfter = (await A('GET', '/api/expenses')).find(e => e.id === expU.id);
ok(expAfter.category === 'Utilities' && expAfter.date === '2026-03-01' && expAfter.payee === 'MERALCO', 'partial expense PUT preserves category/date/payee');
const varItem = await A('POST', '/api/inventory', { name: 'ShirtVar', sellPrice: 200, stock: 5, minStock: 0, lowStock: 0, variants: [{ name: 'M', stock: 5 }] });
ok((await A('GET', '/api/inventory')).find(i => i.id === varItem.id).lowStock === 0, 'minStock/lowStock of 0 preserved');
const varSale = await A('POST', '/api/sales', { items: [{ description: 'ShirtVar', qty: 2, unitCost: 200, invId: varItem.id, variantName: 'M' }], paymentMethod: 'Cash' });
await A('POST', '/api/returns', { invoiceNo: varSale.invoiceNo, items: [{ invId: varItem.id, description: 'ShirtVar', qty: 1 }] });
ok((await A('GET', '/api/inventory')).find(i => i.id === varItem.id).variants[0].stock === 4, 'partial return restocks variant stock');
const poVar = await A('POST', '/api/purchase-orders', { supplierId: sup.id, items: [{ invId: varItem.id, name: 'ShirtVar', price: 120, qty: 3, variantName: 'M' }] });
const poVarId = (await A('GET', '/api/purchase-orders')).find(p => p.poNo === poVar.poNo).id;
await A('POST', '/api/purchase-orders/' + poVarId + '/receive', {});
ok((await A('GET', '/api/inventory')).find(i => i.id === varItem.id).variants[0].stock === 7, 'PO receive updates variant stock');

// COGS profit, SC/PWD + VAT persistence, loyalty redemption, split payment + credit limit, inventory import, settings & SMS
const limC = await A('POST', '/api/clients', { name: 'Limit Client', creditLimit: 200 });
await throws(400, () => A('POST', '/api/sales', {
  clientId: limC.id, paymentMethod: 'Credit (Utang)',
  items: [{ description: 'Bag', qty: 1, unitCost: 250 }]
}), 'credit limit blocks sale exceeding cap');
const splitRes = await A('POST', '/api/sales', {
  clientId: limC.id, paymentMethod: 'Credit (Utang)', amountPaid: 100,
  items: [{ description: 'Bag', qty: 1, unitCost: 250 }]
});
ok(splitRes.success && splitRes.amountPaid === 100 && splitRes.addedToBalance === 150, 'split payment within credit limit accepted');
ok((await A('GET', '/api/clients/' + limC.id + '/history')).client.balance === 150, 'split payment adds only unpaid remainder to balance');
await A('POST', '/api/void', { invoiceNo: splitRes.invoiceNo });
ok((await A('GET', '/api/clients/' + limC.id + '/history')).client.balance === 0, 'voiding split sale reverses exact unpaid remainder');

const impInv = await A('POST', '/api/inventory/import', { items: [
  { name: 'CSV Coffee', sku: 'CC1', barcode: '888001', category: 'Drinks', sellPrice: 120, costPrice: 70, stock: 10, variants: [{ name: 'Large', stock: 10, price: 140, barcode: '888001-L' }] },
  { name: '', sellPrice: 5 }
] });
ok(impInv.success && impInv.added === 1 && impInv.skipped === 1, 'inventory CSV import adds valid rows and skips blanks');
const csvInvRow = (await A('GET', '/api/inventory')).find(i => i.name === 'CSV Coffee');
ok(csvInvRow && csvInvRow.variants[0].price === 140 && csvInvRow.variants[0].barcode === '888001-L', 'variant price & barcode preserved');

await A('PUT', '/api/settings', { key: 'vatRate', value: '12' });
await A('PUT', '/api/settings', { key: 'cashierName', value: 'Inday' });
await A('PUT', '/api/settings', { key: 'thermalMode', value: 'bt' });
const setNow = await A('GET', '/api/settings');
ok(setNow.cashierName === 'Inday' && setNow.thermalMode === 'bt', 'cashierName and thermalMode persisted in settings');

const stBefore = await A('GET', '/api/stats');
const cogsSale = await A('POST', '/api/sales', { items: [{ description: 'CSV Coffee', qty: 2, unitCost: 120, invId: csvInvRow.id }], paymentMethod: 'Cash' });
const cogsTxn = await A('GET', '/api/transactions/' + cogsSale.invoiceNo);
ok(cogsTxn.vatAmount > 0 && Math.abs((cogsTxn.vatExclusive + cogsTxn.vatAmount) - 240) < 0.02, 'VAT breakdown stored on transaction');
const stAfter = await A('GET', '/api/stats');
ok(Math.abs((stAfter.todayProfit - stBefore.todayProfit) - ((240) - (2 * 70))) < 0.01, 'COGS subtracted from profit');

const payRec = await A('POST', '/api/payments', { clientId: c2.id, amount: 50, type: 'Partial', paymentMethod: 'GCash', referenceNo: 'GC-99' });
ok(payRec.success && payRec.amount === 50 && payRec.paymentMethod === 'GCash' && payRec.balanceAfter !== undefined, 'payment response returns receipt fields');
const smsRes = await A('POST', '/api/sms-reminders', {});
ok(smsRes.success, 'SMS reminders run with shopName');
await A('PUT', '/api/settings', { key: 'shopName', value: 'Tindahan ni Maria' });
const smsC = await A('POST', '/api/clients', { name: 'Sms Debtor', phone: '09171234567', balance: 75 });
const smsNamed = await A('POST', '/api/sms-reminders', {});
ok(smsNamed.texts.some(t => t.name === 'Sms Debtor' && t.text.includes('Tindahan ni Maria')), 'SMS reminder includes configured shopName');

const varRetInv = await A('POST', '/api/inventory', {
  name: 'Multi Tee', sellPrice: 100, variants: [
    { name: 'Small', stock: 5, price: 100 },
    { name: 'Large', stock: 5, price: 200 }
  ]
});
const varRetSale = await A('POST', '/api/sales', {
  paymentMethod: 'Cash',
  items: [
    { invId: varRetInv.id, description: 'Multi Tee', variantName: 'Small', qty: 1, unitCost: 100 },
    { invId: varRetInv.id, description: 'Multi Tee', variantName: 'Large', qty: 1, unitCost: 200 }
  ]
});
await A('POST', '/api/returns', {
  invoiceNo: varRetSale.invoiceNo,
  items: [{ invId: varRetInv.id, description: 'Multi Tee', variantName: 'Large', qty: 1 }]
});
const varRetInvAfter = (await A('GET', '/api/inventory')).find(i => i.id === varRetInv.id);
ok(varRetInvAfter.variants.find(v => v.name === 'Small').stock === 4 && varRetInvAfter.variants.find(v => v.name === 'Large').stock === 5, 'variant return restocks matching variant only');

// Descriptive Qty/Name + fractional quantity end-to-end
const sackInv = await A('POST', '/api/inventory', { name: 'Bulk Rice', sellPrice: 1000, stock: 10, unit: 'sack' });
const sackC = await A('POST', '/api/clients', { name: 'Sack Buyer', balance: 0 });
const sackSale = await A('POST', '/api/sales', {
  clientId: sackC.id,
  paymentMethod: 'Credit (Utang)',
  items: [{ invId: sackInv.id, description: 'Bulk Rice', name: '1.5 sacks', qtyName: '1.5 sacks', qty: 1.5, unitCost: 1000 }]
});
ok(sackSale.grandTotal === 1500, 'fractional qtyName sale calculates total accurately');
ok((await A('GET', '/api/inventory')).find(i => i.id === sackInv.id).stock === 8.5, 'fractional qtyName sale deducts exact decimal stock');
const sackHist = await A('GET', '/api/clients/' + sackC.id + '/history');
ok(sackHist.sales[0].items[0].qtyName === '1.5 sacks' && sackHist.sales[0].items[0].qty === 1.5, 'client history preserves qtyName and fractional qty');
await A('POST', '/api/returns', {
  invoiceNo: sackSale.invoiceNo,
  items: [{ invId: sackInv.id, description: 'Bulk Rice', qty: 0.5 }]
});
ok((await A('GET', '/api/inventory')).find(i => i.id === sackInv.id).stock === 9, 'fractional return restocks exact decimal qty');

console.log(`\nSTANDALONE STORE: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
