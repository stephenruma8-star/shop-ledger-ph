// ---------- STANDALONE STORE ----------
// On-device SQLite data layer for the fully independent phone app.
// Driver-injected: setStoreDriver({ exec, run, get, all }) — promises in,
// rows out. Tested in Node (node:sqlite), shipped on Capacitor
// (@capacitor-community/sqlite). Response shapes mirror lanApi.js exactly
// so the shared views work unchanged. No imports/exports: concatenated.
let _storeDriver = null;
let _dataVersion = 1;
let _printerFn = null;
function setStoreDriver(d) { _storeDriver = d; }
function setPrinterFn(fn) { _printerFn = fn || null; }
function _db() {
  const d = _storeDriver;
  if (!d || typeof d.exec !== 'function' || typeof d.run !== 'function' || typeof d.get !== 'function' || typeof d.all !== 'function') {
    throw _apiErr(503, 'Database driver incomplete — reinstall the app if this persists');
  }
  return d;
}
function _apiErr(status, message, extra) {
  const e = new Error(message);
  e.status = status; e.json = Object.assign({ success: false, error: message }, extra || {});
  return e;
}
const _EXPENSE_CATS = ['Purchases', 'Utilities', 'Rent', 'Supplies', 'Transportation', 'Salaries', 'Marketing', 'Maintenance', 'Food', 'Other'];
function _todayStr() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function _r2(n) { return Math.round((parseFloat(n) || 0) * 100) / 100; }
// A past due date is stale once the client owes nothing. Carrying it into a
// new credit sale would mark that fresh utang overdue on day one.
function _staleDueDate(balance, dueDate, today) {
  const due = String(dueDate || '').slice(0, 10);
  return !!due && due < today && (Number(balance) || 0) <= 0;
}
function _validateAmount(v) {
  const n = parseFloat(v);
  return !isNaN(n) && isFinite(n) && n >= 0 && n <= 999999999;
}
function _sanitize(str) {
  if (typeof str !== 'string') return '';
  return str.replace(/[<>"'&]/g, c => ({ '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '&': '&amp;' }[c])).trim().slice(0, 500);
}
function _active(t) { return t.status !== 'voided' && t.status !== 'interest'; }
function _dayTotal(arr, f) { return arr.filter(f).reduce((s, x) => s + (x.amount || x.grandTotal || 0), 0); }
function _csvCell(v) {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function _parseJson(s, fb) { try { const v = JSON.parse(s); return v === undefined ? fb : v; } catch (e) { return fb; } }
function _bump() { _dataVersion++; }
// Simple promise-chain mutex for invoice/PO numbering (async drivers race).
let _numMutex = Promise.resolve();
function _withNumbering(fn) {
  const p = _numMutex.then(fn, fn);
  _numMutex = p.catch(() => {});
  return p;
}

const STORE_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS clients (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, phone TEXT, address TEXT, balance REAL DEFAULT 0, creditLimit REAL DEFAULT 0, dueDate TEXT, createdAt TEXT, ledgerYear TEXT, isSC INTEGER DEFAULT 0, isPWD INTEGER DEFAULT 0, loyaltyPoints INTEGER DEFAULT 0, totalSpent REAL DEFAULT 0, redeemedDiscount REAL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS inventory (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, description TEXT, sku TEXT, barcode TEXT, category TEXT, sellPrice REAL DEFAULT 0, costPrice REAL DEFAULT 0, stock INTEGER DEFAULT 0, minStock INTEGER DEFAULT 5, lowStock INTEGER DEFAULT 5, unit TEXT DEFAULT 'pcs', image TEXT, expiryDate TEXT, variants TEXT DEFAULT '[]', createdAt TEXT, updatedAt TEXT)`,
  `CREATE TABLE IF NOT EXISTS transactions (id INTEGER PRIMARY KEY AUTOINCREMENT, invoiceNo TEXT, clientId INTEGER, clientName TEXT, date TEXT, createdAt TEXT, items TEXT DEFAULT '[]', subtotal REAL DEFAULT 0, totalInterest REAL DEFAULT 0, discount REAL DEFAULT 0, scDiscount REAL DEFAULT 0, grandTotal REAL DEFAULT 0, amountPaid REAL DEFAULT 0, commissionRate REAL DEFAULT 0, commissionAmount REAL DEFAULT 0, paymentMethod TEXT DEFAULT 'Cash', status TEXT DEFAULT 'pending', balanceAdded INTEGER DEFAULT 0, vatExclusive REAL DEFAULT 0, vatAmount REAL DEFAULT 0, vatRate REAL DEFAULT 0.12, editedAt TEXT, returnReason TEXT, refundMethod TEXT, returnNotes TEXT, refId INTEGER, refInvoiceNo TEXT, partial INTEGER DEFAULT 0, voidReason TEXT, voidNotes TEXT, voidedAt TEXT)`,
  `CREATE TABLE IF NOT EXISTS payments (id INTEGER PRIMARY KEY AUTOINCREMENT, clientId INTEGER, clientName TEXT, amount REAL DEFAULT 0, appliedAmount REAL DEFAULT NULL, date TEXT, type TEXT, notes TEXT, referenceNo TEXT DEFAULT '', createdAt TEXT, updatedAt TEXT)`,
  `CREATE TABLE IF NOT EXISTS expenses (id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT, category TEXT, description TEXT, amount REAL DEFAULT 0, payee TEXT, type TEXT, refType TEXT, refId INTEGER, createdAt TEXT)`,
  `CREATE TABLE IF NOT EXISTS suppliers (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, contact TEXT, email TEXT, category TEXT, address TEXT, createdAt TEXT)`,
  `CREATE TABLE IF NOT EXISTS purchase_orders (id INTEGER PRIMARY KEY AUTOINCREMENT, poNo TEXT, supplierId INTEGER, supplierName TEXT, date TEXT, items TEXT DEFAULT '[]', total REAL DEFAULT 0, status TEXT DEFAULT 'Pending', createdAt TEXT, receivedAt TEXT)`,
  `CREATE TABLE IF NOT EXISTS supplier_payments (id INTEGER PRIMARY KEY AUTOINCREMENT, supplierId INTEGER, supplierName TEXT, amount REAL DEFAULT 0, date TEXT, notes TEXT, paymentMethod TEXT DEFAULT 'Cash', referenceNo TEXT, createdAt TEXT)`,
  `CREATE TABLE IF NOT EXISTS quick_items (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, price REAL DEFAULT 0, invId INTEGER)`,
  `CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT UNIQUE NOT NULL, value TEXT)`,
  `CREATE TABLE IF NOT EXISTS audit_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, action TEXT, details TEXT, user TEXT, createdAt TEXT, date TEXT)`
];
const STORE_SEED_SETTINGS = [
  ['shopName', 'My Sari-Sari Store'], ['shopContact', ''], ['shopAddress', ''],
  ['currency', '₱'], ['receiptFooter', 'Thank you for your patronage!'], ['receiptHeaderText', ''],
  ['pettyCashBalance', '0'], ['vatRate', '0'], ['pointsPerPeso', '1'],
  ['thermalMode', 'wifi'], ['thermalHost', ''], ['thermalPort', '9100'],
  ['thermalBtAddr', ''], ['thermalBtName', ''], ['cashierName', ''], ['currentCashier', '']
];
async function initStore(driver) {
  // Unwrap thenables: callers must pass a ready driver, but a bare promise
  // (the exact 4.x launch bug) now resolves instead of failing every call.
  setStoreDriver(await driver);
  const db = _db();
  for (const sql of STORE_SCHEMA) await db.exec(sql);
  for (const [k, v] of STORE_SEED_SETTINGS) {
    const row = await db.get('SELECT id FROM settings WHERE key = ?', [k]);
    if (!row) await db.run('INSERT INTO settings (key, value) VALUES (?, ?)', [k, v]);
  }
  // Lightweight migrations for ledgers created by older app versions.
  const ensureCols = async (table, defs) => {
    try {
      const cols = await db.all('PRAGMA table_info(' + table + ')', []);
      for (const [name, ddl] of defs) {
        if (!cols.some(c => c.name === name)) {
          await db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + ddl);
        }
      }
    } catch (e) {}
  };
  await ensureCols('payments', [
    ['referenceNo', "referenceNo TEXT DEFAULT ''"],
    ['appliedAmount', 'appliedAmount REAL DEFAULT NULL'],
    ['paymentMethod', 'paymentMethod TEXT']
  ]);
  await ensureCols('clients', [
    ['creditLimit', 'creditLimit REAL DEFAULT 0']
  ]);
  await ensureCols('transactions', [
    ['amountPaid', 'amountPaid REAL DEFAULT 0'],
    ['scDiscount', 'scDiscount REAL DEFAULT 0'],
    ['vatExclusive', 'vatExclusive REAL DEFAULT 0'],
    ['vatAmount', 'vatAmount REAL DEFAULT 0'],
    ['vatRate', 'vatRate REAL DEFAULT 0.12']
  ]);
  return true;
}
async function _settingsMap() {
  const rows = await _db().all('SELECT key, value FROM settings', []);
  const s = {};
  rows.forEach(x => { s[x.key] = x.value; });
  return s;
}
async function _audit(action, details) {
  try {
    await _db().run(
      'INSERT INTO audit_logs (action, details, user, createdAt, date) VALUES (?, ?, ?, ?, ?)',
      [String(action || ''), String(details || ''), 'phone', new Date().toISOString(), _todayStr()]
    );
    // Retention: keep the newest 1000 entries so the log can't bloat the
    // phone over the years (mirrors the desktop's auditRetentionDays).
    const n = await _db().get('SELECT COUNT(*) AS c FROM audit_logs', []);
    if (n && n.c > 1000) {
      await _db().run('DELETE FROM audit_logs WHERE id NOT IN (SELECT id FROM audit_logs ORDER BY id DESC LIMIT 1000)', []);
    }
  } catch (e) {}
}
function _rowClient(r) {
  return {
    id: r.id, name: r.name, phone: r.phone || '', address: r.address || '',
    balance: r.balance || 0, creditLimit: parseFloat(r.creditLimit) || 0,
    dueDate: r.dueDate || '', createdAt: r.createdAt,
    isSC: !!r.isSC, isPWD: !!r.isPWD,
    loyaltyPoints: r.loyaltyPoints || 0, totalSpent: r.totalSpent || 0,
    redeemedDiscount: r.redeemedDiscount || 0
  };
}
function _rowTxn(t) {
  t.items = _parseJson(t.items, []);
  t.balanceAdded = !!t.balanceAdded; t.partial = !!t.partial;
  return t;
}

// ---------- clients ----------
async function _apiClients(method, parts, body) {
  const db = _db();
  if (method === 'GET' && parts.length === 0) {
    const rows = await db.all('SELECT * FROM clients ORDER BY name', []);
    // lastRate: the rate on the client's most recent rated sale (mirrors
    // the desktop's getInterestRate) — drives the sale-screen preset.
    const txns = await db.all('SELECT clientId, date, createdAt, items FROM transactions', []);
    const byClient = {};
    txns.forEach(t => {
      if (t.clientId == null) return;
      const items = _parseJson(t.items, []);
      const rated = items.find(i => (parseFloat(i.intRate) || 0) > 0);
      if (!rated) return;
      const when = String(t.date || t.createdAt || '');
      const cur = byClient[t.clientId];
      if (!cur || when > cur.when) byClient[t.clientId] = { when, rate: parseFloat(rated.intRate) };
    });
    return rows.map(c => Object.assign(_rowClient(c), { lastRate: (byClient[c.id] && byClient[c.id].rate) || 0 }));
  }
  if (method === 'POST' && parts.length === 0) {
    const b = body || {};
    const name = String(b.name || '').trim();
    if (!name) throw _apiErr(400, 'Client name required');
    if (name.length > 80) throw _apiErr(400, 'Name too long (max 80)');
    const opening = parseFloat(body && body.balance);
    const balance = isFinite(opening) ? Math.max(-1e9, Math.min(1e9, opening)) : 0;
    const rawLim = parseFloat(b.creditLimit);
    const creditLimit = isFinite(rawLim) && rawLim > 0 ? Math.min(1e9, _r2(rawLim)) : 0;
    const r = await db.run(
      'INSERT INTO clients (name, phone, address, balance, creditLimit, dueDate, isSC, isPWD, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [name, String(b.phone || '').trim().slice(0, 20), String(b.address || '').trim().slice(0, 200),
       balance, creditLimit,
       String(b.dueDate || '').slice(0, 10), b.isSC ? 1 : 0, b.isPWD ? 1 : 0, new Date().toISOString()]
    );
    await _audit('client-add', 'Added client ' + name + ' (phone)');
    _bump();
    return { success: true, id: r.lastID };
  }
  if (parts.length === 2 && parts[1] === 'history' && method === 'GET') {
    const c = await db.get('SELECT * FROM clients WHERE id = ?', [parts[0]]);
    if (!c) throw _apiErr(404, 'Client not found');
    const txns = await db.all('SELECT * FROM transactions WHERE clientId = ? ORDER BY date DESC, createdAt DESC LIMIT 100', [c.id]);
    const pays = await db.all('SELECT * FROM payments WHERE clientId = ? ORDER BY date DESC, createdAt DESC LIMIT 100', [c.id]);
    const byDate = (a, b) => String(b.date || b.createdAt || '').localeCompare(String(a.date || a.createdAt || ''));
    return {
      client: { id: c.id, name: c.name, phone: c.phone, address: c.address, balance: c.balance || 0, creditLimit: parseFloat(c.creditLimit) || 0, dueDate: c.dueDate || '', loyaltyPoints: c.loyaltyPoints || 0, redeemedDiscount: parseFloat(c.redeemedDiscount) || 0, isSC: !!c.isSC, isPWD: !!c.isPWD },
      sales: txns.sort(byDate).slice(0, 100).map(t => ({
        id: t.id, invoiceNo: t.invoiceNo, date: t.date, createdAt: t.createdAt || '', grandTotal: t.grandTotal, paymentMethod: t.paymentMethod, status: t.status,
        items: _parseJson(t.items, []).map(i => ({
          date: i.date || '', description: i.description || i.name || 'Item', qty: Math.abs(_signedLineQty(i)),
          name: i.name || '', qtyName: i.qtyName || '',
          unitCost: i.unitCost ?? i.price ?? 0, amount: i.amount || 0,
          intRate: i.intRate || 0, variantName: i.variantName || null
        }))
      })),
      payments: pays.sort(byDate).slice(0, 100).map(p => ({ id: p.id, date: p.date, amount: p.amount, type: p.type, referenceNo: p.referenceNo || '' }))
    };
  }
  if (parts.length === 2 && parts[1] === 'redeem' && method === 'POST') {
    const c = await db.get('SELECT * FROM clients WHERE id = ?', [parts[0]]);
    if (!c) throw _apiErr(404, 'Client not found');
    const pts = c.loyaltyPoints || 0;
    if (pts < 100) throw _apiErr(400, 'Need at least 100 points to redeem', { success: false });
    const discountAmount = Math.floor(pts / 100), pointsToRedeem = discountAmount * 100;
    await db.run('UPDATE clients SET loyaltyPoints = ?, redeemedDiscount = ? WHERE id = ?',
      [pts - pointsToRedeem, (c.redeemedDiscount || 0) + discountAmount, c.id]);
    await _audit('loyalty-redeem', 'redeemed ' + pointsToRedeem + ' points (phone)');
    _bump();
    return { success: true, points: pointsToRedeem, discount: discountAmount, remaining: pts - pointsToRedeem };
  }
  if (parts.length === 1 && method === 'DELETE') {
    const c = await db.get('SELECT * FROM clients WHERE id = ?', [parts[0]]);
    if (!c) throw _apiErr(404, 'Client not found');
    const force = !!(body && body.force);
    const txns = await db.all('SELECT id FROM transactions WHERE clientId = ?', [c.id]);
    const pays = await db.all('SELECT id FROM payments WHERE clientId = ?', [c.id]);
    if (!force && (txns.length || pays.length || (c.balance || 0) !== 0)) {
      throw _apiErr(400, 'Client has a balance or history');
    }
    await db.run('DELETE FROM clients WHERE id = ?', [c.id]);
    if (force) {
      await db.run('DELETE FROM transactions WHERE clientId = ?', [c.id]);
      await db.run('DELETE FROM payments WHERE clientId = ?', [c.id]);
    }
    await _audit('client-delete', 'Deleted client ' + (c.name || '') + (force ? ' + history' : '') + ' (phone)');
    _bump();
    return { success: true };
  }
  if (parts.length === 1 && method === 'PUT') {    const b = body || {};
    const name = String(b.name || '').trim();
    if (!name) throw _apiErr(400, 'Client name required');
    if (name.length > 80) throw _apiErr(400, 'Name too long (max 80)');
    const c = await db.get('SELECT * FROM clients WHERE id = ?', [parts[0]]);
    if (!c) throw _apiErr(404, 'Client not found');
    const rawBalance = parseFloat(b.balance);
    const hasBalance = b.balance !== undefined && b.balance !== null && b.balance !== '' && isFinite(rawBalance);
    const balance = hasBalance ? Math.max(-1e9, Math.min(1e9, rawBalance)) : (c.balance || 0);
    const hasLimit = b.creditLimit !== undefined && b.creditLimit !== null && b.creditLimit !== '';
    const rawLimit = parseFloat(b.creditLimit);
    const creditLimit = hasLimit ? (isFinite(rawLimit) && rawLimit > 0 ? Math.min(1e9, _r2(rawLimit)) : 0) : (parseFloat(c.creditLimit) || 0);
    await db.run('UPDATE clients SET name = ?, phone = ?, address = ?, dueDate = ?, isSC = ?, isPWD = ?, balance = ?, creditLimit = ? WHERE id = ?',
      [name, String(b.phone || '').trim().slice(0, 20), String(b.address || '').trim().slice(0, 200),
       String(b.dueDate || '').slice(0, 10), b.isSC ? 1 : 0, b.isPWD ? 1 : 0, balance, creditLimit, c.id]);
    await _audit('client-edit', 'Updated client ' + name + ' (phone)');
    _bump();
    return { success: true };
  }
  throw _apiErr(404, 'Not found');
}

// ---------- bulk client import (CSV migration; balances allowed here) ----------
async function _apiClientsImport(body) {
  const db = _db();
  const list = (body && body.clients) || [];
  if (!Array.isArray(list) || !list.length) throw _apiErr(400, 'No clients to import');
  if (list.length > 2000) throw _apiErr(400, 'Too many rows (max 2000)');
  let added = 0, skipped = 0;
  const now = new Date().toISOString();
  for (const r of list) {
    const name = String((r && r.name) || '').trim().slice(0, 80);
    if (!name) { skipped++; continue; }
    const bal = parseFloat(r && r.balance);
    await db.run(
      'INSERT INTO clients (name, phone, address, balance, dueDate, isSC, isPWD, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [name, String((r && r.phone) || '').trim().slice(0, 20), String((r && r.address) || '').trim().slice(0, 200),
       isNaN(bal) ? 0 : Math.max(0, bal),
       String((r && r.dueDate) || '').slice(0, 10), r && r.isSC ? 1 : 0, r && r.isPWD ? 1 : 0, now]
    );
    added++;
  }
  await _audit('client-import', 'Imported ' + added + ' clients from CSV (' + skipped + ' skipped) (phone)');
  _bump();
  return { success: true, added, skipped };
}

// ---------- daily interest (mirrors the desktop's applyDailyInterest) ----------
async function _clientRate(clientId) {
  const txns = await _db().all('SELECT date, createdAt, items FROM transactions WHERE clientId = ? ORDER BY date DESC, createdAt DESC', [clientId]);
  for (const t of txns) {
    const item = _parseJson(t.items, []).find(i => (parseFloat(i.intRate) || 0) > 0);
    if (item) return parseFloat(item.intRate);
  }
  return 0;
}
async function _apiInterestApply() {
  const db = _db();
  const today = _todayStr();
  const s = await _settingsMap();
  if ((s.lastInterestDate || '') === today) return { success: true, applied: 0, days: 0 };
  if (!s.lastInterestDate) {
    await db.run("INSERT INTO settings (key, value) VALUES ('lastInterestDate', ?)", [today]);
    return { success: true, applied: 0, days: 0, stamped: true };
  }
  const days = Math.floor((new Date(today + 'T00:00:00').getTime() - new Date(s.lastInterestDate + 'T00:00:00').getTime()) / 86400000);
  if (!(days > 0)) {
    await db.run("UPDATE settings SET value = ? WHERE key = 'lastInterestDate'", [today]);
    return { success: true, applied: 0, days: 0 };
  }
  const clients = await db.all('SELECT * FROM clients WHERE balance > 0', []);
  let applied = 0;
  await db.exec('BEGIN');
  try {
    for (const c of clients) {
      const rate = await _clientRate(c.id);
      if (!(rate > 0)) continue;
      const interest = Math.round((c.balance || 0) * (rate / 100) * (days / 30) * 100) / 100;
      if (!(interest > 0)) continue;
      await db.run('UPDATE clients SET balance = ? WHERE id = ?', [_r2((c.balance || 0) + interest), c.id]);
      applied++;
    }
    await db.run("UPDATE settings SET value = ? WHERE key = 'lastInterestDate'", [today]);
    await db.exec('COMMIT');
  } catch (e) {
    try { await db.exec('ROLLBACK'); } catch (_) {}
    throw _apiErr(500, 'Interest run failed, nothing was changed');
  }
  if (applied > 0) await _audit('interest', 'Daily interest applied to ' + applied + ' client(s) over ' + days + ' day(s) (phone)');
  _bump();
  return { success: true, applied, days };
}

// ---------- inventory ----------
function _cleanInvInput(b) {
  b = b || {};
  const variants = Array.isArray(b.variants)
    ? b.variants.filter(v => v && String(v.name || '').trim()).slice(0, 50)
      .map(v => {
        const out = { name: String(v.name).trim().slice(0, 40), stock: Math.max(0, parseInt(v.stock) || 0) };
        const vp = parseFloat(v.price);
        if (isFinite(vp) && vp > 0) out.price = _r2(vp);
        const vb = String(v.barcode || '').trim().slice(0, 40);
        if (vb) out.barcode = vb;
        return out;
      })
    : [];
  const stock = variants.length
    ? variants.reduce((s, v) => s + v.stock, 0)
    : Math.max(0, parseInt(b.stock) || 0);
  const rawMin = parseInt(b.minStock ?? b.lowStock);
  const rawLow = parseInt(b.lowStock ?? b.minStock);
  const minStock = Number.isFinite(rawMin) ? Math.max(0, rawMin) : 5;
  const lowStock = Number.isFinite(rawLow) ? Math.max(0, rawLow) : minStock;
  return {
    name: String(b.name || '').trim(),
    sku: String(b.sku || '').trim().slice(0, 40),
    barcode: String(b.barcode || '').trim().slice(0, 40),
    category: String(b.category || '').trim().slice(0, 40),
    sellPrice: Math.max(0, parseFloat(b.sellPrice ?? b.price) || 0),
    costPrice: Math.max(0, parseFloat(b.costPrice) || 0),
    stock,
    minStock,
    lowStock,
    unit: String(b.unit || 'pcs').trim().slice(0, 12) || 'pcs',
    variants,
    expiryDate: String(b.expiryDate || '').slice(0, 10)
  };
}
async function _apiInventoryImport(body) {
  const db = _db();
  const list = (body && body.items) || [];
  if (!Array.isArray(list) || !list.length) throw _apiErr(400, 'No items to import');
  if (list.length > 2000) throw _apiErr(400, 'Too many rows (max 2000)');
  const existing = await db.all('SELECT name, sku, barcode FROM inventory', []);
  const seenName = new Set(existing.map(i => String(i.name || '').trim().toLowerCase()).filter(Boolean));
  const seenSku = new Set(existing.map(i => String(i.sku || '').trim().toLowerCase()).filter(Boolean));
  const seenBar = new Set(existing.map(i => String(i.barcode || '').trim()).filter(Boolean));
  let added = 0, skipped = 0;
  const now = new Date().toISOString();
  for (const row of list) {
    const rec = _cleanInvInput(row);
    const nk = rec.name.toLowerCase();
    const sk = rec.sku.toLowerCase();
    if (!rec.name || rec.name.length > 80 || seenName.has(nk) || (sk && seenSku.has(sk)) || (rec.barcode && seenBar.has(rec.barcode))) {
      skipped++; continue;
    }
    seenName.add(nk);
    if (sk) seenSku.add(sk);
    if (rec.barcode) seenBar.add(rec.barcode);
    await db.run(
      'INSERT INTO inventory (name, description, sku, barcode, category, sellPrice, costPrice, stock, minStock, lowStock, unit, expiryDate, variants, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [rec.name, '', rec.sku, rec.barcode, rec.category, rec.sellPrice, rec.costPrice, rec.stock, rec.minStock, rec.lowStock, rec.unit, rec.expiryDate, JSON.stringify(rec.variants), now]
    );
    added++;
  }
  await _audit('inventory-import', 'Imported ' + added + ' inventory items from CSV (' + skipped + ' skipped) (phone)');
  _bump();
  return { success: true, added, skipped };
}
function _mapInv(i) {
  return {
    id: i.id, name: i.name, price: parseFloat(i.sellPrice || 0) || 0,
    stock: i.stock || 0, lowStock: i.lowStock ?? i.minStock ?? 5,
    hasImage: !!i.image, sku: i.sku || '', barcode: i.barcode || '',
    // The edit form repopulates from this list and PUT replaces the whole
    // record, so these must travel too or editing would wipe them.
    category: i.category || '', costPrice: parseFloat(i.costPrice || 0) || 0,
    unit: i.unit || 'pcs', expiryDate: i.expiryDate || '',
    variants: _parseJson(i.variants, []), createdAt: i.createdAt
  };
}
async function _apiInventory(method, parts, body, query) {
  const db = _db();
  if (method === 'GET' && parts.length === 0) {
    // NOTE: image blobs stay out of the list query — photos ride the
    // on-demand /images endpoint so every refresh doesn't haul megabytes.
    const rows = await db.all('SELECT id, name, sku, barcode, category, sellPrice, costPrice, stock, minStock, lowStock, unit, expiryDate, variants, createdAt, updatedAt FROM inventory', []);
    return rows.map(_mapInv).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  }
  if (method === 'GET' && parts.length === 1 && parts[0] === 'valuation') {
    const rows = await db.all('SELECT stock, costPrice, sellPrice FROM inventory', []);
    let cost = 0, retail = 0, units = 0;
    for (const i of rows) {
      const st = i.stock || 0;
      units += st;
      cost += st * (parseFloat(i.costPrice) || 0);
      retail += st * (parseFloat(i.sellPrice) || 0);
    }
    return { items: rows.length, units, costValue: Math.round(cost * 100) / 100, retailValue: Math.round(retail * 100) / 100 };
  }
  if (method === 'GET' && parts.length === 1 && parts[0] === 'images') {
    const ids = String(query.ids || '').split(',').map(s => s.trim()).filter(Boolean).slice(0, 200);
    if (!ids.length) return {};
    const out = {};
    for (const id of ids) {
      const r = await db.get('SELECT image FROM inventory WHERE id = ?', [id]);
      out[id] = (r && r.image) || null;
    }
    return out;
  }
  if (method === 'POST' && parts.length === 0) {
    const rec = _cleanInvInput(body);
    if (!rec.name) throw _apiErr(400, 'Item name required');
    if (rec.name.length > 80) throw _apiErr(400, 'Name too long (max 80)');
    const all = await db.all('SELECT id, name, sku, barcode FROM inventory', []);
    const dup = all.find(i => String(i.name || '').trim().toLowerCase() === rec.name.toLowerCase())
      || (rec.sku && all.find(i => i.sku && String(i.sku).toLowerCase() === rec.sku.toLowerCase()))
      || (rec.barcode && all.find(i => i.barcode && i.barcode === rec.barcode));
    if (dup) throw _apiErr(400, 'Duplicate item, SKU or barcode');
    const r = await db.run(
      'INSERT INTO inventory (name, description, sku, barcode, category, sellPrice, costPrice, stock, minStock, lowStock, unit, expiryDate, variants, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [rec.name, '', rec.sku, rec.barcode, rec.category, rec.sellPrice, rec.costPrice, rec.stock, rec.minStock, rec.lowStock, rec.unit, rec.expiryDate, JSON.stringify(rec.variants), new Date().toISOString()]
    );
    await _audit('inventory', 'New item: ' + rec.name + ' (phone)');
    _bump();
    return { success: true, id: r.lastID };
  }
  if (method === 'PUT' && parts.length === 1) {
    const rec = _cleanInvInput(body);
    if (!rec.name) throw _apiErr(400, 'Item name required');
    if (rec.name.length > 80) throw _apiErr(400, 'Name too long (max 80)');
    const self = await db.get('SELECT * FROM inventory WHERE id = ?', [parts[0]]);
    if (!self) throw _apiErr(404, 'Item not found');
    const all = await db.all('SELECT id, name, sku, barcode FROM inventory', []);
    const dup = all.find(i => String(i.id) !== String(self.id) && (
      String(i.name || '').trim().toLowerCase() === rec.name.toLowerCase()
      || (rec.sku && i.sku && String(i.sku).toLowerCase() === rec.sku.toLowerCase())
      || (rec.barcode && i.barcode && i.barcode === rec.barcode)));
    if (dup) throw _apiErr(400, 'Duplicate item, SKU or barcode');
    const before = self.stock || 0;
    await db.run(
      'UPDATE inventory SET name=?, sku=?, barcode=?, category=?, sellPrice=?, costPrice=?, stock=?, minStock=?, lowStock=?, unit=?, expiryDate=?, variants=? WHERE id=?',
      [rec.name, rec.sku, rec.barcode, rec.category, rec.sellPrice, rec.costPrice, rec.stock, rec.minStock, rec.lowStock, rec.unit, rec.expiryDate, JSON.stringify(rec.variants), self.id]
    );
    if (before !== rec.stock) await _audit('inventory', (self.name || '') + ': stock ' + before + ' → ' + rec.stock + ' (adj: ' + (rec.stock - before) + ') (phone)');
    _bump();
    return { success: true };
  }
  if (method === 'DELETE' && parts.length === 1) {
    const it = await db.get('SELECT * FROM inventory WHERE id = ?', [parts[0]]);
    if (!it) throw _apiErr(404, 'Item not found');
    // Safety: history keeps the name, so an item named in any sale line stays.
    const txns = await db.all('SELECT items FROM transactions', []);
    const nm = String(it.name || '').trim().toLowerCase();
    const used = txns.some(t => _parseJson(t.items, []).some(li =>
      (li.invId !== undefined && li.invId !== null && li.invId !== '' && String(li.invId) === String(it.id)) ||
      (nm && String(li.description || li.name || '').trim().toLowerCase() === nm)));
    if (used) throw _apiErr(400, 'Cannot delete: this item appears in recorded sales');
    await db.run('DELETE FROM inventory WHERE id = ?', [it.id]);
    await db.run('DELETE FROM quick_items WHERE invId = ?', [it.id]);
    await _audit('inventory', 'Deleted item: ' + (it.name || '') + ' (stock was ' + (it.stock || 0) + ') (phone)');
    _bump();
    return { success: true };
  }
  if (method === 'POST' && parts.length === 1 && parts[0] === 'adjust') {
    const qty = parseInt(body && body.stock, 10);
    const id = body && body.id;
    if (id === undefined || id === null || id === '' || isNaN(qty) || qty < 0 || qty > 999999) {
      throw _apiErr(400, 'Valid id and stock (0-999999) required');
    }
    const it = await db.get('SELECT * FROM inventory WHERE id = ?', [id]);
    if (!it) throw _apiErr(404, 'Item not found');
    const before = it.stock || 0;
    await db.run('UPDATE inventory SET stock = ? WHERE id = ?', [qty, it.id]);
    await _audit('stocktake', it.name + ': stock ' + before + ' → ' + qty + ' (phone)');
    _bump();
    return { success: true, name: it.name, before, stock: qty };
  }
  if (method === 'POST' && parts.length === 2 && parts[1] === 'photo') {    const img = body && body.image;
    if (typeof img !== 'string' || !img.startsWith('data:image/') || img.length > 700000) {
      throw _apiErr(400, 'Photo must be an image data URL under ~700KB');
    }
    const it = await db.get('SELECT * FROM inventory WHERE id = ?', [parts[0]]);
    if (!it) throw _apiErr(404, 'Item not found');
    await db.run('UPDATE inventory SET image = ?, updatedAt = ? WHERE id = ?', [img, new Date().toISOString(), it.id]);
    await _audit('inventory', 'Photo updated: ' + (it.name || '') + ' (phone)');
    _bump();
    return { success: true };
  }
  throw _apiErr(404, 'Not found');
}

// ---------- quick sale presets ----------
async function _apiQuick(method, parts, body) {
  const db = _db();
  if (method === 'GET' && parts.length === 0) {
    const rows = await db.all('SELECT * FROM quick_items ORDER BY id', []);
    return rows.map(q => ({ id: q.id, name: q.name, price: q.price, invId: q.invId || null }));
  }
  if (method === 'POST' && parts.length === 0) {
    const b = body || {};
    const name = String(b.name || '').trim().slice(0, 80);
    const price = Math.max(0, parseFloat(b.price) || 0);
    if (!name) throw _apiErr(400, 'Preset name required');
    const r = await db.run('INSERT INTO quick_items (name, price, invId) VALUES (?, ?, ?)',
      [name, price, b.invId || null]);
    await _audit('quick-items', 'New preset: ' + name + ' (phone)');
    _bump();
    return { success: true, id: r.lastID };
  }
  if (method === 'DELETE' && parts.length === 1) {
    const q = await db.get('SELECT * FROM quick_items WHERE id = ?', [parts[0]]);
    if (!q) throw _apiErr(404, 'Preset not found');
    await db.run('DELETE FROM quick_items WHERE id = ?', [q.id]);
    await _audit('quick-items', 'Deleted preset: ' + (q.name || '') + ' (phone)');
    _bump();
    return { success: true };
  }
  throw _apiErr(404, 'Not found');
}

// ---------- sales ----------
const PAY_METHODS = ['Cash', 'GCash', 'Maya', 'Bank Transfer', 'Credit (Utang)'];
async function _nextInvoiceNo(db) {
  const rows = await db.all("SELECT invoiceNo FROM transactions WHERE invoiceNo LIKE 'INV-%'", []);
  let mx = 0;
  for (const r of rows) {
    const n = parseInt(String(r.invoiceNo || '').replace('INV-', '')) || 0;
    if (n > mx) mx = n;
  }
  return 'INV-' + String(mx + 1).padStart(5, '0');
}
function _normalizeVatRate(val) {
  let r = parseFloat(val) || 0;
  if (r > 1) r = r / 100;
  return r > 0 ? r : 0;
}
function _signedLineQty(it) {
  it = it || {};
  const q = parseFloat(it.qty);
  if (Number.isFinite(q) && q !== 0) return Math.round(q * 1000) / 1000;
  const m = String(it.qtyName || it.name || '').trim().match(/^-?(?:\d+(?:\.\d+)?|\.\d+)/);
  if (m) {
    const k = parseFloat(m[0]);
    if (Number.isFinite(k) && k !== 0) return Math.round(k * 1000) / 1000;
  }
  return 1;
}
function _calcCogs(txns, invRows) {
  const byId = {}, byName = {};
  for (const i of (invRows || [])) {
    if (i.id != null) byId[String(i.id)] = parseFloat(i.costPrice) || 0;
    if (i.name) byName[String(i.name).trim().toLowerCase()] = parseFloat(i.costPrice) || 0;
  }
  let total = 0;
  for (const t of (txns || [])) {
    const items = Array.isArray(t.items) ? t.items : _parseJson(t.items, []);
    for (const it of items) {
      const q = _signedLineQty(it);
      let uc = parseFloat(it.costPrice);
      if (!isFinite(uc)) {
        if (it.invId != null && byId[String(it.invId)] !== undefined) uc = byId[String(it.invId)];
        else uc = byName[String(it.description || it.name || '').trim().toLowerCase()] || 0;
      }
      total += q * (uc || 0);
    }
  }
  return _r2(total);
}
function _txnDebtAdded(t) {
  if (!t || !t.clientId) return 0;
  const added = (t.balanceAdded !== undefined) ? !!t.balanceAdded : !!(t.paymentMethod && t.paymentMethod !== 'Cash');
  if (!added) return 0;
  const paid = parseFloat(t.amountPaid);
  if (isFinite(paid) && paid > 0) return Math.max(0, _r2((t.grandTotal || 0) - paid));
  return t.grandTotal || 0;
}
async function _applySale(body) {
  const db = _db();
  const { clientId, items, paymentMethod, discount, scDiscount, useRedeemed, amountPaid } = body || {};
  if (!items || !Array.isArray(items) || items.length === 0) throw _apiErr(400, 'At least one item required');
  if (items.length > 100) throw _apiErr(400, 'Too many items (max 100)');
  for (const item of items) {
    if (!item.description || typeof item.description !== 'string') throw _apiErr(400, 'Each item must have a description');
    if (!_validateAmount(item.unitCost)) throw _apiErr(400, 'Invalid item price');
    if (item.qty !== undefined && item.qty !== null && (isNaN(parseFloat(item.qty)) || parseFloat(item.qty) <= 0)) throw _apiErr(400, 'Invalid item quantity');
  }
  if (discount && !_validateAmount(discount)) throw _apiErr(400, 'Invalid discount');
  if (scDiscount && !_validateAmount(scDiscount)) throw _apiErr(400, 'Invalid SC/PWD discount');
  const hasExplicitPaid = amountPaid !== undefined && amountPaid !== null && amountPaid !== '';
  if (hasExplicitPaid && !_validateAmount(amountPaid)) throw _apiErr(400, 'Invalid paid amount');
  if (paymentMethod && !PAY_METHODS.includes(paymentMethod)) throw _apiErr(400, 'Invalid payment method');
  return _withNumbering(async () => {
    const today = _todayStr();
    const lineSub = (i) => ((i.qty || 1) * (i.unitCost || 0));
    const lineInt = (i) => {
      const rate = parseFloat(i.intRate) || 0;
      if (!rate || !lineSub(i)) return 0;
      const d = String(i.date || today).slice(0, 10);
      let days = Math.floor((new Date(today) - new Date(d)) / 86400000);
      if (isNaN(days)) return 0;
      days = Math.max(1, days);
      return _r2(lineSub(i) * (rate / 100) * (days / 30));
    };
    const subtotal = _r2(items.reduce((s, i) => s + lineSub(i), 0));
    const totalInterest = _r2(items.reduce((s, i) => s + lineInt(i), 0));
    const scDisc = _r2(Math.min(subtotal, Math.max(0, parseFloat(scDiscount) || 0)));
    const baseDisc = _r2(Math.max(scDisc, parseFloat(discount) || 0));
    let clientData = null;
    let clientName = 'Walk-in';
    if (clientId) {
      clientData = await db.get('SELECT * FROM clients WHERE id = ?', [clientId]);
      if (clientData) clientName = clientData.name;
    }
    let redeemedUsed = 0;
    if (useRedeemed && clientData && (parseFloat(clientData.redeemedDiscount) || 0) > 0) {
      const availBeforeRedeem = Math.max(0, _r2(subtotal + totalInterest - baseDisc));
      redeemedUsed = _r2(Math.min(availBeforeRedeem, parseFloat(clientData.redeemedDiscount) || 0));
    }
    const totalDisc = _r2(baseDisc + redeemedUsed);
    const grandTotal = Math.max(0, _r2(subtotal + totalInterest - totalDisc));
    const payMethod = paymentMethod || 'Cash';
    let paidNow = 0;
    let addedToBalance = 0;
    if (hasExplicitPaid) {
      paidNow = _r2(Math.min(grandTotal, Math.max(0, parseFloat(amountPaid) || 0)));
      addedToBalance = clientId ? _r2(Math.max(0, grandTotal - paidNow)) : 0;
      if (!clientId && paidNow < grandTotal - 0.004) throw _apiErr(400, 'Select a client for unpaid credit balance');
    } else {
      paidNow = payMethod === 'Cash' ? grandTotal : 0;
      addedToBalance = (clientId && payMethod !== 'Cash') ? grandTotal : 0;
    }
    const balanceAdded = addedToBalance > 0;
    if (balanceAdded && clientData && Number(clientData.creditLimit) > 0) {
      const nextBal = _r2((clientData.balance || 0) + addedToBalance);
      if (nextBal > Number(clientData.creditLimit) + 0.004) {
        throw _apiErr(400, 'Credit limit exceeded (limit ₱' + Number(clientData.creditLimit).toFixed(2) + ', would be ₱' + nextBal.toFixed(2) + ')');
      }
    }
    const s = await _settingsMap();
    const vatFrac = scDisc > 0 ? 0 : _normalizeVatRate(s.vatRate);
    const vatExclusive = vatFrac > 0 ? _r2(grandTotal / (1 + vatFrac)) : 0;
    const vatAmount = vatFrac > 0 ? _r2(grandTotal - vatExclusive) : 0;
    const invoiceNo = await _nextInvoiceNo(db);
    const storedItems = items.map(i => Object.assign({}, i, {
      amount: _r2(lineSub(i) + lineInt(i))
    }));
    const now = new Date().toISOString();
    for (const item of storedItems) {
      let invId = item.invId;
      let invRow = null;
      if (!invId && item.description) {
        const desc = String(item.description).trim();
        const qty = Math.max(0.001, parseFloat(item.qty) || 1);
        const unitCost = item.unitCost || 0;
        if (desc) {
          const all = await db.all('SELECT id, name, costPrice FROM inventory', []);
          const f = all.find(i => String(i.name || '').trim().toLowerCase() === desc.toLowerCase());
          if (f) { invId = f.id; invRow = f; }
          else {
            const r = await db.run(
              'INSERT INTO inventory (name, description, sku, category, stock, minStock, lowStock, costPrice, sellPrice, createdAt) VALUES (?, ?, ?, ?, ?, 5, 5, 0, ?, ?)',
              [desc, '', '', '', qty, unitCost, now]
            );
            invId = r.lastID;
            await _audit('inventory', 'Auto-created from sale: ' + desc + ' (phone)');
          }
        }
      } else if (invId) {
        invRow = await db.get('SELECT id, costPrice FROM inventory WHERE id = ?', [invId]);
      }
      if (invId) item.invId = invId;
      const itemCost = (item.costPrice !== undefined && item.costPrice !== null && isFinite(parseFloat(item.costPrice)))
        ? Math.max(0, parseFloat(item.costPrice))
        : (invRow && parseFloat(invRow.costPrice)) || 0;
      item.costPrice = _r2(itemCost);
    }
    const status = (grandTotal <= 0 || (hasExplicitPaid && addedToBalance === 0)) ? 'paid' : 'pending';
    await db.run(
      'INSERT INTO transactions (invoiceNo, clientId, clientName, date, createdAt, items, subtotal, totalInterest, discount, scDiscount, grandTotal, amountPaid, paymentMethod, status, balanceAdded, vatExclusive, vatAmount, vatRate) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [invoiceNo, clientId || null, clientName, _todayStr(), now, JSON.stringify(storedItems), subtotal, totalInterest, totalDisc, scDisc, grandTotal, paidNow, payMethod, status, balanceAdded ? 1 : 0, vatExclusive, vatAmount, vatFrac]
    );
    await _audit('sale', 'Mobile sale ' + invoiceNo + ' - ₱' + grandTotal.toFixed(2) + ' (phone)');
    for (const item of storedItems) {
      if (item.invId) {
        const inv = await db.get('SELECT * FROM inventory WHERE id = ?', [item.invId]);
        if (inv) {
          const q = parseFloat(item.qty) || 1;
          let variants = _parseJson(inv.variants, []);
          if (item.variantName && Array.isArray(variants)) {
            variants = variants.map(v => v.name === item.variantName
              ? Object.assign({}, v, { stock: Math.round(((v.stock || 0) - q) * 1000) / 1000 }) : v);
          }
          await db.run('UPDATE inventory SET stock = ?, variants = ? WHERE id = ?',
            [Math.round(((inv.stock || 0) - q) * 1000) / 1000, JSON.stringify(variants), inv.id]);
        }
      }
    }
    if (clientData) {
      const c = (await db.get('SELECT * FROM clients WHERE id = ?', [clientData.id])) || clientData;
      const ppp = parseFloat(s.pointsPerPeso) || 1;
      const earned = Math.floor((Number(grandTotal) || 0) * ppp);
      const stale = (addedToBalance > 0) && _staleDueDate(c.balance, c.dueDate, today);
      const nextBal = _r2((c.balance || 0) + addedToBalance);
      const nextPts = (c.loyaltyPoints || 0) + Math.max(0, earned);
      const nextSpent = _r2((c.totalSpent || 0) + grandTotal);
      const nextRedeem = _r2(Math.max(0, (c.redeemedDiscount || 0) - redeemedUsed));
      await db.run(
        'UPDATE clients SET balance = ?, dueDate = ?, loyaltyPoints = ?, totalSpent = ?, redeemedDiscount = ? WHERE id = ?',
        [nextBal, stale ? '' : (c.dueDate || ''), nextPts, nextSpent, nextRedeem, c.id]
      );
    }
    _bump();
    return {
      success: true, invoiceNo, grandTotal, scDiscount: scDisc, discount: totalDisc,
      redeemedUsed, vatExclusive, vatAmount, vatRate: vatFrac,
      amountPaid: paidNow, balanceAdded, addedToBalance
    };
  });
}
function _mapTxnList(t) {
  const items = _parseJson(t.items, []);
  return {
    id: t.id, invoiceNo: t.invoiceNo, clientName: t.clientName, paymentMethod: t.paymentMethod,
    date: t.date, createdAt: t.createdAt, grandTotal: t.grandTotal, subtotal: t.subtotal,
    totalInterest: t.totalInterest, discount: t.discount, scDiscount: t.scDiscount,
    amountPaid: parseFloat(t.amountPaid) || 0, balanceAdded: !!t.balanceAdded,
    vatExclusive: parseFloat(t.vatExclusive) || 0, vatAmount: parseFloat(t.vatAmount) || 0, vatRate: parseFloat(t.vatRate) || 0,
    status: t.status, items: items.length,
    itemNames: items.map(i => i.description || i.name || '').filter(Boolean).join(', ')
  };
}
async function _apiSales(method, parts, body, query) {
  const db = _db();
  if (method === 'POST' && parts.length === 0) return _applySale(body || {});
  if (method === 'POST' && parts.length === 1 && parts[0] === 'settle-item') return _apiSettleItem(body || {});
  if (method === 'PUT' && parts.length === 1) {
    if (body && Array.isArray(body.items)) return _apiSaleEdit(parts[0], body);
    return _apiSetPayment(parts[0], body || {});
  }
  if (method === 'GET' && parts.length === 0) {
    const limit = Math.min(parseInt(query.limit) || 200, 500);
    const offset = Math.max(0, parseInt(query.offset) || 0);
    const rows = await db.all('SELECT * FROM transactions ORDER BY date DESC, createdAt DESC LIMIT ? OFFSET ?', [limit, offset]);
    return rows.map(_mapTxnList);
  }
  if (method === 'GET' && parts.length === 1) {
    const rows = await db.all('SELECT * FROM transactions WHERE invoiceNo = ? OR id = ?', [String(parts[0]), String(parts[0])]);
    const t = rows.find(x => String(x.id) === String(parts[0]) || x.invoiceNo === String(parts[0]));
    if (!t) throw _apiErr(404, 'Transaction not found');
    const full = _rowTxn(Object.assign({}, t));
    return {
      id: full.id, invoiceNo: full.invoiceNo, clientId: full.clientId || null, clientName: full.clientName,
      paymentMethod: full.paymentMethod, date: full.date, createdAt: full.createdAt,
      grandTotal: full.grandTotal, subtotal: full.subtotal, totalInterest: full.totalInterest,
      discount: full.discount, scDiscount: full.scDiscount,
      amountPaid: parseFloat(full.amountPaid) || 0, balanceAdded: !!full.balanceAdded,
      vatExclusive: parseFloat(full.vatExclusive) || 0, vatAmount: parseFloat(full.vatAmount) || 0, vatRate: parseFloat(full.vatRate) || 0,
      status: full.status, items: full.items,
      voidReason: full.voidReason || '', returnReason: full.returnReason || '',
      refId: full.refId || null, refInvoiceNo: full.refInvoiceNo || null
    };
  }
  throw _apiErr(404, 'Not found');
}
async function _apiSetPayment(ref, body) {
  // Change a recorded sale's payment method. Flipping to/from Cash moves the
  // client's debt by the unpaid sale balance.
  const db = _db();
  const pm = body && body.paymentMethod;
  if (!PAY_METHODS.includes(pm)) throw _apiErr(400, 'Invalid payment method');
  const t = await db.get('SELECT * FROM transactions WHERE invoiceNo = ? OR id = ?', [String(ref), String(ref)]);
  if (!t) throw _apiErr(404, 'Transaction not found');
  if (t.status === 'voided' || t.status === 'return' || t.status === 'interest') throw _apiErr(400, 'Sale is closed');
  const oldDebt = _txnDebtAdded(t);
  const newAdded = !!(t.clientId && pm !== 'Cash');
  const newPaid = newAdded ? 0 : (t.grandTotal || 0);
  const newDebt = newAdded ? (t.grandTotal || 0) : 0;
  if (oldDebt !== newDebt && t.clientId) {
    const c = await db.get('SELECT * FROM clients WHERE id = ?', [t.clientId]);
    if (c) {
      const delta = _r2(newDebt - oldDebt);
      const stale = newDebt > oldDebt && _staleDueDate(c.balance, c.dueDate, _todayStr());
      await db.run('UPDATE clients SET balance = ?, dueDate = ? WHERE id = ?', [_r2((c.balance || 0) + delta), stale ? '' : (c.dueDate || ''), c.id]);
    }
  }
  await db.run('UPDATE transactions SET paymentMethod = ?, balanceAdded = ?, amountPaid = ?, editedAt = ? WHERE id = ?', [pm, newAdded ? 1 : 0, newPaid, new Date().toISOString(), t.id]);
  await _audit('sale-edit', 'Payment method -> ' + pm + ' (' + t.invoiceNo + ') (phone)');
  _bump();
  return { success: true, paymentMethod: pm, balanceAdded: newAdded };
}
async function _apiSaleEdit(ref, body) {
  // Full edit of a recorded sale: replace items/totals and reconcile stock and
  // the client's utang balance. Same interest math as _applySale.
  const db = _db();
  const { clientId, items, paymentMethod, discount, scDiscount, amountPaid } = body || {};
  if (!items || !Array.isArray(items) || items.length === 0) throw _apiErr(400, 'At least one item required');
  if (items.length > 100) throw _apiErr(400, 'Too many items (max 100)');
  for (const item of items) {
    if (!item.description || typeof item.description !== 'string') throw _apiErr(400, 'Each item must have a description');
    if (!_validateAmount(item.unitCost)) throw _apiErr(400, 'Invalid item price');
    if (item.qty !== undefined && item.qty !== null && (isNaN(parseFloat(item.qty)) || parseFloat(item.qty) <= 0)) throw _apiErr(400, 'Invalid item quantity');
  }
  if (discount && !_validateAmount(discount)) throw _apiErr(400, 'Invalid discount');
  if (scDiscount && !_validateAmount(scDiscount)) throw _apiErr(400, 'Invalid SC/PWD discount');
  const hasExplicitPaid = amountPaid !== undefined && amountPaid !== null && amountPaid !== '';
  if (hasExplicitPaid && !_validateAmount(amountPaid)) throw _apiErr(400, 'Invalid paid amount');
  if (paymentMethod && !PAY_METHODS.includes(paymentMethod)) throw _apiErr(400, 'Invalid payment method');
  const t = await db.get('SELECT * FROM transactions WHERE invoiceNo = ? OR id = ?', [String(ref), String(ref)]);
  if (!t) throw _apiErr(404, 'Transaction not found');
  if (t.status === 'voided' || t.status === 'return' || t.status === 'interest') throw _apiErr(400, 'Sale is closed');
  const today = _todayStr();
  const lineSub = (i) => ((i.qty || 1) * (i.unitCost || 0));
  const lineInt = (i) => {
    const rate = parseFloat(i.intRate) || 0;
    if (!rate || !lineSub(i)) return 0;
    const dstr = String(i.date || today).slice(0, 10);
    let days = Math.floor((new Date(today) - new Date(dstr)) / 86400000);
    if (isNaN(days)) days = 1;
    days = Math.max(1, days);
    return _r2(lineSub(i) * (rate / 100) * (days / 30));
  };
  const subtotal = _r2(items.reduce((s, i) => s + lineSub(i), 0));
  const totalInterest = _r2(items.reduce((s, i) => s + lineInt(i), 0));
  const scDisc = _r2(Math.min(subtotal, Math.max(0, parseFloat(scDiscount !== undefined ? scDiscount : t.scDiscount) || 0)));
  const d = _r2(Math.max(scDisc, parseFloat(discount) || 0));
  const grandTotal = Math.max(0, _r2(subtotal + totalInterest - d));
  const payMethod = paymentMethod || 'Cash';
  let paidNow = 0, addedToBalance = 0;
  if (hasExplicitPaid) {
    paidNow = _r2(Math.min(grandTotal, Math.max(0, parseFloat(amountPaid) || 0)));
    addedToBalance = clientId ? _r2(Math.max(0, grandTotal - paidNow)) : 0;
    if (!clientId && paidNow < grandTotal - 0.004) throw _apiErr(400, 'Select a client for unpaid credit balance');
  } else {
    paidNow = payMethod === 'Cash' ? grandTotal : 0;
    addedToBalance = (clientId && payMethod !== 'Cash') ? grandTotal : 0;
  }
  const s = await _settingsMap();
  const vatFrac = scDisc > 0 ? 0 : _normalizeVatRate(s.vatRate);
  const vatExclusive = vatFrac > 0 ? _r2(grandTotal / (1 + vatFrac)) : 0;
  const vatAmount = vatFrac > 0 ? _r2(grandTotal - vatExclusive) : 0;
  let clientName = 'Walk-in';
  if (clientId) { const cd = await db.get('SELECT * FROM clients WHERE id = ?', [clientId]); if (cd) clientName = cd.name; }
  const oldItems = _parseJson(t.items, []);
  const oldDebt = _txnDebtAdded(t);
  const newAdded = addedToBalance > 0;
  const adjustStock = async (invId, variantName, delta) => {
    if (!invId) return;
    const inv = await db.get('SELECT * FROM inventory WHERE id = ?', [invId]);
    if (!inv) return;
    let variants = _parseJson(inv.variants, []);
    if (variantName && Array.isArray(variants)) {
      variants = variants.map(v => v.name === variantName ? Object.assign({}, v, { stock: Math.round(((v.stock || 0) + delta) * 1000) / 1000 }) : v);
    }
    await db.run('UPDATE inventory SET stock = ?, variants = ? WHERE id = ?', [Math.round(((inv.stock || 0) + delta) * 1000) / 1000, JSON.stringify(variants), inv.id]);
  };
  await db.exec('BEGIN');
  try {
    for (const it of oldItems) await adjustStock(it.invId, it.variantName, _signedLineQty(it));
    if (oldDebt && t.clientId) {
      const c = await db.get('SELECT * FROM clients WHERE id = ?', [t.clientId]);
      if (c) await db.run('UPDATE clients SET balance = ? WHERE id = ?', [_r2((c.balance || 0) - oldDebt), c.id]);
    }
    const storedItems = [];
    for (const it of items) {
      await adjustStock(it.invId, it.variantName, -_signedLineQty(it));
      let cost = parseFloat(it.costPrice);
      if (!isFinite(cost) && it.invId) {
        const inv = await db.get('SELECT costPrice FROM inventory WHERE id = ?', [it.invId]);
        cost = (inv && parseFloat(inv.costPrice)) || 0;
      }
      storedItems.push(Object.assign({}, it, { amount: _r2(lineSub(it) + lineInt(it)), costPrice: _r2(Math.max(0, cost || 0)) }));
    }
    if (newAdded && clientId) {
      const c = await db.get('SELECT * FROM clients WHERE id = ?', [clientId]);
      if (c) {
        const stale = addedToBalance > 0 && _staleDueDate(c.balance, c.dueDate, today);
        await db.run('UPDATE clients SET balance = ?, dueDate = ? WHERE id = ?', [_r2((c.balance || 0) + addedToBalance), stale ? '' : (c.dueDate || ''), c.id]);
      }
    }
    const status = (grandTotal <= 0 || (hasExplicitPaid && addedToBalance === 0)) ? 'paid' : 'pending';
    await db.run('UPDATE transactions SET clientId = ?, clientName = ?, items = ?, subtotal = ?, totalInterest = ?, discount = ?, scDiscount = ?, grandTotal = ?, amountPaid = ?, paymentMethod = ?, status = ?, balanceAdded = ?, vatExclusive = ?, vatAmount = ?, vatRate = ?, editedAt = ? WHERE id = ?',
      [clientId || null, clientName, JSON.stringify(storedItems), subtotal, totalInterest, d, scDisc, grandTotal, paidNow, payMethod, status, newAdded ? 1 : 0, vatExclusive, vatAmount, vatFrac, new Date().toISOString(), t.id]);
    await db.exec('COMMIT');
  } catch (e) {
    try { await db.exec('ROLLBACK'); } catch (_) {}
    throw _apiErr(400, 'Sale update failed');
  }
  await _audit('sale-edit', 'Mobile sale ' + t.invoiceNo + ' updated - ₱' + grandTotal.toFixed(2) + ' (phone)');
  _bump();
  return { success: true, invoiceNo: t.invoiceNo };
}
async function _apiSettleItem(body) {
  // Pay off ONE sale line (including its sale-time interest) without touching
  // the rest of the sale. Records a real 'Settle' payment so the ledger
  // reconciles, flags the line, and marks the sale paid when all lines settle.
  const db = _db();
  const ref = body && (body.invoiceNo ?? body.id);
  const idx = parseInt(body && body.index);
  if (ref === undefined || ref === null || String(ref).trim() === '') throw _apiErr(400, 'invoiceNo required');
  if (isNaN(idx) || idx < 0) throw _apiErr(400, 'item index required');
  const t = await db.get('SELECT * FROM transactions WHERE invoiceNo = ? OR id = ?', [String(ref), String(ref)]);
  if (!t) throw _apiErr(404, 'Transaction not found');
  if (t.status === 'voided' || t.status === 'return') throw _apiErr(400, 'Sale is closed');
  const items = _parseJson(t.items, []);
  const it = items[idx];
  if (!it) throw _apiErr(404, 'Item not found');
  if (it.settled) throw _apiErr(400, 'Item already settled');
  if (!t.clientId) throw _apiErr(400, 'Walk-in sales need no settling');
  const c = await db.get('SELECT * FROM clients WHERE id = ?', [t.clientId]);
  if (!c) throw _apiErr(404, 'Client not found');
  if (!((c.balance || 0) > 0)) throw _apiErr(400, 'Client has no balance to settle');
  const qty = parseFloat(it.qty) || 1;
  const payoff = (parseFloat(it.amount) || 0) > 0 ? parseFloat(it.amount) : _r2(qty * (it.unitCost || it.price || 0));
  const amount = Math.min(payoff, c.balance || 0);
  const now = new Date().toISOString();
  const pr = await db.run(
    'INSERT INTO payments (clientId, amount, appliedAmount, type, date, notes, referenceNo, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [c.id, amount, amount, 'Settle', _todayStr(), 'Settled ' + (it.description || it.name || 'item') + ' (' + t.invoiceNo + ')', '', now]
  );
  it.settled = { amount, date: _todayStr(), paymentId: (pr && pr.lastID) || 0 };
  await db.run('UPDATE transactions SET items = ? WHERE id = ?', [JSON.stringify(items), t.id]);
  const allSettled = items.length > 0 && items.every(x => x && x.settled);
  if (allSettled) await db.run("UPDATE transactions SET status = 'paid' WHERE id = ?", [t.id]);
  await db.run('UPDATE clients SET balance = ? WHERE id = ?', [_r2((c.balance || 0) - amount), c.id]);
  await _audit('settle', 'Settled item ' + (it.description || it.name || '') + ' (' + t.invoiceNo + ') - ₱' + amount.toFixed(2) + ' (phone)');
  _bump();
  return { success: true, amount, paymentId: (pr && pr.lastID) || 0, allSettled };
}
async function _apiVoid(body) {
  const db = _db();
  const ref = body && (body.invoiceNo ?? body.id);
  if (ref === undefined || ref === null || String(ref).trim() === '') throw _apiErr(400, 'invoiceNo required');
  const reason = String((body && (body.reason || body.voidReason)) || '').slice(0, 200);
  const rows = await db.all('SELECT * FROM transactions WHERE invoiceNo = ? OR id = ?', [String(ref), String(ref)]);
  const t = rows.find(x => x.invoiceNo === String(ref) || String(x.id) === String(ref));
  // Only live sales can be voided: voiding returns would un-restock negative
  // lines (corrupting stock), and voided rows are already final.
  if (!t) throw _apiErr(404, 'Sale not found');
  if (t.status === 'voided') throw _apiErr(404, 'Sale not found or already voided');
  // Pending/paid sales void forward; returns void BACKWARD (un-restock the
  // negative lines, un-refund the balance via the same signed formula).
  if (t.status !== 'pending' && t.status !== 'paid' && t.status !== 'return') throw _apiErr(400, 'Only active sales and returns can be voided');
  const items = _parseJson(t.items, []);
  for (const it of items) {
    if (it.invId) {
      const inv = await db.get('SELECT * FROM inventory WHERE id = ?', [it.invId]);
      if (inv) {
        const q = _signedLineQty(it);
        let variants = _parseJson(inv.variants, []);
        if (it.variantName && Array.isArray(variants)) {
          variants = variants.map(v => v.name === it.variantName
            ? Object.assign({}, v, { stock: Math.round(((v.stock || 0) + q) * 1000) / 1000 }) : v);
        }
        await db.run('UPDATE inventory SET stock = ?, variants = ? WHERE id = ?',
          [Math.round(((inv.stock || 0) + q) * 1000) / 1000, JSON.stringify(variants), inv.id]);
      }
    }
  }
  const debtReversal = _txnDebtAdded(t);
  if (debtReversal && t.clientId) {
    const c = await db.get('SELECT * FROM clients WHERE id = ?', [t.clientId]);
    // Reverse exactly what the sale added (supports split payments too).
    if (c) await db.run('UPDATE clients SET balance = ? WHERE id = ?', [_r2((c.balance || 0) - debtReversal), c.id]);
  }
  await db.run('UPDATE transactions SET status = ?, voidedAt = ?, voidReason = ? WHERE id = ?', ['voided', new Date().toISOString(), reason, t.id]);
  await _audit('sale-void', 'Mobile void ' + String(ref) + ' (phone)');
  _bump();
  return { success: true };
}
async function _apiReturns(body) {
  const db = _db();
  const ref = body && (body.invoiceNo ?? body.id);
  if (ref === undefined || ref === null || String(ref).trim() === '') throw _apiErr(400, 'invoiceNo required');
  const wantItems = body && body.items;
  if (wantItems !== undefined) {
    if (!Array.isArray(wantItems) || !wantItems.length || wantItems.length > 100) {
      throw _apiErr(400, 'items must be a non-empty list (max 100)');
    }
    for (const li of wantItems) {
      const q = parseFloat(li && li.qty);
      if (!li || (!li.invId && !li.description) || isNaN(q) || q <= 0) {
        throw _apiErr(400, 'each line needs an item and qty > 0');
      }
    }
  }
  const found = await db.all('SELECT * FROM transactions WHERE invoiceNo = ? OR id = ?', [String(ref), String(ref)]);
  const orig = found.find(t => t.invoiceNo === String(ref) || String(t.id) === String(ref)) || null;
  if (!orig) throw _apiErr(404, 'Original sale not found');
  // Returns only make sense against a live sale: voided sales are cancelled
  // (nothing to refund), and returns-of-returns would corrupt the books.
  if (orig.status === 'voided') throw _apiErr(400, 'Cannot return a voided sale');
  if (orig.status === 'return') throw _apiErr(400, 'Cannot return a return; void it instead if wrong');
  const origItems = _parseJson(orig.items, []);
  if (!origItems.length) throw _apiErr(400, 'Original sale has no item lines');
  const priorAll = await db.all('SELECT * FROM transactions WHERE status = ?', ['return']);
  const prior = priorAll.filter(t => (orig.id !== null && t.refId === orig.id || t.refInvoiceNo === (orig.invoiceNo || '')));
  const keyOf = (i) => {
    const base = (i.invId !== undefined && i.invId !== null && i.invId !== '' ? 'id:' + i.invId : 'nm:' + String(i.description || i.name || '').trim().toLowerCase());
    const vn = String(i.variantName || '').trim().toLowerCase();
    return vn ? base + '|v:' + vn : base;
  };
  const remaining = {};
  for (const i of origItems) {
    const k = keyOf(i);
    remaining[k] = remaining[k] || { item: i, left: 0 };
    remaining[k].left = Math.round((remaining[k].left + Math.abs(_signedLineQty(i))) * 1000) / 1000;
  }
  for (const r of prior) {
    for (const i of _parseJson(r.items, [])) {
      const k = keyOf(i);
      if (remaining[k]) remaining[k].left = Math.round((remaining[k].left - Math.abs(_signedLineQty(i))) * 1000) / 1000;
    }
  }
  let requested = [];
  // NOTE: unit cost is resolved from the ORIGINAL line (amount ÷ original
  // qty) BEFORE overwriting qty — using the requested qty here would
  // inflate partial refunds on multi-unit lines.
  const unitFromOrig = (line) => {
    const q0 = Math.abs(_signedLineQty(line)) || 1;
    const a = parseFloat(line.amount);
    if (a) return a / q0;
    return parseFloat(line.unitCost || line.price) || 0;
  };
  if (wantItems && wantItems.length) {
    for (const li of wantItems) {
      const probe = { invId: li.invId ?? null, description: li.description || '', name: li.description || '', variantName: li.variantName || null };
      const k = keyOf(probe);
      let slot = remaining[k];
      if (!slot && !probe.variantName) {
        const matches = Object.keys(remaining).filter(rk => rk === k || rk.startsWith(k + '|v:'));
        if (matches.length === 1) slot = remaining[matches[0]];
      }
      const q = Math.round(parseFloat(li.qty) * 1000) / 1000;
      if (!slot || slot.left + 1e-6 < q) throw _apiErr(400, 'Cannot return that much: ' + (probe.description || ('#' + probe.invId)));
      slot.left = Math.round((slot.left - q) * 1000) / 1000;
      requested.push(Object.assign({}, slot.item, { qty: q, _u: unitFromOrig(slot.item) }));
    }
  } else {
    for (const k of Object.keys(remaining)) {
      if (remaining[k].left > 0) requested.push(Object.assign({}, remaining[k].item, { qty: remaining[k].left, _u: unitFromOrig(remaining[k].item) }));
    }
    if (!requested.length) throw _apiErr(400, 'That sale was already fully returned');
  }
  return _withNumbering(async () => {
    const invoiceNo = await _nextInvoiceNo(db);
    const reason = String((body && (body.reason || body.returnReason)) || '').slice(0, 200);
    const unitOf = (line) => (typeof line._u === 'number') ? line._u : unitFromOrig(line);
    const origSub = origItems.reduce((s, i) => s + (Math.abs(_signedLineQty(i)) * unitOf(i)), 0);
    let retSub = 0;
    const items = requested.map(r => {
      const unit = unitOf(r);
      const q = Math.abs(_signedLineQty(r)) || 1;
      const amt = q * unit;
      retSub += amt;
      const clean = Object.assign({}, r);
      delete clean._u;
      return Object.assign(clean, { qty: -q, amount: -amt });
    });
    const discShare = origSub > 0 ? (parseFloat(orig.discount) || 0) * (retSub / origSub) : 0;
    const grandTotal = -(Math.max(0, retSub - discShare));
    const absTotal = Math.abs(grandTotal);
    const partial = requested.length !== origItems.length || origItems.some(i => {
      const k = keyOf(i);
      return (remaining[k] ? remaining[k].left : 0) > 0;
    });
    const now = new Date().toISOString();
    const touchedBalance = _txnDebtAdded(orig) > 0 || !!(orig.clientId && (orig.paymentMethod || 'Cash') !== 'Cash');
    const balReduce = orig.amountPaid > 0 ? Math.min(absTotal, _txnDebtAdded(orig)) : absTotal;
    await db.run(
      'INSERT INTO transactions (invoiceNo, clientId, clientName, date, createdAt, items, subtotal, totalInterest, discount, scDiscount, grandTotal, paymentMethod, status, refId, refInvoiceNo, partial, returnReason, balanceAdded) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?)',
      [invoiceNo, orig.clientId || null, orig.clientName || 'Walk-in', _todayStr(), now, JSON.stringify(items), -retSub, grandTotal, orig.paymentMethod || 'Cash', 'return', orig.id || null, orig.invoiceNo || null, partial ? 1 : 0, reason, touchedBalance ? 1 : 0]
    );
    for (const item of items) {
      if (item.invId) {
        const inv = await db.get('SELECT * FROM inventory WHERE id = ?', [item.invId]);
        if (inv) {
          const q = Math.abs(_signedLineQty(item));
          let variants = _parseJson(inv.variants, []);
          if (item.variantName && Array.isArray(variants)) {
            variants = variants.map(v => v.name === item.variantName
              ? Object.assign({}, v, { stock: Math.round(((v.stock || 0) + q) * 1000) / 1000 }) : v);
          }
          await db.run('UPDATE inventory SET stock = ?, variants = ? WHERE id = ?',
            [Math.round(((inv.stock || 0) + q) * 1000) / 1000, JSON.stringify(variants), inv.id]);
        }
      }
    }
    if (orig.clientId && (orig.paymentMethod || 'Cash') !== 'Cash') {
      const c = await db.get('SELECT * FROM clients WHERE id = ?', [orig.clientId]);
      if (c) await db.run('UPDATE clients SET balance = ? WHERE id = ?', [_r2((c.balance || 0) - balReduce), c.id]);
    }
    await _audit('return', 'Mobile return ' + (orig.invoiceNo || '') + ' → ' + invoiceNo + ' - ₱' + absTotal.toFixed(2) + (partial ? ' (partial)' : '') + ' (phone)');
    _bump();
    return { success: true, invoiceNo };
  });
}

// ---------- payments ----------
async function _apiPayments(method, parts, body) {
  const db = _db();
  if (method === 'POST' && parts.length === 0) {
    const { clientId, amount, type, date, referenceNo, notes, paymentMethod } = body || {};
    if (!_validateAmount(amount)) throw _apiErr(400, 'Valid amount required');
    if (clientId && typeof clientId !== 'number' && typeof clientId !== 'string') throw _apiErr(400, 'Invalid client ID');
    const amtNum = _r2(amount);
    if (amtNum <= 0) throw _apiErr(400, 'Amount must be greater than 0');
    const safeDate = _sanitize(date) || _todayStr();
    const ref = String(referenceNo || '').trim().slice(0, 40);
    const note = String(notes || '').trim().slice(0, 300);
    const pm = String(paymentMethod || '').trim().slice(0, 20);
    const c = clientId ? await db.get('SELECT * FROM clients WHERE id = ?', [clientId]) : null;
    const balBefore = c ? (c.balance || 0) : 0;
    const pt = (type === 'Full' || type === 'Partial' || type === 'Settle') ? type : (amtNum >= balBefore ? 'Full' : 'Partial');
    const applied = amtNum;
    const pr = await db.run('INSERT INTO payments (clientId, amount, appliedAmount, type, date, notes, referenceNo, paymentMethod, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [clientId || null, amtNum, applied, pt, safeDate, note, ref, pm, new Date().toISOString()]);
    const balAfter = c ? _r2(balBefore - amtNum) : 0;
    if (c) await db.run('UPDATE clients SET balance = ? WHERE id = ?', [balAfter, c.id]);
    await _audit('payment', 'Mobile payment ' + (c ? c.name : 'client') + ' - ₱' + amtNum.toFixed(2) + ' (phone)');
    _bump();
    return { success: true, paymentId: (pr && pr.lastID) || null, date: safeDate, clientName: c ? c.name : 'Client', amount: amtNum, type: pt, paymentMethod: pm, referenceNo: ref, notes: note, balanceBefore: balBefore, balanceAfter: balAfter };
  }
  if (method === 'PUT' && parts.length === 1) {
    const p = await db.get('SELECT * FROM payments WHERE id = ?', [parts[0]]);
    if (!p) throw _apiErr(404, 'Payment not found');
    const amtNum = _r2(body && body.amount);
    if (!_validateAmount(amtNum) || amtNum <= 0) throw _apiErr(400, 'Valid amount required');
    const ref = body && body.referenceNo !== undefined ? String(body.referenceNo || '').trim().slice(0, 40) : (p.referenceNo || '');
    const newDate = (body && typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date)) ? body.date : (p.date || _todayStr());
    const oldApplied = (p.appliedAmount != null) ? p.appliedAmount : (p.amount || 0);
    await db.run('UPDATE payments SET amount = ?, referenceNo = ?, date = ? WHERE id = ?', [amtNum, ref, newDate, p.id]);
    if (p.clientId) {
      const c = await db.get('SELECT * FROM clients WHERE id = ?', [p.clientId]);
      if (c) {
        const base = (c.balance || 0) + oldApplied;
        await db.run('UPDATE clients SET balance = ? WHERE id = ?', [_r2(base - amtNum), c.id]);
        await db.run('UPDATE payments SET appliedAmount = ? WHERE id = ?', [amtNum, p.id]);
      }
    }
    await _audit('payment', 'Mobile payment edit (phone)');
    _bump();
    return { success: true };
  }
  if (method === 'DELETE' && parts.length === 1) {
    const p = await db.get('SELECT * FROM payments WHERE id = ?', [parts[0]]);
    if (!p) throw _apiErr(404, 'Payment not found');
    await db.run('DELETE FROM payments WHERE id = ?', [p.id]);
    if (p.clientId) {
      const c = await db.get('SELECT * FROM clients WHERE id = ?', [p.clientId]);
      // Reverse only what the payment actually applied — never invent debt.
      const wasApplied = (p.appliedAmount != null) ? p.appliedAmount : (p.amount || 0);
      if (c) await db.run('UPDATE clients SET balance = ? WHERE id = ?', [_r2((c.balance || 0) + wasApplied), c.id]);
    }
    await _audit('payment', 'Mobile payment delete (phone)');
    _bump();
    return { success: true };
  }
  throw _apiErr(404, 'Not found');
}

// ---------- expenses + petty cash ----------
async function _apiExpenses(method, parts, body) {
  const db = _db();
  if (method === 'GET' && parts.length === 0) {
    const rows = await db.all('SELECT * FROM expenses ORDER BY date DESC, createdAt DESC LIMIT 500', []);
    return rows
      .map(e => ({ id: e.id, date: e.date, category: e.category, description: e.description, amount: e.amount, payee: e.payee, createdAt: e.createdAt }));
  }
  if (method === 'POST' && parts.length === 0) {
    const { description, amount, category, date, payee } = body || {};
    if (!_validateAmount(amount)) throw _apiErr(400, 'Valid amount required (0-999999999)');
    const amountNum = _r2(amount);
    if (amountNum <= 0) throw _apiErr(400, 'Amount must be greater than 0');
    const cat = _EXPENSE_CATS.includes(category) ? category : 'Other';
    await db.run('INSERT INTO expenses (date, category, description, amount, payee, createdAt) VALUES (?, ?, ?, ?, ?, ?)',
      [_sanitize(date) || _todayStr(), cat, _sanitize(description), amountNum, _sanitize(payee), new Date().toISOString()]);
    await _audit('expense-add', cat + ': ₱' + amountNum.toFixed(2) + ' - ' + _sanitize(description) + ' (phone)');
    _bump();
    return { success: true };
  }
  if (method === 'PUT' && parts.length === 1) {
    const b = body || {};
    const amountNum = _r2(b.amount);
    if (!_validateAmount(amountNum) || amountNum <= 0) throw _apiErr(400, 'Valid amount required');
    const e = await db.get('SELECT * FROM expenses WHERE id = ?', [parts[0]]);
    if (!e) throw _apiErr(404, 'Expense not found');
    const nextDesc = b.description !== undefined ? _sanitize(b.description) : (e.description || '');
    const nextCat = b.category !== undefined ? (_EXPENSE_CATS.includes(b.category) ? b.category : 'Other') : (e.category || 'Other');
    const nextDate = b.date !== undefined ? (_sanitize(b.date) || e.date || _todayStr()) : (e.date || _todayStr());
    const nextPayee = b.payee !== undefined ? _sanitize(b.payee) : (e.payee || '');
    await db.run('UPDATE expenses SET description = ?, amount = ?, category = ?, date = ?, payee = ? WHERE id = ?',
      [nextDesc, amountNum, nextCat, nextDate, nextPayee, e.id]);
    await _audit('expense-edit', 'Mobile expense edit (phone)');
    _bump();
    return { success: true };
  }
  if (method === 'DELETE' && parts.length === 1) {
    const e = await db.get('SELECT * FROM expenses WHERE id = ?', [parts[0]]);
    if (!e) throw _apiErr(404, 'Expense not found');
    await db.run('DELETE FROM expenses WHERE id = ?', [e.id]);
    await _audit('expense-delete', 'Mobile expense delete (phone)');
    _bump();
    return { success: true };
  }
  throw _apiErr(404, 'Not found');
}
async function _apiPetty(method, body) {
  const db = _db();
  if (method === 'GET') {
    const s = await _settingsMap();
    const rows = await db.all("SELECT * FROM expenses WHERE type = 'petty-cash'", []);
    const log = rows
      .sort((a, b) => String(b.date || b.createdAt || '').localeCompare(String(a.date || a.createdAt || '')))
      .slice(0, 50)
      .map(e => ({ id: e.id, date: e.date, description: e.description, amount: e.amount, createdAt: e.createdAt }));
    return { balance: parseFloat(s.pettyCashBalance) || 0, log };
  }
  const amt = _r2(body && body.amount);
  const dir = body && body.dir === 'withdraw' ? -1 : 1;
  if (!_validateAmount(amt) || amt <= 0) throw _apiErr(400, 'Valid amount required');
  const s = await _settingsMap();
  const bal = parseFloat(s.pettyCashBalance) || 0;
  const next = bal + (dir * amt);
  if (next < 0) { const e = _apiErr(400, 'Insufficient petty cash'); e.json = { success: false, error: 'Insufficient petty cash' }; throw e; }
  const row = await db.get('SELECT * FROM settings WHERE key = ?', ['pettyCashBalance']);
  if (row) await db.run('UPDATE settings SET value = ? WHERE id = ?', [String(next), row.id]);
  else await db.run('INSERT INTO settings (key, value) VALUES (?, ?)', ['pettyCashBalance', String(next)]);
  await db.run("INSERT INTO expenses (date, category, description, amount, type, createdAt) VALUES (?, 'Other', ?, ?, 'petty-cash', ?)",
    [_todayStr(), dir > 0 ? 'Petty cash top-up' : 'Petty cash withdrawal', amt, new Date().toISOString()]);
  await _audit('petty-cash', 'Mobile petty cash ' + (dir > 0 ? 'top-up' : 'withdrawal') + ' (phone)');
  _bump();
  return { success: true, balance: next };
}

// ---------- suppliers + purchase orders ----------
async function _apiSuppliers(method, parts, body) {
  const db = _db();
  if (method === 'GET' && parts.length === 0) {
    const sups = await db.all('SELECT * FROM suppliers', []);
    const pays = await db.all('SELECT supplierId, amount FROM supplier_payments', []);
    // Only RECEIVED orders count as bought (matches the detail screen) —
    // pending orders are not debt yet.
    const pos = await db.all("SELECT supplierId, total FROM purchase_orders WHERE status = 'Received'", []);
    const paid = {}, purchased = {};
    pays.forEach(p => { paid[p.supplierId] = (paid[p.supplierId] || 0) + (p.amount || 0); });
    pos.forEach(po => { purchased[po.supplierId] = (purchased[po.supplierId] || 0) + (po.total || 0); });
    return sups.map(s => ({
      id: s.id, name: s.name, contact: s.contact, email: s.email, category: s.category, address: s.address,
      purchased: purchased[s.id] || 0, paid: paid[s.id] || 0, owed: Math.max(0, (purchased[s.id] || 0) - (paid[s.id] || 0))
    })).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  }
  if (method === 'POST' && parts.length === 0) {
    const b = body || {};
    const name = String(b.name || '').trim();
    if (!name) throw _apiErr(400, 'Supplier name required');
    if (name.length > 80) throw _apiErr(400, 'Name too long (max 80)');
    const r = await db.run('INSERT INTO suppliers (name, contact, email, category, address, createdAt) VALUES (?, ?, ?, ?, ?, ?)',
      [name, String(b.contact || '').trim().slice(0, 40), String(b.email || '').trim().slice(0, 80), String(b.category || '').trim().slice(0, 40), String(b.address || '').trim().slice(0, 200), new Date().toISOString()]);
    await _audit('supplier', 'New supplier: ' + name + ' (phone)');
    _bump();
    return { success: true, id: r.lastID };
  }
  if (method === 'PUT' && parts.length === 1) {
    const b = body || {};
    const name = String(b.name || '').trim();
    if (!name) throw _apiErr(400, 'Supplier name required');
    if (name.length > 80) throw _apiErr(400, 'Name too long (max 80)');
    const s = await db.get('SELECT * FROM suppliers WHERE id = ?', [parts[0]]);
    if (!s) throw _apiErr(404, 'Supplier not found');
    const contact = b.contact !== undefined ? String(b.contact || '').trim().slice(0, 40) : (s.contact || '');
    const email = b.email !== undefined ? String(b.email || '').trim().slice(0, 80) : (s.email || '');
    const category = b.category !== undefined ? String(b.category || '').trim().slice(0, 40) : (s.category || '');
    const address = b.address !== undefined ? String(b.address || '').trim().slice(0, 200) : (s.address || '');
    await db.run('UPDATE suppliers SET name = ?, contact = ?, email = ?, category = ?, address = ? WHERE id = ?',
      [name, contact, email, category, address, s.id]);
    await _audit('supplier', 'Updated supplier: ' + name + ' (phone)');
    _bump();
    return { success: true };
  }
  if (method === 'DELETE' && parts.length === 1) {
    const s = await db.get('SELECT * FROM suppliers WHERE id = ?', [parts[0]]);
    if (!s) throw _apiErr(404, 'Supplier not found');
    const pos = await db.all('SELECT id FROM purchase_orders WHERE supplierId = ? LIMIT 1', [s.id]);
    if (pos.length) throw _apiErr(400, 'Cannot delete: supplier has purchase orders');
    const pays = await db.all('SELECT id FROM supplier_payments WHERE supplierId = ? LIMIT 1', [s.id]);
    if (pays.length) throw _apiErr(400, 'Cannot delete: supplier has recorded payments');
    await db.run('DELETE FROM suppliers WHERE id = ?', [s.id]);
    await _audit('supplier', 'Deleted supplier: ' + (s.name || '') + ' (phone)');
    _bump();
    return { success: true };
  }
  if (method === 'GET' && parts.length === 2 && parts[1] === 'payments') {    const s = await db.get('SELECT * FROM suppliers WHERE id = ?', [parts[0]]);
    if (!s) throw _apiErr(404, 'Supplier not found');
    const pays = await db.all('SELECT * FROM supplier_payments WHERE supplierId = ?', [s.id]);
    const byDate = (a, b) => String(b.date || b.createdAt || '').localeCompare(String(a.date || a.createdAt || ''));
    const pos = await db.all('SELECT * FROM purchase_orders WHERE supplierId = ?', [s.id]);
    const purchased = pos.filter(p => p.status === 'Received').reduce((sum, p) => sum + (p.total || 0), 0);
    const paid = pays.reduce((sum, p) => sum + (p.amount || 0), 0);
    return {
      supplier: { id: s.id, name: s.name }, purchased, paid, owed: Math.max(0, purchased - paid),
      payments: pays.sort(byDate).slice(0, 50).map(p => ({ id: p.id, date: p.date, amount: p.amount, paymentMethod: p.paymentMethod, notes: p.notes }))
    };
  }
  throw _apiErr(404, 'Not found');
}
async function _apiSupplierPayments(body) {
  const db = _db();
  const { supplierId, amount, paymentMethod, notes } = body || {};
  if (!_validateAmount(amount)) throw _apiErr(400, 'Valid amount required');
  const amtNum = _r2(amount);
  if (amtNum <= 0) throw _apiErr(400, 'Amount must be greater than 0');
  const s = await db.get('SELECT * FROM suppliers WHERE id = ?', [supplierId]);
  if (!s) throw _apiErr(404, 'Supplier not found');
  const pm = ['Cash', 'GCash', 'Maya', 'Bank Transfer'].includes(paymentMethod) ? paymentMethod : 'Cash';
  await db.run('INSERT INTO supplier_payments (supplierId, supplierName, amount, date, notes, paymentMethod, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [s.id, s.name || '', amtNum, _todayStr(), _sanitize(notes), pm, new Date().toISOString()]);
  await _audit('supplier-payment', 'Paid ' + (s.name || '') + ' - ₱' + amtNum.toFixed(2) + ' (phone)');
  _bump();
  return { success: true };
}
async function _apiSupplierPaymentUpdate(id, body) {
  const db = _db();
  const { amount, paymentMethod, notes, date } = body || {};
  if (!_validateAmount(amount)) throw _apiErr(400, 'Valid amount required');
  const amtNum = _r2(amount);
  if (amtNum <= 0) throw _apiErr(400, 'Amount must be greater than 0');
  const p = await db.get('SELECT * FROM supplier_payments WHERE id = ?', [String(id)]);
  if (!p) throw _apiErr(404, 'Payment not found');
  const pm = ['Cash', 'GCash', 'Maya', 'Bank Transfer'].includes(paymentMethod) ? paymentMethod : (p.paymentMethod || 'Cash');
  await db.run('UPDATE supplier_payments SET amount = ?, paymentMethod = ?, notes = ?, date = ? WHERE id = ?',
    [amtNum, pm, notes !== undefined ? _sanitize(notes) : (p.notes || ''), (date && String(date).slice(0, 10)) || p.date, p.id]);
  await _audit('supplier-payment', 'Edited supplier payment ₱' + amtNum.toFixed(2) + ' (phone)');
  _bump();
  return { success: true };
}
async function _apiSupplierPaymentDelete(id) {
  const db = _db();
  const p = await db.get('SELECT * FROM supplier_payments WHERE id = ?', [String(id)]);
  if (!p) throw _apiErr(404, 'Payment not found');
  await db.run('DELETE FROM supplier_payments WHERE id = ?', [p.id]);
  await _audit('supplier-payment', 'Deleted supplier payment ₱' + (Number(p.amount) || 0).toFixed(2) + ' (phone)');
  _bump();
  return { success: true };
}
async function _apiPOs(method, parts, body) {
  const db = _db();
  if (method === 'GET' && parts.length === 0) {
    const rows = await db.all('SELECT * FROM purchase_orders', []);
    return rows
      .sort((a, b) => String(b.date || b.createdAt || '').localeCompare(String(a.date || a.createdAt || '')))
      .map(po => ({ id: po.id, poNo: po.poNo, supplierId: po.supplierId, supplierName: po.supplierName, date: po.date, items: _parseJson(po.items, []), total: po.total, status: po.status, createdAt: po.createdAt }));
  }
  if (method === 'POST' && parts.length === 0) {
    const { supplierId, items, date } = body || {};
    if (!items || !items.length) throw _apiErr(400, 'No items');
    for (const i of items) {
      const q = parseInt(i && i.qty);
      if (isNaN(q) || q < 1) throw _apiErr(400, 'Each PO line needs quantity ≥ 1');
      if ((parseFloat(i && i.price) || 0) < 0) throw _apiErr(400, 'PO prices cannot be negative');
    }
    const s = supplierId ? await db.get('SELECT * FROM suppliers WHERE id = ?', [supplierId]) : null;
    const supplierName = s ? s.name : 'Unknown';
    return _withNumbering(async () => {
    const pos = await db.all("SELECT poNo FROM purchase_orders WHERE poNo LIKE 'PO-%'", []);
    let mx = 0;
    for (const p of pos) { const n = parseInt(String(p.poNo || '').replace('PO-', '')) || 0; if (n > mx) mx = n; }
    const poNo = 'PO-' + String(mx + 1).padStart(5, '0');
    const total = items.reduce((sum, i) => sum + ((parseFloat(i.price) || 0) * (parseInt(i.qty) || 1)), 0);
    const cleanItems = items.map(i => ({ invId: i.invId || null, name: String(i.name || 'Item'), price: parseFloat(i.price) || 0, qty: parseInt(i.qty) || 1, variantName: i.variantName || null }));
    await db.run('INSERT INTO purchase_orders (poNo, supplierId, supplierName, date, items, total, status, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [poNo, supplierId || null, supplierName, date || _todayStr(), JSON.stringify(cleanItems), total, 'Pending', new Date().toISOString()]);
    await _audit('po', 'PO ' + poNo + ' created from ' + supplierName + ' (phone)');
    _bump();
    return { success: true, poNo };
    });
  }
  if (method === 'DELETE' && parts.length === 1) {
    const po = await db.get('SELECT * FROM purchase_orders WHERE id = ?', [parts[0]]);
    if (!po) throw _apiErr(404, 'Purchase order not found');
    // Received POs already added stock and booked a purchase expense — they
    // stay as permanent history. Cancel pending ones freely.
    if (po.status === 'Received') throw _apiErr(400, 'Cannot delete a received order (it is purchase history)');
    await db.run('DELETE FROM purchase_orders WHERE id = ?', [po.id]);
    await _audit('po', 'Cancelled PO ' + (po.poNo || '') + ' (phone)');
    _bump();
    return { success: true };
  }
  if (method === 'PUT' && parts.length === 1) {
    const b = body || {};
    const po = await db.get('SELECT * FROM purchase_orders WHERE id = ?', [parts[0]]);
    if (!po) throw _apiErr(404, 'Purchase order not found');
    if (po.status === 'Received') throw _apiErr(400, 'Received orders cannot be edited');
    const items = b.items !== undefined ? b.items : _parseJson(po.items, []);
    if (!Array.isArray(items) || !items.length) throw _apiErr(400, 'No items');
    for (const i of items) {
      const q = parseInt(i && i.qty);
      if (isNaN(q) || q < 1) throw _apiErr(400, 'Each PO line needs quantity ≥ 1');
      if ((parseFloat(i && i.price) || 0) < 0) throw _apiErr(400, 'PO prices cannot be negative');
    }
    const cleanItems = items.map(i => ({ invId: i.invId || null, name: String(i.name || 'Item'), price: parseFloat(i.price) || 0, qty: parseInt(i.qty) || 1, variantName: i.variantName || null }));
    const total = cleanItems.reduce((s, i) => s + (i.price * i.qty), 0);
    let supplierId = po.supplierId, supplierName = po.supplierName;
    if (b.supplierId !== undefined) {
      const s = await db.get('SELECT * FROM suppliers WHERE id = ?', [b.supplierId]);
      supplierId = s ? s.id : null;
      supplierName = s ? s.name : 'Unknown';
    }
    await db.run('UPDATE purchase_orders SET supplierId = ?, supplierName = ?, date = ?, items = ?, total = ? WHERE id = ?',
      [supplierId, supplierName, b.date || po.date, JSON.stringify(cleanItems), total, po.id]);
    await _audit('po', 'Edited PO ' + (po.poNo || '') + ' (phone)');
    _bump();
    return { success: true, poNo: po.poNo };
  }
  if (method === 'POST' && parts.length === 2 && parts[1] === 'receive') {    const po = await db.get('SELECT * FROM purchase_orders WHERE id = ?', [parts[0]]);
    if (!po) { const e = _apiErr(404, 'Purchase order not found'); e.json = { success: false, error: 'Purchase order not found' }; throw e; }
    if (po.status === 'Received') { const e = _apiErr(400, 'Already received'); e.json = { success: false, error: 'Already received' }; throw e; }
    await db.run('UPDATE purchase_orders SET status = ?, receivedAt = ? WHERE id = ?', ['Received', new Date().toISOString(), po.id]);
    for (const it of _parseJson(po.items, [])) {
      if (it.invId) {
        const inv = await db.get('SELECT * FROM inventory WHERE id = ?', [it.invId]);
        if (inv) {
          const q = parseInt(it.qty) || 1;
          let variants = _parseJson(inv.variants, []);
          if (it.variantName && Array.isArray(variants)) {
            variants = variants.map(v => v.name === it.variantName
              ? Object.assign({}, v, { stock: (v.stock || 0) + q }) : v);
          }
          await db.run('UPDATE inventory SET stock = ?, variants = ? WHERE id = ?',
            [(inv.stock || 0) + q, JSON.stringify(variants), inv.id]);
        }
      }
    }
    await db.run('INSERT INTO expenses (date, category, description, amount, payee, createdAt) VALUES (?, ?, ?, ?, ?, ?)',
      [po.date || _todayStr(), 'Purchases', 'PO ' + (po.poNo || '') + ' received', po.total || 0, po.supplierName || '', new Date().toISOString()]);
    await _audit('po', 'Mobile PO received ' + (po.poNo || '') + ' (phone)');
    _bump();
    return { success: true, poNo: po.poNo };
  }
  throw _apiErr(404, 'Not found');
}

// ---------- reports / stats / settings / audit ----------
async function _apiStats() {
  const db = _db();
  // Include items so COGS can be deducted from net profit.
  const txns = await db.all('SELECT id, invoiceNo, clientId, clientName, date, createdAt, items, grandTotal, paymentMethod, status FROM transactions', []);
  const exps = await db.all('SELECT * FROM expenses', []);
  const pays = await db.all('SELECT * FROM payments', []);
  const clients = await db.all('SELECT id, balance FROM clients', []);
  const inv = await db.all('SELECT id, name, costPrice, stock, lowStock, minStock FROM inventory', []);
  const tStr = _todayStr();
  const mStr = tStr.slice(0, 7);
  const todayTx = txns.filter(t => t.date === tStr && _active(t));
  const monthTx = txns.filter(t => (t.date || '').startsWith(mStr) && _active(t));
  const todaySales = todayTx.reduce((s, t) => s + (t.grandTotal || 0), 0);
  const monthSales = monthTx.reduce((s, t) => s + (t.grandTotal || 0), 0);
  const todayExp = _dayTotal(exps, e => e.date === tStr);
  const monthExp = _dayTotal(exps, e => (e.date || '').startsWith(mStr));
  const todayCogs = _calcCogs(todayTx, inv);
  const monthCogs = _calcCogs(monthTx, inv);
  const refundAbs = (t) => Math.abs(t.grandTotal || 0);
  return {
    clients: clients.length, inventory: inv.length,
    totalUtang: clients.reduce((s, c) => s + (c.balance || 0), 0),
    lowStockCount: inv.filter(i => (i.stock || 0) <= (i.lowStock ?? i.minStock ?? 5)).length,
    todaySales, todayExpenses: todayExp, todayCogs,
    todayCollected: _dayTotal(pays, p => p.date === tStr),
    todayProfit: _r2(todaySales - todayCogs - todayExp),
    todayRefunds: txns.filter(t => t.date === tStr && t.status === 'return').reduce((s, t) => s + refundAbs(t), 0),
    monthRefunds: txns.filter(t => (t.date || '').startsWith(mStr) && t.status === 'return').reduce((s, t) => s + refundAbs(t), 0),
    monthSales, monthCollected: _dayTotal(pays, p => (p.date || '').startsWith(mStr)),
    monthExpenses: monthExp, monthCogs,
    monthProfit: _r2(monthSales - monthCogs - monthExp),
    recent: txns.filter(_active)
      .sort((a, b) => String(b.date || b.createdAt || '').localeCompare(String(a.date || a.createdAt || '')))
      .slice(0, 5)
      .map(t => ({ invoiceNo: t.invoiceNo, clientName: t.clientName, grandTotal: t.grandTotal, date: t.date }))
  };
}
async function _apiReports(query) {
  const db = _db();
  const txns = await db.all('SELECT * FROM transactions', []);
  const exps = await db.all('SELECT * FROM expenses', []);
  const pays = await db.all('SELECT * FROM payments', []);
  const inv = await db.all('SELECT id, name, costPrice FROM inventory', []);
  const tStr = _todayStr();
  const mStr = /^\d{4}-\d{2}$/.test(query.month || '') ? query.month : tStr.slice(0, 7);
  const refundAbs = (t) => Math.abs(t.grandTotal || 0);
  const topItems = {};
  txns.filter(t => _active(t) && t.status !== 'return').forEach(t => {
    _parseJson(t.items, []).forEach(it => {
      const nm = it.description || it.name || 'Item';
      const q = parseInt(it.qty) || 1;
      const amt = (it.amount || (q * (it.unitCost || 0))) || 0;
      if (!topItems[nm]) topItems[nm] = { name: nm, qty: 0, amount: 0 };
      topItems[nm].qty += q; topItems[nm].amount += amt;
    });
  });
  const week = [];
  for (let i = 6; i >= 0; i--) {
    const dt = new Date(Date.now() - i * 86400000);
    const d = dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
    week.push({
      date: d,
      sales: txns.filter(t => _active(t) && t.date === d).reduce((s, t) => s + (t.grandTotal || 0), 0),
      expenses: _dayTotal(exps, e => e.date === d),
      refunds: txns.filter(t => t.status === 'return' && t.date === d).reduce((s, t) => s + refundAbs(t), 0)
    });
  }
  const todayTx = txns.filter(t => _active(t) && t.date === tStr);
  const monthTx = txns.filter(t => _active(t) && (t.date || '').startsWith(mStr));
  const todaySales = todayTx.reduce((s, t) => s + (t.grandTotal || 0), 0);
  const todayExp = _dayTotal(exps, e => e.date === tStr);
  const todayCogs = _calcCogs(todayTx, inv);
  const monthSales = monthTx.reduce((s, t) => s + (t.grandTotal || 0), 0);
  const monthExp = _dayTotal(exps, e => (e.date || '').startsWith(mStr));
  const monthCogs = _calcCogs(monthTx, inv);
  return {
    monthStr: mStr,
    today: {
      sales: todaySales, expenses: todayExp, cogs: todayCogs,
      collected: _dayTotal(pays, p => p.date === tStr),
      profit: _r2(todaySales - todayCogs - todayExp),
      refunds: txns.filter(t => t.status === 'return' && t.date === tStr).reduce((s, t) => s + refundAbs(t), 0)
    },
    month: {
      sales: monthSales, expenses: monthExp, cogs: monthCogs,
      collected: _dayTotal(pays, p => (p.date || '').startsWith(mStr)),
      profit: _r2(monthSales - monthCogs - monthExp),
      refunds: txns.filter(t => t.status === 'return' && (t.date || '').startsWith(mStr)).reduce((s, t) => s + refundAbs(t), 0)
    },
    topItems: Object.values(topItems).sort((a, b) => b.amount - a.amount).slice(0, 5),
    week
  };
}
async function _apiCsvPayments() {
  const db = _db();
  const pays = await db.all('SELECT * FROM payments ORDER BY date, createdAt', []);
  const clients = await db.all('SELECT id, name FROM clients', []);
  const names = {};
  clients.forEach(c => { names[c.id] = c.name; });
  const L = [];
  L.push(['Date', 'Client', 'Amount', 'Type', 'Reference', 'Notes'].map(_csvCell).join(','));
  pays.forEach(p => {
    L.push([p.date || '', names[p.clientId] || p.clientName || '', p.amount || 0, p.type || '', p.referenceNo || '', p.notes || ''].map(_csvCell).join(','));
  });
  return { success: true, csv: '﻿' + L.join('\n') };
}
async function _apiCsvInventory() {
  const db = _db();
  const rows = await db.all('SELECT * FROM inventory ORDER BY name', []);
  const L = [];
  L.push(['Name', 'SKU', 'Barcode', 'Category', 'Sell Price', 'Cost Price', 'Stock', 'Min Stock', 'Unit', 'Expiry'].map(_csvCell).join(','));
  rows.forEach(i => {
    L.push([i.name || '', i.sku || '', i.barcode || '', i.category || '', i.sellPrice || 0, i.costPrice || 0, i.stock || 0, i.lowStock ?? i.minStock ?? 5, i.unit || 'pcs', i.expiryDate || ''].map(_csvCell).join(','));
  });
  return { success: true, csv: '﻿' + L.join('\n') };
}
async function _apiCsv(query) {  const db = _db();
  const tStr = _todayStr();
  const m = /^\d{4}-\d{2}$/.test(query.month || '') ? query.month : tStr.slice(0, 7);
  const txns = await db.all('SELECT * FROM transactions', []);
  const exps = await db.all('SELECT * FROM expenses', []);
  const L = [];
  L.push(['Date', 'Invoice', 'Client', 'Item', 'Qty', 'Price', 'Amount', 'Payment', 'Status'].map(_csvCell).join(','));
  txns.filter(t => _active(t) && (t.date || '').startsWith(m))
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')))
    .forEach(t => {
      const items = _parseJson(t.items, []);
      (items.length ? items : [{}]).forEach(it => {
        const q = parseFloat(it.qty) || 1;
        const p = it.unitCost || it.price || 0;
        L.push([t.date || '', t.invoiceNo || '', t.clientName || '', it.description || it.name || '', q, p, (it.amount ?? (q * p)), t.paymentMethod || '', t.status || ''].map(_csvCell).join(','));
      });
    });
  L.push('');
  L.push(['EXPENSES', '', '', '', '', '', '', '', ''].map(_csvCell).join(','));
  L.push(['Date', 'Category', 'Description', 'Amount', 'Payee', '', '', '', ''].map(_csvCell).join(','));
  exps.filter(e => (e.date || '').startsWith(m))
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')))
    .forEach(e => {
      L.push([e.date || '', e.category || '', e.description || '', e.amount || 0, e.payee || '', '', '', '', ''].map(_csvCell).join(','));
    });
  return { success: true, csv: '﻿' + L.join('\n') };
}
const EDITABLE_SETTINGS = ['shopName', 'shopAddress', 'shopContact', 'receiptFooter', 'receiptHeaderText', 'cashierName', 'thermalMode', 'thermalHost', 'thermalPort', 'thermalBtAddr', 'thermalBtName', 'vatRate', 'pointsPerPeso'];
async function _apiSettings(method, body) {
  const db = _db();
  if (method === 'GET') {
    const s = await _settingsMap();
    return {
      shopName: s.shopName || 'My Sari-Sari Store', shopContact: s.shopContact || '', shopAddress: s.shopAddress || '',
      currency: s.currency || '₱', receiptFooter: s.receiptFooter || '', receiptHeaderText: s.receiptHeaderText || '',
      cashierName: s.cashierName || '', thermalMode: s.thermalMode || 'wifi',
      thermalHost: s.thermalHost || '', thermalPort: s.thermalPort || '9100',
      thermalBtAddr: s.thermalBtAddr || '', thermalBtName: s.thermalBtName || '',
      pointsPerPeso: parseFloat(s.pointsPerPeso) || 1,
      pettyCashBalance: parseFloat(s.pettyCashBalance) || 0, vatRate: parseFloat(s.vatRate) || 0
    };
  }
  const b = body || {};
  const key = String(b.key || '');
  if (!EDITABLE_SETTINGS.includes(key)) throw _apiErr(400, 'That setting cannot be edited from a phone');
  const value = String(b.value ?? '').slice(0, 500);
  const row = await db.get('SELECT * FROM settings WHERE key = ?', [key]);
  if (row) await db.run('UPDATE settings SET value = ? WHERE id = ?', [value, row.id]);
  else await db.run('INSERT INTO settings (key, value) VALUES (?, ?)', [key, value]);
  await _audit('settings', 'Updated ' + key + ' (phone)');
  _bump();
  return { success: true };
}
async function _apiAudit(query) {
  const limit = Math.min(parseInt(query.limit) || 100, 200);
  const rows = await _db().all('SELECT * FROM audit_logs ORDER BY createdAt DESC LIMIT ?', [limit]);
  return rows
    .map(l => ({ id: l.id, action: l.action || '', details: l.details || '', user: l.user || '', createdAt: l.createdAt || '' }));
}
async function _apiPrint(body) {
  const b = body || {};
  const db = _db();
  const s = await _settingsMap();
  const peso = (n) => '₱' + (Number(n) || 0).toFixed(2);
  const lines = [];
  let t = null;
  // A caller may send a ready document (e.g. a client statement) as `lines`,
  // otherwise `transactionId` reprints a saved sale.
  if (Array.isArray(b.lines)) {
    for (const l of b.lines.slice(0, 400)) {
      if (!l || typeof l.text !== 'string') continue;
      const line = { text: String(l.text).slice(0, 200) };
      if (l.t) line.t = String(l.t).slice(0, 8);
      if (l.bold) line.bold = true;
      if (l.size) line.size = String(l.size).slice(0, 8);
      lines.push(line);
    }
    if (!lines.length) { const e = _apiErr(400, 'lines required'); e.json = { success: false, error: 'lines required' }; throw e; }
  } else {
    const id = b.transactionId ?? b.id;
    if (id === undefined || id === null || id === '') {
      const e = _apiErr(400, 'transactionId required'); e.json = { success: false, error: 'transactionId required' }; throw e;
    }
    const rows = await db.all('SELECT * FROM transactions WHERE invoiceNo = ? OR id = ?', [String(id), String(id)]);
    t = rows.find(x => String(x.id) === String(id) || x.invoiceNo === String(id));
    if (!t) { const e = _apiErr(404, 'Transaction not found'); e.json = { success: false, error: 'Transaction not found' }; throw e; }
  }
  if (t) {
  if (s.receiptHeaderText) lines.push({ t: 'center', text: s.receiptHeaderText });
  lines.push({ t: 'center', bold: true, size: 'double', text: s.shopName || 'Shop Ledger PH' });
  if (s.shopAddress) lines.push({ t: 'center', text: s.shopAddress });
  if (s.shopContact) lines.push({ t: 'center', text: 'Contact: ' + s.shopContact });
  lines.push({ t: 'divider' });
  lines.push({ t: 'center', bold: true, text: 'OFFICIAL RECEIPT' });
  if (t.status === 'voided') lines.push({ t: 'center', bold: true, text: '** VOIDED **' });
  if (t.status === 'return') lines.push({ t: 'center', bold: true, text: '** RETURN / REFUND **' });
  lines.push({ text: 'Invoice: ' + (t.invoiceNo || 'N/A') });
  lines.push({ text: 'Date: ' + (t.createdAt || t.date || '') });
  if (t.clientName && t.clientName !== 'Walk-in') lines.push({ text: 'Client: ' + t.clientName });
  lines.push({ t: 'divider' });
  _parseJson(t.items, []).forEach(item => {
    const qt = _signedLineQty(item);
    const qn = String(item.qtyName || ((item.description && item.name && item.name !== item.description) ? item.name : '') || '').trim();
    const qLabel = (qn && !/^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(qn)) ? qn : String(qt);
    const p = item.unitCost || item.price || 0;
    const sub = Number(item.amount) || (qt * p);
    const label = (item.description || item.name || 'Item') + (item.variantName ? ' (' + item.variantName + ')' : '');
    lines.push({ text: label });
    const intTxt = Number(item.intRate) > 0 ? ' +' + item.intRate + '%' : '';
    lines.push({ text: '  ' + qLabel + ' x ' + peso(p) + intTxt + '   ' + peso(sub) });
  });
  lines.push({ t: 'divider' });
  lines.push({ text: 'Subtotal:             ' + peso(t.subtotal) });
  if (t.totalInterest > 0) lines.push({ text: 'Interest:             ' + peso(t.totalInterest) });
  const scEx = Number(t.scDiscount) || 0;
  const extraEx = Math.max(0, (Number(t.discount) || 0) - scEx);
  if (scEx > 0) lines.push({ text: 'SC/PWD 20%:           -' + peso(scEx) });
  if (extraEx > 0) lines.push({ text: 'Discount:             -' + peso(extraEx) });
  if (Number(t.vatExclusive) > 0) {
    lines.push({ text: 'VAT Excl:             ' + peso(t.vatExclusive) });
    lines.push({ text: 'VAT (' + ((Number(t.vatRate) || 0) * 100).toFixed(0) + '%):          ' + peso(t.vatAmount) });
  }
  lines.push({ bold: true, text: 'TOTAL:                ' + peso(t.grandTotal) });
  const paidAmt = parseFloat(t.amountPaid) || 0;
  if (t.balanceAdded && paidAmt > 0) {
    lines.push({ text: 'Paid now:             ' + peso(paidAmt) });
    lines.push({ text: 'Added to Bal:         ' + peso(Math.max(0, (t.grandTotal || 0) - paidAmt)) });
  }
  lines.push({ t: 'divider' });
  lines.push({ text: 'Payment: ' + (t.paymentMethod || 'Cash') });
  if (s.cashierName) lines.push({ text: 'Served by: ' + s.cashierName });
  lines.push({ t: 'spacer' });
  lines.push({ t: 'center', text: s.receiptFooter || 'Thank you for your patronage!' });
  lines.push({ t: 'spacer' });
  }
  if (typeof _printerFn !== 'function') {
    const e = _apiErr(502, 'Printer not configured on this phone'); e.json = { success: false, error: 'Printer not configured on this phone' }; throw e;
  }
  const r = await _printerFn(lines, s.thermalHost || '', s.thermalPort || '9100', s);
  if (!r || !r.success) { const e = _apiErr(502, (r && r.error) || 'Print failed'); e.json = { success: false, error: (r && r.error) || 'Print failed' }; throw e; }
  await _audit('print', 'Mobile print ' + (t ? (t.invoiceNo || '') : 'statement') + ' (phone)');
  return { success: true };
}
async function _apiSms() {
  const db = _db();
  const s = await _settingsMap();
  const shop = (s.shopName || '').trim() || 'your sari-sari store';
  const clients = await db.all('SELECT * FROM clients', []);
  const today = _todayStr();
  const debtors = clients
    .filter(c => (c.balance || 0) > 0)
    .sort((a, b) => (b.balance || 0) - (a.balance || 0));
  const texts = debtors
    .filter(c => c.phone)
    .map(c => ({
      name: c.name || '', phone: c.phone || '',
      text: 'Hi ' + (c.name || '') + ', friendly reminder from ' + shop + ': your balance is ₱' + (Number(c.balance) || 0).toFixed(2) + (c.dueDate ? ' (due ' + c.dueDate + ')' : '') + '. Thank you!'
    }));
  void today;
  await _audit('sms', 'Reminder list built for ' + debtors.length + ' debtors (phone)');
  return { success: true, sent: 0, failed: 0, total: debtors.length, texts };
}

// ---------- backup export / import ----------
const BACKUP_TABLES = ['clients', 'inventory', 'transactions', 'payments', 'expenses', 'suppliers', 'purchase_orders', 'supplier_payments', 'quick_items', 'settings', 'audit_logs'];
async function _apiBackupExport() {
  const db = _db();
  const tables = {};
  for (const t of BACKUP_TABLES) tables[t] = await db.all('SELECT * FROM ' + t, []);
  return { success: true, backup: { app: 'shop-ledger-standalone', version: 1, exportedAt: new Date().toISOString(), tables } };
}
async function _apiBackupImport(body) {
  const db = _db();
  const b = (body && body.backup) || body || {};
  if (!b || b.app !== 'shop-ledger-standalone' || typeof b.tables !== 'object' || !b.tables) {
    throw _apiErr(400, 'Not a Shop Ledger phone backup');
  }
  // Validate everything BEFORE wiping: every known table must be an array
  // of plain row objects when present.
  const incoming = {};
  for (const t of BACKUP_TABLES) {
    const rows = b.tables[t];
    if (rows === undefined) { incoming[t] = null; continue; }
    if (!Array.isArray(rows)) throw _apiErr(400, 'Backup is corrupted (table ' + t + ')');
    for (const r of rows) {
      if (!r || typeof r !== 'object' || Array.isArray(r)) throw _apiErr(400, 'Backup is corrupted (table ' + t + ')');
    }
    incoming[t] = rows;
  }
  const colsOf = (rows) => {
    const cols = [];
    for (const r of rows) for (const k of Object.keys(r)) if (!cols.includes(k)) cols.push(k);
    return cols.filter(c => /^[A-Za-z_][A-Za-z0-9_]*$/.test(c));
  };
  await db.exec('BEGIN');
  try {
    for (const t of BACKUP_TABLES) {
      if (incoming[t] === null) continue;
      await db.exec('DELETE FROM ' + t);
      const cols = colsOf(incoming[t]);
      if (!cols.length) continue;
      const ph = cols.map(() => '?').join(',');
      for (const r of incoming[t]) {
        await db.run('INSERT INTO ' + t + ' (' + cols.join(',') + ') VALUES (' + ph + ')',
          cols.map(c => (r[c] === undefined ? null : (typeof r[c] === 'object' && r[c] !== null ? JSON.stringify(r[c]) : r[c]))));
      }
    }
    await db.exec('COMMIT');
  } catch (e) {
    try { await db.exec('ROLLBACK'); } catch (_) {}
    throw _apiErr(400, 'Restore failed, nothing was changed: ' + (e && e.message));
  }
  // Re-seed any settings the backup predates, then log the restore.
  await initStore(_db());
  await _audit('backup-restore', 'Phone ledger restored from backup (' + (b.exportedAt || 'unknown date') + ') (phone)');
  _bump();
  const counts = {};
  for (const t of BACKUP_TABLES) counts[t] = (incoming[t] || []).length;
  return { success: true, counts };
}
async function localApi(method, rawPath, body) {
  const m = String(method || 'GET').toUpperCase();
  const qi = String(rawPath || '').indexOf('?');
  const path = qi >= 0 ? rawPath.slice(0, qi) : rawPath;
  const query = {};
  if (qi >= 0) {
    rawPath.slice(qi + 1).split('&').forEach(kv => {
      const eq = kv.indexOf('=');
      if (eq < 0) query[decodeURIComponent(kv)] = '';
      else query[decodeURIComponent(kv.slice(0, eq))] = decodeURIComponent(kv.slice(eq + 1));
    });
  }
  const parts = String(path || '').replace(/^\/api\//, '').split('/').filter(Boolean);
  const head = parts[0] || '';
  if (head === 'version' && m === 'GET') return { v: _dataVersion };
  if (head === 'clients' && m === 'POST' && parts[1] === 'import') return _apiClientsImport(body);
  if (head === 'clients') return _apiClients(m, parts.slice(1), body);
  if (head === 'inventory' && m === 'POST' && parts[1] === 'import') return _apiInventoryImport(body);
  if (head === 'inventory' && m === 'GET' && parts[1] === 'export.csv') return _apiCsvInventory();
  if (head === 'inventory') return _apiInventory(m, parts.slice(1), body, query);
  if (head === 'quick-items') return _apiQuick(m, parts.slice(1), body);
  if (head === 'sales') return _apiSales(m, parts.slice(1), body, query);
  if (head === 'transactions') return _apiSales(m, parts.slice(1), body, query);
  if (head === 'void' && m === 'POST') return _apiVoid(body);
  if (head === 'returns' && m === 'POST') return _apiReturns(body);
  if (head === 'payments' && m === 'GET' && parts[1] === 'export.csv') return _apiCsvPayments();
  if (head === 'inventory' && m === 'GET' && parts[1] === 'export.csv') return _apiCsvInventory();
  if (head === 'payments') return _apiPayments(m, parts.slice(1), body);
  if (head === 'print-thermal' && m === 'POST') return _apiPrint(body);
  if (head === 'expenses') return _apiExpenses(m, parts.slice(1), body);
  if (head === 'petty-cash') return _apiPetty(m, body);
  if (head === 'suppliers') return _apiSuppliers(m, parts.slice(1), body);
  if (head === 'supplier-payments' && m === 'POST') return _apiSupplierPayments(body);
  if (head === 'supplier-payments' && m === 'PUT' && parts[1]) return _apiSupplierPaymentUpdate(parts[1], body);
  if (head === 'supplier-payments' && m === 'DELETE' && parts[1]) return _apiSupplierPaymentDelete(parts[1]);
  if (head === 'purchase-orders') return _apiPOs(m, parts.slice(1), body);
  if (head === 'stats' && m === 'GET') return _apiStats();
  if (head === 'reports' && m === 'GET' && parts[1] === 'export.csv') return _apiCsv(query);
  if (head === 'reports' && m === 'GET') return _apiReports(query);
  if (head === 'settings') return _apiSettings(m, body);
  if (head === 'audit' && m === 'GET') return _apiAudit(query);
  if (head === 'sms-reminders' && m === 'POST') return _apiSms();
  if (head === 'interest' && m === 'POST' && parts[1] === 'apply') return _apiInterestApply();
  if (head === 'backup' && parts[1] === 'export' && m === 'GET') return _apiBackupExport();
  if (head === 'backup' && parts[1] === 'import' && m === 'POST') return _apiBackupImport(body);
  if (head === 'alerts' && m === 'GET') {
    const rows = await _db().all('SELECT id, name, stock, lowStock, minStock, sellPrice, expiryDate FROM inventory', []);
    const items = rows.map(i => ({
      id: i.id, name: i.name, stock: i.stock || 0,
      lowStock: i.lowStock ?? i.minStock ?? 5,
      price: parseFloat(i.sellPrice || 0) || 0
    }));
    const out = items.filter(i => i.stock <= 0).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    const low = items.filter(i => i.stock > 0 && i.stock <= i.lowStock).sort((a, b) => a.stock - b.stock).slice(0, 100);
    // Expiring within 30 days (or already past): oldest date first.
    const soon = Date.now() + 30 * 86400000;
    const expiring = rows
      .filter(i => i.expiryDate && !isNaN(new Date(i.expiryDate + 'T00:00:00').getTime()) && new Date(i.expiryDate + 'T00:00:00').getTime() < soon)
      .map(i => ({ id: i.id, name: i.name, expiryDate: i.expiryDate, stock: i.stock || 0 }))
      .sort((a, b) => String(a.expiryDate).localeCompare(String(b.expiryDate)))
      .slice(0, 100);
    return { out, low, outCount: out.length, lowCount: low.length, expiring, expiringCount: expiring.length };
  }
  if (head === 'mobile-diag') return m === 'GET' ? [] : { success: true, stored: 0 };
  throw _apiErr(404, 'Not found');
}
