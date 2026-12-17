// LAN / mobile HTTP API as an express Router, backed directly by SQLite (db.js).
// Read endpoints load store rows from the database without touching the renderer, so the
// server keeps working with the window closed. The renderer dump is only a fallback when
// the native module is unavailable, and write endpoints still delegate business logic
// (invoice numbering, audit logs, stock) to the renderer via rendererExec.
const express = require('express');
const fs = require('fs');
const path = require('path');

const EXPENSE_CATS = ['Purchases','Utilities','Rent','Supplies','Transportation','Salaries','Marketing','Maintenance','Food','Other'];

// Rate is % per MONTH, prorated over whole days (min 1), matching desktop/mobile.
function lineInterest(sub, intRate, dateStr, todayStr) {
  const rate = parseFloat(intRate) || 0;
  if (sub <= 0 || rate <= 0) return 0;
  let days = Math.floor((new Date(todayStr) - new Date(dateStr || todayStr)) / 86400000);
  if (!isFinite(days) || days < 1) days = 1;
  return Math.round(sub * (rate / 100) * (days / 30) * 100) / 100;
}

const _offlineQueue = [];
function getOfflineQueue() { return _offlineQueue.slice(); }
function clearOfflineQueue() { _offlineQueue.length = 0; return { ok: true }; }

// Invoice-number allocation is serialized so two concurrent mobile sales can never
// mint the same INV- number. Two rules keep it safe:
//   1. `job` is the rejection handler too, so a failed sale still runs the next job.
//   2. the shared chain is reset to a resolved promise, so one failure can never
//      poison every later sale (previously the chain stayed rejected forever and
//      every subsequent mobile sale/return failed until the app restarted).
// The job's own rejection is still delivered to its caller.
let _invoiceMutex = Promise.resolve();
function enqueueInvoiceJob(job) {
  const run = _invoiceMutex.then(job, job);
  _invoiceMutex = run.then(() => {}, () => {});
  return run;
}

const _ipWhitelist = new Set();
const _ipBlacklist = new Set();

function getAccessControl() {
  return {
    whitelist: [..._ipWhitelist],
    blacklist: [..._ipBlacklist]
  };
}

function addToWhitelist(ip) {
  _ipWhitelist.add(ip);
  _ipBlacklist.delete(ip);
  return { success: true };
}

function removeFromWhitelist(ip) {
  _ipWhitelist.delete(ip);
  return { success: true };
}

function addToBlacklist(ip) {
  _ipBlacklist.add(ip);
  _ipWhitelist.delete(ip);
  return { success: true };
}

function removeFromBlacklist(ip) {
  _ipBlacklist.delete(ip);
  return { success: true };
}

const _rateBuckets = new Map();
let _rateSweep = 0;
function rateLimit(maxPerMin = 60) {
  return (req, res, next) => {
    const key = req.ip + req.path;
    const now = Date.now();
    // Opportunistic sweep: buckets are keyed per IP+path and were never removed, so
    // on a long-lived shop server every new caller leaked an entry forever.
    if (++_rateSweep % 500 === 0) {
      for (const [k, b] of _rateBuckets) if (now - b.start > 60000) _rateBuckets.delete(k);
    }
    const bucket = _rateBuckets.get(key);
    if (!bucket || now - bucket.start > 60000) {
      _rateBuckets.set(key, { start: now, count: 1 });
      return next();
    }
    bucket.count++;
    if (bucket.count > maxPerMin) {
      return res.status(429).json({ error: 'Too many requests. Please try again later.' });
    }
    next();
  };
}

// Free-text fields are stored verbatim. They used to be HTML-entity encoded on the
// way in, which permanently mangled real data ("LPG & rice" was stored as
// "LPG &amp; rice", and every later edit re-escaped it again). Angle brackets and
// control characters are still stripped so a stored value can never form markup;
// the rendererExec call sites below are already injection-safe because every value
// goes through JSON.stringify, and the UI escapes at render time.
function sanitize(str) {
  if (typeof str !== 'string') return '';
  // Walk the string instead of using a control-character regex class: angle
  // brackets are dropped so no tag can form, other control codes become spaces.
  let out = '';
  for (const ch of str) {
    if (ch === '<' || ch === '>') continue;
    const code = ch.charCodeAt(0);
    out += (code < 32 || code === 127) ? ' ' : ch;
  }
  return out.trim().slice(0, 500);
}

function validateAmount(v) {
  const n = parseFloat(v);
  return !isNaN(n) && isFinite(n) && n >= 0 && n <= 999999999;
}

function createLanApiRouter(deps) {
  const router = express.Router();

  // Monotonic dataset revision: bumped on every mutation below. Phones poll
  // /api/version first and skip the heavy endpoints when nothing changed.
  let _dataVersion = 0;
  function bump(info) {
    _dataVersion++;
    try { deps.notify(info); } catch (e) {}
  }
  
  router.use((req, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
      const duration = Date.now() - start;
      const level = res.statusCode >= 400 ? 'warn' : 'info';
      const msg = `${req.method} ${req.path} ${res.statusCode} ${duration}ms`;
      if (deps.logger) deps.logger[level](msg);
    });
    next();
  });
  
  router.use(rateLimit(deps.maxRatePerMin || 120));

  // Audit suffix naming the phone that performed a mobile write (" [Ana]").
  // Device names are sanitized at issue time; re-sanitized here for the
  // rendererExec JS-string contexts below.
  function devTag(req) {
    try {
      const n = req && req.device && req.device.name;
      if (!n) return '';
      return ' [' + String(n).replace(/['"`\\\n\r]/g, '').slice(0, 24) + ']';
    } catch (e) { return ''; }
  }

  // Device pairing: exchanges a short-lived 6-digit code (shown on the desktop)
  // for a per-device token. Intentionally unauthenticated; guarded by a tight per-IP
  // rate limit plus code expiry and a 5-guess burn on the main-process side.
  router.post('/api/pair', rateLimit(10), (req, res) => {
    try {
      if (typeof deps.redeemPairCode !== 'function') {
        return res.status(503).json({ success: false, error: 'Pairing not available' });
      }
      const r = deps.redeemPairCode(req.body && req.body.code, req.body && req.body.name);
      if (!r || !r.ok) return res.status(401).json({ success: false, error: (r && r.error) || 'Invalid or expired code' });
      if (typeof deps.onDevicesChanged === 'function') { try { deps.onDevicesChanged(); } catch (e) {} }
      res.json({ success: true, token: r.token, deviceId: r.deviceId || null, name: r.name || null, role: r.role || 'cashier', wsPort: r.wsPort || deps.wsPort || 3458 });
    } catch (err) { res.status(400).json({ success: false, error: 'Bad request' }); }
  });

  // QR-claim pairing: single-use claim from the desktop QR, same device-token result.
  router.post('/api/claim', rateLimit(10), (req, res) => {
    try {
      if (typeof deps.redeemClaim !== 'function') {
        return res.status(503).json({ success: false, error: 'Pairing not available' });
      }
      const r = deps.redeemClaim(req.body && req.body.claim, req.body && req.body.name);
      if (!r || !r.ok) return res.status(401).json({ success: false, error: (r && r.error) || 'Invalid or expired QR code' });
      if (typeof deps.onDevicesChanged === 'function') { try { deps.onDevicesChanged(); } catch (e) {} }
      res.json({ success: true, token: r.token, deviceId: r.deviceId || null, name: r.name || null, role: r.role || 'cashier', wsPort: r.wsPort || deps.wsPort || 3458 });
    } catch (err) { res.status(400).json({ success: false, error: 'Bad request' }); }
  });

  // LAN update distribution: serves this PC's staged update artifacts to peers.
  // Public release bytes (identical to GitHub) — intentionally outside auth.
  router.get('/update-dist/:file', (req, res) => {
    try {
      if (typeof deps.getUpdateDistFile !== 'function') return res.status(503).end();
      const fp = deps.getUpdateDistFile(req.params.file);
      if (!fp) return res.status(404).end();
      res.sendFile(fp, { dotfiles: 'deny' });
    } catch (e) { res.status(404).end(); }
  });

  router.use((req, res, next) => {
    if (req.path === '/api/health') return next();

    const authHeader = req.headers.authorization;
    const token = req.headers['x-auth-token'] || (authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null) || req.query.token;

    // House token or a per-device phone token (verifyToken dep preferred,
    // plain lanToken compare as fallback for older harnesses).
    let authed = false;
    try {
      if (typeof deps.verifyToken === 'function') {
        const v = deps.verifyToken(token);
        authed = !!(v && v.ok);
        if (authed && v.device) req.device = v.device;
      } else {
        authed = !!token && token === deps.lanToken;
      }
    } catch (e) { authed = false; }
    if (!authed) {
      return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
    }
    next();
  });
  
  // Role gate: cashier phones are limited to counter work (sales, payments,
  // catalog reads, printing). Everything sensitive is owner-only. The house
  // token and legacy sessions without device identity count as owner.
  const CASHIER_BLOCKED = [/^\/api\/stats/, /^\/api\/expenses/, /^\/api\/reports/, /^\/api\/payments\/export\.csv/, /^\/api\/inventory\/export\.csv/, /^\/api\/inventory\/import/, /^\/api\/settings\//, /^\/api\/sqlite\/enable/, /^\/api\/access-control/, /^\/api\/backups/, /^\/api\/audit/, /^\/api\/returns/, /^\/api\/inventory\/valuation/, /^\/api\/suppliers/, /^\/api\/purchase-orders/];
  router.use((req, res, next) => {
    try {
      const role = (req.device && req.device.role) || 'owner';
      if (role !== 'cashier') return next();
      if (req.method === 'POST' && (
        req.path === '/api/purchase-orders' ||
        req.path === '/api/supplier-payments' ||
        (req.path.startsWith('/api/inventory/') && req.path.endsWith('/photo'))
      )) {
        return res.status(403).json({ error: 'Forbidden', code: 'FORBIDDEN' });
      }
      // Diagnostics reads stay owner-only; every paired phone may still send.
      if (req.method === 'GET' && req.path === '/api/mobile-diag') {
        return res.status(403).json({ error: 'Forbidden', code: 'FORBIDDEN' });
      }
      // Deleting a client wipes their sales/payments: owner-only.
      if (req.method === 'DELETE' && req.path.startsWith('/api/clients/')) {
        return res.status(403).json({ error: 'Forbidden', code: 'FORBIDDEN' });
      }
      // Record-rewriting and money-out writes: owner-only. Everyday counter
      // writes (sales, payments, stocktake, photos, client add) stay open.
      if ((req.method === 'PUT' || req.method === 'DELETE') && (
        req.path.startsWith('/api/payments/') ||
        req.path.startsWith('/api/expenses/') ||
        req.path.startsWith('/api/transactions/') ||
        req.path.startsWith('/api/sales/') ||
        req.path.startsWith('/api/supplier-payments/') ||
        req.path === '/api/settings'
      )) {
        return res.status(403).json({ error: 'Forbidden', code: 'FORBIDDEN' });
      }
      if (req.method === 'POST' && (
        req.path === '/api/void' ||
        req.path === '/api/suppliers' ||
        req.path === '/api/petty-cash' ||
        req.path === '/api/sms-reminders' ||
        (req.path.startsWith('/api/purchase-orders/') && req.path.endsWith('/receive'))
      )) {
        return res.status(403).json({ error: 'Forbidden', code: 'FORBIDDEN' });
      }
      if (CASHIER_BLOCKED.some(re => re.test(req.path))) {
        return res.status(403).json({ error: 'Forbidden', code: 'FORBIDDEN' });
      }
    } catch (e) {}
    next();
  });

  router.use((req, res, next) => {
    const clientIp = req.ip || req.connection.remoteAddress;
    
    if (_ipBlacklist.has(clientIp)) {
      return res.status(403).json({ error: 'Forbidden', code: 'FORBIDDEN' });
    }
    
    if (_ipWhitelist.size > 0 && !_ipWhitelist.has(clientIp)) {
      return res.status(403).json({ error: 'Forbidden', code: 'FORBIDDEN' });
    }
    
    next();
  });

  const active = (t) => t.status !== 'voided' && t.status !== 'interest';
  const dayTotal = (arr, f) => arr.filter(f).reduce((s, x) => s + (x.amount || x.grandTotal || 0), 0);
  // Desktop sale lines keep the quantity in `name` (a numeric string) and the
  // product label in `description`; phone-created lines also carry `qty`.
  // Reports, returns, and stock movements must understand both shapes or a
  // desktop sale of 3 pieces is counted/restocked as 1.
  function itemQty(it) {
    it = it || {};
    const q = parseFloat(it.qty);
    if (Number.isFinite(q) && q > 0) return Math.round(q * 1000) / 1000;
    const m = String(it.qtyName || it.name || '').trim().match(/^(?:\d+(?:\.\d+)?|\.\d+)/);
    if (m) { const k = parseFloat(m[0]); if (Number.isFinite(k) && k > 0) return Math.round(k * 1000) / 1000; }
    return 1;
  }
  // Return lines are stored with negative quantities; when counting how many
  // units are still returnable we need their absolute size.
  function lineQtyAbs(it) {
    it = it || {};
    const q = parseFloat(it.qty);
    if (Number.isFinite(q) && q !== 0) return Math.round(Math.abs(q) * 1000) / 1000;
    const m = String(it.qtyName || it.name || '').trim().match(/^-?(?:\d+(?:\.\d+)?|\.\d+)/);
    if (m) { const k = parseFloat(m[0]); if (Number.isFinite(k) && k !== 0) return Math.round(Math.abs(k) * 1000) / 1000; }
    return 1;
  }
  // Signed quantity for void/stock-reversal paths: returns carry negative
  // quantities, so adding the sign is what un-restocks them correctly.
  function signedQty(it) {
    it = it || {};
    const q = parseFloat(it.qty);
    if (Number.isFinite(q) && q !== 0) return Math.round(q * 1000) / 1000;
    const m = String(it.qtyName || it.name || '').trim().match(/^-?(?:\d+(?:\.\d+)?|\.\d+)/);
    if (m) { const k = parseFloat(m[0]); if (Number.isFinite(k) && k !== 0) return Math.round(k * 1000) / 1000; }
    return 1;
  }
  const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
  function normalizeVatRate(val) {
    let r = parseFloat(val) || 0;
    if (r > 1) r = r / 100;
    return r > 0 ? r : 0;
  }
  function calcCogs(txns, invRows) {
    const byId = {}, byName = {};
    for (const i of (invRows || [])) {
      if (i.id != null) byId[String(i.id)] = parseFloat(i.costPrice) || 0;
      if (i.name) byName[String(i.name).trim().toLowerCase()] = parseFloat(i.costPrice) || 0;
    }
    let total = 0;
    for (const t of (txns || [])) {
      for (const it of (t.items || [])) {
        const q = signedQty(it);
        let uc = parseFloat(it.costPrice);
        if (!isFinite(uc)) {
          if (it.invId != null && byId[String(it.invId)] !== undefined) uc = byId[String(it.invId)];
          else uc = byName[String(it.description || it.name || '').trim().toLowerCase()] || 0;
        }
        total += q * (uc || 0);
      }
    }
    return r2(total);
  }
  function txnDebtAdded(t) {
    if (!t || !t.clientId) return 0;
    const added = t.balanceAdded !== undefined ? !!t.balanceAdded : (t.paymentMethod !== 'Cash');
    if (!added) return 0;
    const paid = parseFloat(t.amountPaid);
    if (isFinite(paid) && paid > 0) return Math.max(0, r2((t.grandTotal || 0) - paid));
    return t.grandTotal || 0;
  }
  // Local calendar date — matches the renderer's today() so mobile and desktop
  // aggregates agree even between midnight and 8 AM (PH is UTC+8).
  const localDate = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const todayStr = () => localDate(new Date());

  // Rows for the named stores: straight from SQLite, or from the renderer dump as a fallback.
  async function load(...names) {
    const info = await deps.db.init(deps.userDataPath());
    if (info && info.ok) {
      const out = {};
      for (const n of names) out[n] = await deps.db.all(n);
      return out;
    }
    if (!deps.rendererReady()) throw Object.assign(new Error('Window not ready'), { status: 503 });
    const dump = await deps.getRendererDump();
    const out = {};
    for (const n of names) out[n] = dump[n] || [];
    return out;
  }

  const log = (...a) => { if (deps.logger && typeof deps.logger.error === 'function') deps.logger.error(...a); };

  function wrap(fn) {
    return (req, res) => fn(req, res).catch((err) => {
      log('lanApi ' + req.path + ' failed: ' + (err && err.message ? err.message : err));
      let status = 500;
      let code = 'INTERNAL_ERROR';
      const msg = (err && err.message) || 'Internal server error';
      if (err && err.status) {
        status = err.status;
        if (status === 400) code = 'VALIDATION_ERROR';
        else if (status === 404) code = 'NOT_FOUND';
        else if (status === 429) code = 'RATE_LIMITED';
        else if (status === 503) code = 'SERVICE_UNAVAILABLE';
      } else if (msg && /validation|invalid/i.test(msg)) {
        status = 400; code = 'VALIDATION_ERROR';
      } else if (msg && /not found/i.test(msg)) {
        status = 404; code = 'NOT_FOUND';
      }
      res.status(status).json({ error: msg, code, status });
    });
  }

  router.get('/api/clients', wrap(async (req, res) => {
    const list = (await load('clients')).clients || [];
    res.json(list.map(c => ({ ...c, creditLimit: parseFloat(c.creditLimit) || 0, redeemedDiscount: parseFloat(c.redeemedDiscount) || 0 })));
  }));

  // Client add/edit from phones (counter work: names, phones, addresses).
  // Balance is set as opening debt on create and may be corrected on edit;
  // normal sales/payments remain the automatic source of balance changes.
  router.post('/api/clients', wrap(async (req, res) => {
    const b = req.body || {};
    const name = String(b.name || '').trim();
    if (!name) return res.status(400).json({ error: 'Client name required' });
    if (name.length > 80) return res.status(400).json({ error: 'Name too long (max 80)' });
    // Opening debt is a money value: cashier phones may add the client but not
    // invent a balance. (Balance changes from sales/payments remain automatic.)
    const isCashier = ((req.device && req.device.role) || 'owner') === 'cashier';
    const opening = parseFloat(b.balance);
    if (isCashier && isFinite(opening) && Math.abs(opening) > 0.004) {
      return res.status(403).json({ error: 'Only the owner can set an opening balance', code: 'FORBIDDEN' });
    }
    if (!deps.rendererReady()) return res.status(503).json({ error: 'Window not ready' });
    const rawLimit = parseFloat(b.creditLimit);
    const creditLimit = !isCashier && isFinite(rawLimit) && rawLimit > 0 ? Math.min(1e9, r2(rawLimit)) : 0;
    const rec = {
      name, phone: String(b.phone || '').trim().slice(0, 20),
      address: String(b.address || '').trim().slice(0, 200),
      balance: isCashier ? 0 : (isFinite(opening) ? Math.max(-1e9, Math.min(1e9, opening)) : 0),
      creditLimit,
      dueDate: String(b.dueDate || '').slice(0, 10),
      isSC: !!b.isSC, isPWD: !!b.isPWD, createdAt: new Date().toISOString()
    };
    const id = JSON.parse(await deps.rendererExec(`JSON.stringify(await dbAdd('clients', ${JSON.stringify(rec)}))`));
    try { await deps.rendererExec(`(async()=>{try{await logAudit('client-add','Added client ' + ${JSON.stringify(name)} + ${JSON.stringify(devTag(req))});}catch(e){}})()`); } catch (e) {}
    deps.notify({ source: 'api', kind: 'client' });
    res.json({ success: true, id });
  }));

  router.put('/api/clients/:id', wrap(async (req, res) => {
    const b = req.body || {};
    const name = String(b.name || '').trim();
    if (!name) return res.status(400).json({ error: 'Client name required' });
    if (name.length > 80) return res.status(400).json({ error: 'Name too long (max 80)' });
    if (!deps.rendererReady()) return res.status(503).json({ error: 'Window not ready' });
    // Balance and credit-limit changes are owner-only. Cashier edits still
    // save the contact fields, but any balance/creditLimit they send is ignored.
    const isCashier = ((req.device && req.device.role) || 'owner') === 'cashier';
    const rawBalance = parseFloat(b.balance);
    const hasBalance = b.balance !== undefined && b.balance !== null && b.balance !== '' && isFinite(rawBalance);
    const balance = hasBalance ? Math.max(-1e9, Math.min(1e9, rawBalance)) : null;
    const setBalance = hasBalance && !isCashier ? `c.balance=${JSON.stringify(balance)};` : '';
    const hasLimit = b.creditLimit !== undefined && b.creditLimit !== null && b.creditLimit !== '';
    const rawLimit = parseFloat(b.creditLimit);
    const creditLimit = hasLimit ? (isFinite(rawLimit) && rawLimit > 0 ? Math.min(1e9, r2(rawLimit)) : 0) : null;
    const setLimit = hasLimit && !isCashier ? `c.creditLimit=${JSON.stringify(creditLimit)};` : '';
    const ok = JSON.parse(await deps.rendererExec(`JSON.stringify(await (async()=>{const c=await dbGet('clients',${JSON.stringify(req.params.id)});if(!c)return false;c.name=${JSON.stringify(name)};c.phone=${JSON.stringify(String(b.phone || '').trim().slice(0, 20))};c.address=${JSON.stringify(String(b.address || '').trim().slice(0, 200))};c.dueDate=${JSON.stringify(String(b.dueDate || '').slice(0, 10))};c.isSC=${!!b.isSC};c.isPWD=${!!b.isPWD};${setBalance}${setLimit}await dbPut('clients',c);return true;})())`));
    if (!ok) return res.status(404).json({ error: 'Client not found' });
    try { await deps.rendererExec(`(async()=>{try{await logAudit('client-edit','Updated client ' + ${JSON.stringify(name)} + ${JSON.stringify(devTag(req))});}catch(e){}})()`); } catch (e) {}
    deps.notify({ source: 'api', kind: 'client' });
    res.json({ success: true });
  }));

  // Delete a client. Without ?force it refuses clients that still have a balance
  // or history; with force (the phone asks first) it also removes their sales and
  // payments, mirroring desktop "Delete client".
  router.delete('/api/clients/:id', wrap(async (req, res) => {
    if (!deps.rendererReady()) return res.status(503).json({ error: 'Window not ready' });
    const force = !!(req.body && req.body.force);
    const r = JSON.parse(await deps.rendererExec(`JSON.stringify(await (async()=>{
      const c=await dbGet('clients',${JSON.stringify(req.params.id)});
      if(!c)return {ok:false,error:'Client not found',code:404};
      const txns=await dbAll('transactions');
      const pays=await dbAll('payments');
      const hasTx=txns.some(t=>String(t.clientId)===String(c.id));
      const hasPay=pays.some(p=>String(p.clientId)===String(c.id));
      if(!${force}&&(hasTx||hasPay||(c.balance||0)!==0))return {ok:false,error:'Client has a balance or history',code:400};
      await dbDel('clients',c.id);
      if(${force}){
        for(const t of txns){if(String(t.clientId)===String(c.id))await dbDel('transactions',t.id);}
        for(const p of pays){if(String(p.clientId)===String(c.id))await dbDel('payments',p.id);}
      }
      return {ok:true};
    })())`));
    if (!r || !r.ok) return res.status((r && r.code) || 400).json({ success: false, error: (r && r.error) || 'Delete failed' });
    try { await deps.rendererExec(`(async()=>{try{await logAudit('client-delete','Mobile client delete' + ${JSON.stringify(devTag(req))});}catch(e){}})()`); } catch (e) {}
    deps.notify({ source: 'api', kind: 'client' });
    res.json({ success: true });
  }));

  // Client history: profile + recent sales + payments for the timeline and
  // the shareable statement of account.
  router.get('/api/clients/:id/history', wrap(async (req, res) => {
    const dump = await load('clients', 'transactions', 'payments');
    const c = (dump.clients || []).find(x => String(x.id) === String(req.params.id));
    if (!c) return res.status(404).json({ error: 'Client not found' });
    const sales = (dump.transactions || [])
      .filter(t => String(t.clientId) === String(c.id))
      .sort((a, b) => String(b.date || b.createdAt || '').localeCompare(String(a.date || a.createdAt || '')))
      .slice(0, 100)
      .map(t => ({
        id: t.id, invoiceNo: t.invoiceNo, date: t.date, createdAt: t.createdAt || '', grandTotal: t.grandTotal, paymentMethod: t.paymentMethod, status: t.status,
        items: (t.items || []).map(i => ({
          date: i.date || '', description: i.description || i.name || 'Item', qty: lineQtyAbs(i),
          name: i.name || '', qtyName: i.qtyName || '',
          unitCost: i.unitCost ?? i.price ?? 0, amount: i.amount || 0,
          intRate: i.intRate || 0, variantName: i.variantName || null
        }))
      }));
    const pays = (dump.payments || [])
      .filter(p => String(p.clientId) === String(c.id))
      .sort((a, b) => String(b.date || b.createdAt || '').localeCompare(String(a.date || a.createdAt || '')))
      .slice(0, 100)
      .map(p => ({ id: p.id, date: p.date, amount: p.amount, type: p.type, referenceNo: p.referenceNo || '' }));
    res.json({
      client: { id: c.id, name: c.name, phone: c.phone, address: c.address, balance: c.balance || 0, creditLimit: parseFloat(c.creditLimit) || 0, dueDate: c.dueDate || '', loyaltyPoints: c.loyaltyPoints || 0, redeemedDiscount: parseFloat(c.redeemedDiscount) || 0, isSC: !!c.isSC, isPWD: !!c.isPWD },
      sales, payments: pays
    });
  }));

  // Loyalty redemption: 100 points = ₱1 off, banked as redeemedDiscount like
  // the desktop (applied to the client's next sale there).
  router.post('/api/clients/:id/redeem', wrap(async (req, res) => {
    if (!deps.rendererReady()) return res.status(503).json({ error: 'Window not ready' });
    const r = JSON.parse(await deps.rendererExec(`JSON.stringify(await (async()=>{
      const c=await dbGet('clients',${JSON.stringify(req.params.id)});
      if(!c)return {ok:false,error:'Client not found'};
      const pts=c.loyaltyPoints||0;
      if(pts<100)return {ok:false,error:'Need at least 100 points to redeem'};
      const discountAmount=Math.floor(pts/100), pointsToRedeem=discountAmount*100;
      c.loyaltyPoints=pts-pointsToRedeem;
      c.redeemedDiscount=(c.redeemedDiscount||0)+discountAmount;
      await dbPut('clients',c);
      return {ok:true,points:pointsToRedeem,discount:discountAmount,remaining:c.loyaltyPoints};
    })())`));
    if (!r || !r.ok) return res.status(r && r.error === 'Client not found' ? 404 : 400).json({ success: false, error: (r && r.error) || 'Redeem failed' });
    try { await deps.rendererExec(`(async()=>{try{await logAudit('loyalty-redeem',${JSON.stringify('redeemed ' + r.points + ' points')} + ${JSON.stringify(devTag(req))});}catch(e){}})()`); } catch (e) {}
    deps.notify({ source: 'api', kind: 'loyalty' });
    res.json({ success: true, points: r.points, discount: r.discount, remaining: r.remaining });
  }));

  router.get('/api/inventory', wrap(async (req, res) => {
    const dump = await load('inventory');
    res.json((dump.inventory || []).map(i => ({
      id: i.id, name: i.name, price: parseFloat(i.sellPrice || i.price || 0) || 0,
      stock: i.stock || 0, lowStock: i.lowStock ?? i.minStock ?? 5,
      hasImage: !!i.image,
      sku: i.sku || '', barcode: i.barcode || '',
      category: i.category || '', costPrice: parseFloat(i.costPrice || 0) || 0, unit: i.unit || 'pcs', expiryDate: i.expiryDate || '', variants: i.variants || [], createdAt: i.createdAt
    })).sort((a, b) => (a.name || '').localeCompare(b.name || '')));
  }));

  // Inventory valuation totals for the phone stock overview. Money figures:
  // owner-only (role gate below).
  router.get('/api/inventory/valuation', wrap(async (req, res) => {
    const dump = await load('inventory');
    let cost = 0, retail = 0, units = 0;
    for (const i of (dump.inventory || [])) {
      const st = i.stock || 0;
      cost += st * (parseFloat(i.costPrice) || 0);
      retail += st * (parseFloat(i.sellPrice || i.price) || 0);
      units += st;
    }
    res.json({
      items: (dump.inventory || []).length, units,
      costValue: Math.round(cost * 100) / 100,
      retailValue: Math.round(retail * 100) / 100
    });
  }));

  function cleanInvInput(b) {
    b = b || {};
    const variants = Array.isArray(b.variants)
      ? b.variants.filter(v => v && String(v.name || '').trim()).slice(0, 50)
        .map(v => {
          const out = { name: String(v.name).trim().slice(0, 40), stock: Math.max(0, parseInt(v.stock) || 0) };
          const vp = parseFloat(v.price);
          if (isFinite(vp) && vp > 0) out.price = r2(vp);
          const vb = String(v.barcode || '').trim().slice(0, 40);
          if (vb) out.barcode = vb;
          return out;
        })
      : [];
    const stock = variants.length
      ? variants.reduce((s, v) => s + v.stock, 0)
      : Math.max(0, parseInt(b.stock) || 0);
    return {
      name: String(b.name || '').trim(),
      sku: String(b.sku || '').trim().slice(0, 40),
      barcode: String(b.barcode || '').trim().slice(0, 40),
      category: String(b.category || '').trim().slice(0, 40),
      sellPrice: Math.max(0, parseFloat(b.sellPrice ?? b.price) || 0),
      costPrice: Math.max(0, parseFloat(b.costPrice) || 0),
      stock,
      minStock: (v => isNaN(v) ? 5 : Math.max(0, v))(parseInt(b.minStock ?? b.lowStock)),
      lowStock: (v => isNaN(v) ? 5 : Math.max(0, v))(parseInt(b.lowStock ?? b.minStock)),
      unit: String(b.unit || 'pcs').trim().slice(0, 12) || 'pcs',
      variants: variants.length ? variants : undefined,
      expiryDate: String(b.expiryDate || '').slice(0, 10)
    };
  }

  router.post('/api/inventory/import', wrap(async (req, res) => {
    const list = (req.body && req.body.items) || [];
    if (!Array.isArray(list) || !list.length) return res.status(400).json({ error: 'No items to import' });
    if (list.length > 2000) return res.status(400).json({ error: 'Too many rows (max 2000)' });
    if (!deps.rendererReady()) return res.status(503).json({ error: 'Window not ready' });
    const dump = await load('inventory');
    const all = dump.inventory || [];
    const seenName = new Set(all.map(i => String(i.name || '').trim().toLowerCase()).filter(Boolean));
    const seenSku = new Set(all.map(i => String(i.sku || '').trim().toLowerCase()).filter(Boolean));
    const seenBar = new Set(all.map(i => String(i.barcode || '').trim()).filter(Boolean));
    const toAdd = [];
    let skipped = 0;
    const now = new Date().toISOString();
    for (const row of list) {
      const rec = cleanInvInput(row);
      const nk = rec.name.toLowerCase();
      const sk = rec.sku.toLowerCase();
      if (!rec.name || rec.name.length > 80 || seenName.has(nk) || (sk && seenSku.has(sk)) || (rec.barcode && seenBar.has(rec.barcode))) {
        skipped++; continue;
      }
      seenName.add(nk);
      if (sk) seenSku.add(sk);
      if (rec.barcode) seenBar.add(rec.barcode);
      rec.createdAt = now;
      toAdd.push(rec);
    }
    if (toAdd.length) {
      await deps.rendererExec(`(async()=>{for(const rec of ${JSON.stringify(toAdd)})await dbAdd('inventory',rec);try{await logAudit('inventory-import','Imported ' + ${toAdd.length} + ' inventory items (${skipped} skipped)${devTag(req)}');}catch(e){}})()`);
    }
    deps.notify({ source: 'api', kind: 'inventory' });
    res.json({ success: true, added: toAdd.length, skipped });
  }));

  // Item add/edit from phones. Duplicates rejected like the desktop
  // (name/sku/barcode); stock changes audit-logged with before → after.
  router.post('/api/inventory', wrap(async (req, res) => {
    const rec = cleanInvInput(req.body);
    if (!rec.name) return res.status(400).json({ error: 'Item name required' });
    if (rec.name.length > 80) return res.status(400).json({ error: 'Name too long (max 80)' });
    const dump = await load('inventory');
    const all = dump.inventory || [];
    const dup = all.find(i => String(i.name || '').trim().toLowerCase() === rec.name.toLowerCase())
      || (rec.sku && all.find(i => i.sku && String(i.sku).toLowerCase() === rec.sku.toLowerCase()))
      || (rec.barcode && all.find(i => i.barcode && i.barcode === rec.barcode));
    if (dup) return res.status(400).json({ error: 'Duplicate item, SKU or barcode' });
    if (!deps.rendererReady()) return res.status(503).json({ error: 'Window not ready' });
    rec.createdAt = new Date().toISOString();
    const id = JSON.parse(await deps.rendererExec(`JSON.stringify(await dbAdd('inventory', ${JSON.stringify(rec)}))`));
    try { await deps.rendererExec(`(async()=>{try{await logAudit('inventory','New item: ' + ${JSON.stringify(rec.name)} + ${JSON.stringify(devTag(req))});}catch(e){}})()`); } catch (e) {}
    deps.notify({ source: 'api', kind: 'inventory' });
    res.json({ success: true, id });
  }));

  router.put('/api/inventory/:id', wrap(async (req, res) => {
    const rec = cleanInvInput(req.body);
    if (!rec.name) return res.status(400).json({ error: 'Item name required' });
    if (rec.name.length > 80) return res.status(400).json({ error: 'Name too long (max 80)' });
    const dump = await load('inventory');
    const all = dump.inventory || [];
    const self = all.find(i => String(i.id) === String(req.params.id));
    if (!self) return res.status(404).json({ error: 'Item not found' });
    const dup = all.find(i => String(i.id) !== String(req.params.id) && (
      String(i.name || '').trim().toLowerCase() === rec.name.toLowerCase()
      || (rec.sku && i.sku && String(i.sku).toLowerCase() === rec.sku.toLowerCase())
      || (rec.barcode && i.barcode && i.barcode === rec.barcode)));
    if (dup) return res.status(400).json({ error: 'Duplicate item, SKU or barcode' });
    if (!deps.rendererReady()) return res.status(503).json({ error: 'Window not ready' });
    const before = self.stock || 0;
    const r = JSON.parse(await deps.rendererExec(`JSON.stringify(await (async()=>{
      const e=await dbGet('inventory',${JSON.stringify(req.params.id)});
      if(!e)return false;
      const upd=${JSON.stringify(rec)};
      upd.id=e.id; upd.createdAt=e.createdAt; upd.image=e.image;
      await dbPut('inventory',upd); return true;
    })())`));
    if (!r) return res.status(404).json({ error: 'Item not found' });
    if (before !== rec.stock) {
      try { await deps.rendererExec(`(async()=>{try{await logAudit('inventory',${JSON.stringify(self.name || '')} + ': stock ' + ${before} + ' → ' + ${rec.stock} + ' (adj: ' + ${rec.stock - before} + ')' + ${JSON.stringify(devTag(req))});}catch(e){}})()`); } catch (e) {}
    }
    deps.notify({ source: 'api', kind: 'inventory' });
    res.json({ success: true });
  }));

  // Thumbnails on demand: photos ride here instead of inside every list
  // payload, so refreshes stay small and only new items are fetched.
  router.get('/api/inventory/images', wrap(async (req, res) => {    const ids = String(req.query.ids || '').split(',').map(s => s.trim()).filter(Boolean).slice(0, 200);
    if (!ids.length) return res.json({});
    const dump = await load('inventory');
    const byId = {};
    (dump.inventory || []).forEach(i => { byId[String(i.id)] = i; });
    const out = {};
    for (const id of ids) out[id] = (byId[id] && byId[id].image) || null;
    res.json(out);
  }));

  // Stock alerts for phones: out-of-stock first, then lowest stock.
  // Counter-visible, so cashier-allowed.
  router.get('/api/alerts', wrap(async (req, res) => {
    const dump = await load('inventory');
    const items = (dump.inventory || []).map(i => ({
      id: i.id, name: i.name, stock: i.stock || 0,
      lowStock: i.lowStock ?? i.minStock ?? 5,
      price: parseFloat(i.sellPrice || i.price || 0) || 0
    }));
    const out = items.filter(i => i.stock <= 0).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    const low = items.filter(i => i.stock > 0 && i.stock <= i.lowStock).sort((a, b) => a.stock - b.stock).slice(0, 100);
    res.json({ out, low, outCount: out.length, lowCount: low.length });
  }));

  // Dataset revision for the refresh diet: phones skip every heavy endpoint
  // when this matches their cached copy. Counter-visible metadata.
  router.get('/api/version', wrap(async (req, res) => {
    res.json({ v: _dataVersion });
  }));

  // Phone diagnostics:Ring buffer persisted to userData, mirrored to desktop
  // logs. POST is open to every paired phone (broken phones need it most);
  // reading is owner-only (role gate below).
  const DIAG_MAX_KEEP = 200;
  function diagFile() {
    try { return path.join(deps.userDataPath(), 'mobile-diag.json'); } catch (e) { return null; }
  }
  router.post('/api/mobile-diag', wrap(async (req, res) => {
    const entries = (req.body && req.body.entries) || [];
    if (!Array.isArray(entries) || !entries.length) return res.status(400).json({ error: 'entries required' });
    const who = (req.device && req.device.name) || 'phone';
    const clean = entries.slice(0, 20).map(e => ({
      at: String((e && e.at) || '').slice(0, 40),
      kind: String((e && e.kind) || 'error').slice(0, 20),
      message: String((e && e.message) || '').slice(0, 500),
      device: who, receivedAt: new Date().toISOString()
    }));
    try {
      const fp = diagFile();
      let kept = [];
      if (fp && fs.existsSync(fp)) { try { kept = JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) {} }
      if (!Array.isArray(kept)) kept = [];
      kept = kept.concat(clean).slice(-DIAG_MAX_KEEP);
      if (fp) fs.writeFileSync(fp, JSON.stringify(kept));
    } catch (e) {}
    try { if (deps.logger) deps.logger.warn('mobile-diag [' + who + ']: ' + clean.map(c => c.kind + ': ' + c.message).join(' | ').slice(0, 500)); } catch (e) {}
    res.json({ success: true, stored: clean.length });
  }));
  router.get('/api/mobile-diag', wrap(async (req, res) => {
    try {
      const fp = diagFile();
      if (!fp || !fs.existsSync(fp)) return res.json([]);
      const kept = JSON.parse(fs.readFileSync(fp, 'utf8'));
      res.json(Array.isArray(kept) ? kept.slice(-100) : []);
    } catch (e) { res.json([]); }
  }));

  router.get('/api/transactions', wrap(async (req, res) => {
    const dump = await load('transactions');
    const limit = Math.min(parseInt(req.query.limit) || 200, 500);
    const offset = Math.max(0, parseInt(req.query.offset) || 0);
    const list = (dump.transactions || [])
      .sort((a, b) => String(b.date || b.createdAt || '').localeCompare(String(a.date || a.createdAt || '')))
      .slice(offset, offset + limit)
      .map(t => ({
        id: t.id, invoiceNo: t.invoiceNo, clientName: t.clientName, paymentMethod: t.paymentMethod,
        date: t.date, createdAt: t.createdAt, grandTotal: t.grandTotal, subtotal: t.subtotal,
        totalInterest: t.totalInterest, discount: t.discount, scDiscount: t.scDiscount,
        amountPaid: parseFloat(t.amountPaid) || 0, balanceAdded: !!t.balanceAdded,
        vatExclusive: parseFloat(t.vatExclusive) || 0, vatAmount: parseFloat(t.vatAmount) || 0, vatRate: parseFloat(t.vatRate) || 0,
        status: t.status, items: (t.items || []).length,
        itemNames: (t.items || []).map(i => i.description || i.name || '').filter(Boolean).join(', ')
      }));
    res.json(list);
  }));

  router.get('/api/stats', wrap(async (req, res) => {
    const dump = await load('transactions', 'expenses', 'payments', 'clients', 'inventory');
    const tStr = todayStr();
    const mStr = tStr.slice(0, 7);
    const inv = dump.inventory || [];
    const todayTx = (dump.transactions || []).filter(t => t.date === tStr && active(t));
    const monthTx = (dump.transactions || []).filter(t => (t.date || '').startsWith(mStr) && active(t));
    const todaySales = todayTx.reduce((s, t) => s + (t.grandTotal || 0), 0);
    const todayExpTotal = dayTotal(dump.expenses || [], e => e.date === tStr);
    const todayPayTotal = dayTotal(dump.payments || [], p => p.date === tStr);
    const todayCogs = calcCogs(todayTx, inv);
    const totalUtang = (dump.clients || []).reduce((s, c) => s + (c.balance || 0), 0);
    const lowStock = inv.filter(i => (i.stock || 0) <= (i.lowStock ?? i.minStock ?? 5));
    const monthSales = monthTx.reduce((s, t) => s + (t.grandTotal || 0), 0);
    const monthPay = dayTotal(dump.payments || [], p => (p.date || '').startsWith(mStr));
    const monthExp = dayTotal(dump.expenses || [], e => (e.date || '').startsWith(mStr));
    const monthCogs = calcCogs(monthTx, inv);
    const refundAbs = (t) => Math.abs(t.grandTotal || 0);
    const todayRefunds = (dump.transactions || []).filter(t => t.date === tStr && t.status === 'return').reduce((s, t) => s + refundAbs(t), 0);
    const monthRefunds = (dump.transactions || []).filter(t => (t.date || '').startsWith(mStr) && t.status === 'return').reduce((s, t) => s + refundAbs(t), 0);
    res.json({
      clients: (dump.clients || []).length,
      inventory: inv.length,
      totalUtang, lowStockCount: lowStock.length,
      todaySales, todayExpenses: todayExpTotal, todayCogs, todayCollected: todayPayTotal,
      todayProfit: r2(todaySales - todayCogs - todayExpTotal),
      todayRefunds, monthRefunds,
      monthSales, monthCollected: monthPay, monthExpenses: monthExp, monthCogs,
      monthProfit: r2(monthSales - monthCogs - monthExp),
      recent: (dump.transactions || [])
        .filter(t => active(t))
        .sort((a, b) => String(b.date || b.createdAt || '').localeCompare(String(a.date || a.createdAt || '')))
        .slice(0, 5)
        .map(t => ({ invoiceNo: t.invoiceNo, clientName: t.clientName, grandTotal: t.grandTotal, date: t.date }))
    });
  }));

  router.get('/api/expenses', wrap(async (req, res) => {
    const dump = await load('expenses');
    const list = (dump.expenses || [])
      .sort((a, b) => String(b.date || b.createdAt || '').localeCompare(String(a.date || a.createdAt || '')))
      .map(e => ({ id: e.id, date: e.date, category: e.category, description: e.description, amount: e.amount, payee: e.payee, createdAt: e.createdAt }));
    res.json(list);
  }));

  router.post('/api/expenses', wrap(async (req, res) => {
    if (req.query.offline === 'true') {      _offlineQueue.push({ type: 'expense', body: req.body, timestamp: Date.now() });
      return res.json({ success: true, queued: true, queueLength: _offlineQueue.length });
    }
    if (!deps.rendererReady()) return res.status(503).json({ error: 'Window not ready' });
    const { description, amount, category, date, payee } = req.body;
    if (!validateAmount(amount)) return res.status(400).json({ error: 'Valid amount required (0-999999999)' });
    const amountNum = Math.round((parseFloat(amount) || 0) * 100) / 100;
    if (amountNum <= 0) return res.status(400).json({ error: 'Amount must be greater than 0' });
    const cat = EXPENSE_CATS.includes(category) ? category : 'Other';
    const safeDesc = sanitize(description);
    const safePayee = sanitize(payee);
    const safeDate = sanitize(date) || todayStr();
    await deps.rendererExec(`
      (async () => {
        await dbAdd('expenses', { date: ${JSON.stringify(safeDate)}, category: ${JSON.stringify(cat)}, description: ${JSON.stringify(safeDesc)}, amount: ${amountNum}, payee: ${JSON.stringify(safePayee)}, createdAt: new Date().toISOString() });
        try { await logAudit('expense-add', ${JSON.stringify(cat)} + ': ₱' + (${amountNum}).toFixed(2) + ' - ' + ${JSON.stringify(safeDesc)} + ${JSON.stringify(devTag(req))}); } catch (e) {}
      })()
    `);
    bump({ source: 'api', kind: 'expense' });
    res.json({ success: true });
  }));

  // Expense edit/delete. Owner-only (money records).
  router.put('/api/expenses/:id', wrap(async (req, res) => {
    const b = req.body || {};
    const amountNum = Math.round((parseFloat(b.amount) || 0) * 100) / 100;
    if (!validateAmount(amountNum) || amountNum <= 0) return res.status(400).json({ error: 'Valid amount required' });
    if (!deps.rendererReady()) return res.status(503).json({ error: 'Window not ready' });
    const ok = JSON.parse(await deps.rendererExec(`JSON.stringify(await (async()=>{
      const e=await dbGet('expenses',${JSON.stringify(req.params.id)});
      if(!e)return false;
      if(${JSON.stringify(b.description !== undefined)})e.description=${JSON.stringify(sanitize(b.description))};
      e.amount=${amountNum};
      if(${JSON.stringify(b.category !== undefined)})e.category=${JSON.stringify(EXPENSE_CATS.includes(b.category) ? b.category : 'Other')};
      if(${JSON.stringify(b.date !== undefined)})e.date=${JSON.stringify(sanitize(b.date))}||e.date||${JSON.stringify(todayStr())};
      if(${JSON.stringify(b.payee !== undefined)})e.payee=${JSON.stringify(sanitize(b.payee))};
      await dbPut('expenses',e);return true;
    })())`));
    if (!ok) return res.status(404).json({ error: 'Expense not found' });
    try { await deps.rendererExec(`(async()=>{try{await logAudit('expense-edit','Mobile expense edit' + ${JSON.stringify(devTag(req))});}catch(e){}})()`); } catch (e) {}
    bump({ source: 'api', kind: 'expense' });
    res.json({ success: true });
  }));

  router.delete('/api/expenses/:id', wrap(async (req, res) => {
    if (!deps.rendererReady()) return res.status(503).json({ error: 'Window not ready' });
    const ok = JSON.parse(await deps.rendererExec(`JSON.stringify(await (async()=>{const e=await dbGet('expenses',${JSON.stringify(req.params.id)});if(!e)return false;await dbDel('expenses',e.id);return true;})())`));
    if (!ok) return res.status(404).json({ error: 'Expense not found' });
    try { await deps.rendererExec(`(async()=>{try{await logAudit('expense-delete','Mobile expense delete' + ${JSON.stringify(devTag(req))});}catch(e){}})()`); } catch (e) {}
    bump({ source: 'api', kind: 'expense' });
    res.json({ success: true });
  }));

  // Petty cash: balance + typed history. Mirrors the desktop (setting plus
  // type-tagged expense rows). Reads open to counter eyes; writes owner-only.
  router.get('/api/petty-cash', wrap(async (req, res) => {
    const dump = await load('settings', 'expenses');
    const s = {};
    (dump.settings || []).forEach(x => { s[x.key] = x.value; });
    const log = (dump.expenses || [])
      .filter(e => e.type === 'petty-cash')
      .sort((a, b) => String(b.date || b.createdAt || '').localeCompare(String(a.date || a.createdAt || '')))
      .slice(0, 50)
      .map(e => ({ id: e.id, date: e.date, description: e.description, amount: e.amount, createdAt: e.createdAt }));
    res.json({ balance: parseFloat(s.pettyCashBalance) || 0, log });
  }));

  router.post('/api/petty-cash', wrap(async (req, res) => {
    const amt = Math.round((parseFloat(req.body && req.body.amount) || 0) * 100) / 100;
    const dir = req.body && req.body.dir === 'withdraw' ? -1 : 1;
    if (!validateAmount(amt) || amt <= 0) return res.status(400).json({ error: 'Valid amount required' });
    if (!deps.rendererReady()) return res.status(503).json({ error: 'Window not ready' });
    const today = todayStr();
    const r = JSON.parse(await deps.rendererExec(`JSON.stringify(await (async()=>{
      const all=await dbAll('settings');
      const row=all.find(x=>x.key==='pettyCashBalance');
      const bal=parseFloat(row?row.value:0)||0;
      const next=bal+(${dir}*${amt});
      if(next<0)return {ok:false,error:'Insufficient petty cash'};
      if(row){row.value=String(next);await dbPut('settings',row);}
      else{await dbAdd('settings',{key:'pettyCashBalance',value:String(next)});}
      await dbAdd('expenses',{date:${JSON.stringify(today)},category:'Other',description:${JSON.stringify(dir > 0 ? 'Petty cash top-up' : 'Petty cash withdrawal')},amount:${amt},type:'petty-cash',createdAt:new Date().toISOString()});
      return {ok:true,balance:next};
    })())`));
    if (!r || !r.ok) return res.status(400).json({ success: false, error: (r && r.error) || 'Petty cash failed' });
    try { await deps.rendererExec(`(async()=>{try{await logAudit('petty-cash','Mobile petty cash ' + ${JSON.stringify(dir > 0 ? 'top-up' : 'withdrawal')} + ${JSON.stringify(devTag(req))});}catch(e){}})()`); } catch (e) {}
    bump({ source: 'api', kind: 'petty-cash' });
    res.json({ success: true, balance: r.balance });
  }));

  router.get('/api/suppliers', wrap(async (req, res) => {
    const dump = await load('suppliers', 'supplierPayments', 'purchaseOrders');
    const paid = {}, purchased = {};
    (dump.supplierPayments || []).forEach(p => { paid[p.supplierId] = (paid[p.supplierId] || 0) + (p.amount || 0); });
    (dump.purchaseOrders || []).forEach(po => { purchased[po.supplierId] = (purchased[po.supplierId] || 0) + (po.total || 0); });
    const list = (dump.suppliers || []).map(s => ({
      id: s.id, name: s.name, contact: s.contact, email: s.email, category: s.category, address: s.address,
      purchased: purchased[s.id] || 0, paid: paid[s.id] || 0, owed: Math.max(0, (purchased[s.id] || 0) - (paid[s.id] || 0))
    })).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    res.json(list);
  }));

  // Supplier add + payment history. Vendor master data and money movement:
  // owner-only (role gate below).
  router.post('/api/suppliers', wrap(async (req, res) => {
    const b = req.body || {};
    const name = String(b.name || '').trim();
    if (!name) return res.status(400).json({ error: 'Supplier name required' });
    if (name.length > 80) return res.status(400).json({ error: 'Name too long (max 80)' });
    if (!deps.rendererReady()) return res.status(503).json({ error: 'Window not ready' });
    const id = JSON.parse(await deps.rendererExec(`JSON.stringify(await dbAdd('suppliers', ${JSON.stringify({ name, contact: String(b.contact || '').trim().slice(0, 40), email: String(b.email || '').trim().slice(0, 80), category: String(b.category || '').trim().slice(0, 40), address: String(b.address || '').trim().slice(0, 200), createdAt: new Date().toISOString() })}))`));
    try { await deps.rendererExec(`(async()=>{try{await logAudit('supplier','New supplier: ' + ${JSON.stringify(name)} + ${JSON.stringify(devTag(req))});}catch(e){}})()`); } catch (e) {}
    bump({ source: 'api', kind: 'supplier' });
    res.json({ success: true, id });
  }));

  router.put('/api/suppliers/:id', wrap(async (req, res) => {
    const b = req.body || {};
    const name = String(b.name || '').trim();
    if (!name) return res.status(400).json({ error: 'Supplier name required' });
    if (name.length > 80) return res.status(400).json({ error: 'Name too long (max 80)' });
    if (!deps.rendererReady()) return res.status(503).json({ error: 'Window not ready' });
    const dump = await load('suppliers');
    const s = (dump.suppliers || []).find(x => String(x.id) === String(req.params.id));
    if (!s) return res.status(404).json({ error: 'Supplier not found' });
    const updated = {
      ...s,
      name,
      contact: b.contact !== undefined ? String(b.contact || '').trim().slice(0, 40) : (s.contact || ''),
      email: b.email !== undefined ? String(b.email || '').trim().slice(0, 80) : (s.email || ''),
      category: b.category !== undefined ? String(b.category || '').trim().slice(0, 40) : (s.category || ''),
      address: b.address !== undefined ? String(b.address || '').trim().slice(0, 200) : (s.address || '')
    };
    await deps.rendererExec(`dbPut('suppliers', ${JSON.stringify(updated)})`);
    try { await deps.rendererExec(`(async()=>{try{await logAudit('supplier','Updated supplier: ' + ${JSON.stringify(name)} + ${JSON.stringify(devTag(req))});}catch(e){}})()`); } catch (e) {}
    bump({ source: 'api', kind: 'supplier' });
    res.json({ success: true });
  }));

  router.get('/api/suppliers/:id/payments', wrap(async (req, res) => {
    const dump = await load('suppliers', 'supplierPayments', 'purchaseOrders');
    const s = (dump.suppliers || []).find(x => String(x.id) === String(req.params.id));
    if (!s) return res.status(404).json({ error: 'Supplier not found' });
    const pays = (dump.supplierPayments || [])
      .filter(p => String(p.supplierId) === String(s.id))
      .sort((a, b) => String(b.date || b.createdAt || '').localeCompare(String(a.date || a.createdAt || '')))
      .slice(0, 50)
      .map(p => ({ id: p.id, date: p.date, amount: p.amount, paymentMethod: p.paymentMethod, notes: p.notes }));
    const purchased = (dump.purchaseOrders || [])
      .filter(p => String(p.supplierId) === String(s.id) && p.status === 'Received')
      .reduce((sum, p) => sum + (p.total || 0), 0);
    const paid = (dump.supplierPayments || [])
      .filter(p => String(p.supplierId) === String(s.id))
      .reduce((sum, p) => sum + (p.amount || 0), 0);
    res.json({ supplier: { id: s.id, name: s.name }, purchased, paid, owed: Math.max(0, purchased - paid), payments: pays });
  }));

  router.get('/api/purchase-orders', wrap(async (req, res) => {
    const dump = await load('purchaseOrders');    const list = (dump.purchaseOrders || [])
      .sort((a, b) => String(b.date || b.createdAt || '').localeCompare(String(a.date || a.createdAt || '')))
      .map(po => ({ id: po.id, poNo: po.poNo, supplierId: po.supplierId, supplierName: po.supplierName, date: po.date, items: po.items || [], total: po.total, status: po.status, createdAt: po.createdAt }));
    res.json(list);
  }));

  router.post('/api/purchase-orders', wrap(async (req, res) => {
    if (!deps.rendererReady()) return res.status(503).json({ error: 'Window not ready' });
    const { supplierId, items, date } = req.body;
    if (!items || !items.length) return res.status(400).json({ error: 'No items' });
    const dump = await load('suppliers', 'purchaseOrders');
    const supplier = (dump.suppliers || []).find(s => s.id === supplierId) || null;
    const supplierName = supplier ? supplier.name : 'Unknown';
    const poNos = (dump.purchaseOrders || []).filter(p => p.poNo && String(p.poNo).startsWith('PO-')).map(p => parseInt(String(p.poNo).replace('PO-', '')) || 0);
    const poNo = 'PO-' + String((poNos.length > 0 ? Math.max(...poNos) : 0) + 1).padStart(5, '0');
    const total = items.reduce((s, i) => s + ((parseFloat(i.price) || 0) * (parseInt(i.qty) || 1)), 0);
    const cleanItems = items.map(i => ({ invId: i.invId || null, name: String(i.name || 'Item'), price: parseFloat(i.price) || 0, qty: parseInt(i.qty) || 1, variantName: i.variantName || null }));
    await deps.rendererExec(`dbAdd('purchaseOrders', ${JSON.stringify({ poNo, supplierId: supplierId || null, supplierName, date: date || todayStr(), items: cleanItems, total, status: 'Pending', createdAt: new Date().toISOString() })})`);
    try { await deps.rendererExec(`logAudit('po', ${JSON.stringify(`PO ${poNo} created from ${supplierName} (mobile)${devTag(req)}`)})`); } catch (e) {}
    bump({ source: 'api', kind: 'po' });
    res.json({ success: true, poNo });
  }));

  // PO receiving: marks Received, adds stock, books a purchase expense and
  // updates price history — mirroring the desktop receive flow. Owner-only.
  router.post('/api/purchase-orders/:id/receive', wrap(async (req, res) => {
    if (!deps.rendererReady()) return res.status(503).json({ error: 'Window not ready' });
    const today = todayStr();
    const r = JSON.parse(await deps.rendererExec(`JSON.stringify(await (async()=>{
      const all=await dbAll('purchaseOrders');
      const po=all.find(p=>String(p.id)===${JSON.stringify(String(req.params.id))});
      if(!po)return {ok:false,error:'Purchase order not found'};
      if(po.status==='Received')return {ok:false,error:'Already received'};
      po.status='Received';po.receivedAt=new Date().toISOString();
      await dbPut('purchaseOrders',po);
      for(const it of (po.items||[])){
        if(it.invId){const i=await dbGet('inventory',it.invId);if(i){const q=parseInt(it.qty)||1;i.stock=(i.stock||0)+q;if(it.variantName&&Array.isArray(i.variants)){i.variants=i.variants.map(v=>v.name===it.variantName?Object.assign({},v,{stock:(v.stock||0)+q}):v);}await dbPut('inventory',i);}}
      }
      await dbAdd('expenses',{date:po.date||${JSON.stringify(today)},category:'Purchases',description:'PO '+(po.poNo||'')+' received',amount:po.total||0,payee:po.supplierName||'',createdAt:new Date().toISOString()});
      return {ok:true,poNo:po.poNo};
    })())`));
    if (!r || !r.ok) return res.status((r && r.error === 'Purchase order not found') ? 404 : 400).json({ success: false, error: (r && r.error) || 'Receive failed' });
    try { await deps.rendererExec(`(async()=>{try{await logAudit('po','Mobile PO received ' + ${JSON.stringify(r.poNo || '')} + ${JSON.stringify(devTag(req))});}catch(e){}})()`); } catch (e) {}
    bump({ source: 'api', kind: 'po-receive' });
    res.json({ success: true, poNo: r.poNo });
  }));

  router.get('/api/reports', wrap(async (req, res) => {
    const dump = await load('transactions', 'expenses', 'payments', 'inventory');
    const tStr = todayStr();
    const mStr = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : tStr.slice(0, 7);
    const inv = dump.inventory || [];
    const todayTx = (dump.transactions || []).filter(t => active(t) && t.date === tStr);
    const monthTx = (dump.transactions || []).filter(t => active(t) && (t.date || '').startsWith(mStr));
    const todaySales = todayTx.reduce((s, t) => s + (t.grandTotal || 0), 0);
    const todayExp = dayTotal(dump.expenses || [], e => e.date === tStr);
    const todayCogs = calcCogs(todayTx, inv);
    const todayPay = dayTotal(dump.payments || [], p => p.date === tStr);
    const monthSales = monthTx.reduce((s, t) => s + (t.grandTotal || 0), 0);
    const monthExp = dayTotal(dump.expenses || [], e => (e.date || '').startsWith(mStr));
    const monthCogs = calcCogs(monthTx, inv);
    const monthPay = dayTotal(dump.payments || [], p => (p.date || '').startsWith(mStr));
    const topItems = {};
    // Returns are refunds, not sales: including them would cancel the original
    // item's quantity/amount in the ranking (the desktop report excludes them).
    (dump.transactions || []).filter(t => active(t) && t.status !== 'return').forEach(t => {
      (t.items || []).forEach(it => {
        const nm = it.description || it.name || 'Item';
        const q = itemQty(it);
        const amt = (it.amount || (q * (it.unitCost || 0))) || 0;
        if (!topItems[nm]) topItems[nm] = { name: nm, qty: 0, amount: 0 };
        topItems[nm].qty += q; topItems[nm].amount += amt;
      });
    });
    const week = [];
    const refundAbs = (t) => Math.abs(t.grandTotal || 0);
    const todayRefunds = (dump.transactions || []).filter(t => t.status === 'return' && t.date === tStr).reduce((s, t) => s + refundAbs(t), 0);
    const monthRefunds = (dump.transactions || []).filter(t => t.status === 'return' && (t.date || '').startsWith(mStr)).reduce((s, t) => s + refundAbs(t), 0);
    for (let i = 6; i >= 0; i--) {
      const d = localDate(new Date(Date.now() - i * 86400000));
      week.push({
        date: d,
        sales: (dump.transactions || []).filter(t => active(t) && t.date === d).reduce((s, t) => s + (t.grandTotal || 0), 0),
        expenses: dayTotal(dump.expenses || [], e => e.date === d),
        refunds: (dump.transactions || []).filter(t => t.status === 'return' && t.date === d).reduce((s, t) => s + refundAbs(t), 0)
      });
    }
    res.json({
      monthStr: mStr,
      today: { sales: todaySales, expenses: todayExp, cogs: todayCogs, collected: todayPay, profit: r2(todaySales - todayCogs - todayExp), refunds: todayRefunds },
      month: { sales: monthSales, expenses: monthExp, cogs: monthCogs, collected: monthPay, profit: r2(monthSales - monthCogs - monthExp), refunds: monthRefunds },
      topItems: Object.values(topItems).sort((a, b) => b.amount - a.amount).slice(0, 5),
      week
    });
  }));

  // Monthly CSV for Excel/Sheets: sales lines plus an expenses section.
  // BOM first so Excel renders Filipino text correctly. Owner-only via roles.
  function csvCell(v) {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  router.get('/api/reports/export.csv', wrap(async (req, res) => {
    const tStr = todayStr();
    const m = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : tStr.slice(0, 7);
    const dump = await load('transactions', 'expenses');
    const L = [];
    L.push(['Date', 'Invoice', 'Client', 'Item', 'Qty', 'Price', 'Amount', 'Payment', 'Status'].map(csvCell).join(','));
    (dump.transactions || [])
      .filter(t => active(t) && (t.date || '').startsWith(m))
      .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')))
      .forEach(t => {
        (t.items && t.items.length ? t.items : [{}]).forEach(it => {
          // Signed qty: return lines are negative, so the Qty column agrees with
          // the negative Amount instead of collapsing a multi-unit refund to 1.
          const q = signedQty(it);
          const p = it.unitCost || it.price || 0;
          L.push([t.date || '', t.invoiceNo || '', t.clientName || '', it.description || it.name || '', q, p, (it.amount ?? (q * p)), t.paymentMethod || '', t.status || ''].map(csvCell).join(','));
        });
      });
    L.push('');
    L.push(['EXPENSES', '', '', '', '', '', '', '', ''].map(csvCell).join(','));
    L.push(['Date', 'Category', 'Description', 'Amount', 'Payee', '', '', '', ''].map(csvCell).join(','));
    (dump.expenses || [])
      .filter(e => (e.date || '').startsWith(m))
      .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')))
      .forEach(e => {
        L.push([e.date || '', e.category || '', e.description || '', e.amount || 0, e.payee || '', '', '', '', ''].map(csvCell).join(','));
      });
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="ShopLedger-${m}.csv"`);
    res.send('﻿' + L.join('\n'));
  }));

  // Payment and inventory downloads used by the phone's Reports screen.
  // Same raw-CSV contract as the monthly report: BOM + attachment headers.
  // Both carry money/margin data, so the role gate keeps cashier phones out.
  router.get('/api/payments/export.csv', wrap(async (req, res) => {
    const dump = await load('payments', 'clients');
    const names = {};
    (dump.clients || []).forEach(c => { names[c.id] = c.name; });
    const L = [];
    L.push(['Date', 'Client', 'Amount', 'Type', 'Reference', 'Notes'].map(csvCell).join(','));
    (dump.payments || [])
      .slice()
      .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
      .forEach(p => {
        L.push([p.date || '', names[p.clientId] || p.clientName || '', p.amount || 0, p.type || '', p.referenceNo || '', p.notes || ''].map(csvCell).join(','));
      });
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', 'attachment; filename="ShopLedger-payments.csv"');
    res.send('﻿' + L.join('\n'));
  }));

  router.get('/api/inventory/export.csv', wrap(async (req, res) => {
    const dump = await load('inventory');
    const L = [];
    L.push(['Name', 'SKU', 'Barcode', 'Category', 'Sell Price', 'Cost Price', 'Stock', 'Min Stock', 'Unit', 'Expiry'].map(csvCell).join(','));
    (dump.inventory || [])
      .slice()
      .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')))
      .forEach(i => {
        L.push([i.name || '', i.sku || '', i.barcode || '', i.category || '', i.sellPrice || i.price || 0, i.costPrice || 0, i.stock || 0, i.lowStock ?? i.minStock ?? 5, i.unit || 'pcs', i.expiryDate || ''].map(csvCell).join(','));
      });
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', 'attachment; filename="ShopLedger-inventory.csv"');
    res.send('﻿' + L.join('\n'));
  }));

  router.get('/api/settings', wrap(async (req, res) => {
    const dump = await load('settings');
    const s = {};
    (dump.settings || []).forEach(x => { s[x.key] = x.value; });
    res.json({
      shopName: s.shopName || 'My Sari-Sari Store', shopContact: s.shopContact || '', shopAddress: s.shopAddress || '',
      currency: s.currency || '₱', receiptFooter: s.receiptFooter || '', receiptHeaderText: s.receiptHeaderText || '',
      cashierName: s.cashierName || s.currentCashier || '',
      registeredForVat: s.registeredForVat === 'true',
      pettyCashBalance: parseFloat(s.pettyCashBalance) || 0, vatRate: parseFloat(s.vatRate) || 0
    });
  }));

  // Shop settings edit from owner phones: strict allowlist (never secrets,
  // balances, or tokens — those stay desktop-only).
  const EDITABLE_SETTINGS = ['shopName', 'shopAddress', 'shopContact', 'receiptFooter', 'receiptHeaderText', 'cashierName'];
  router.put('/api/settings', wrap(async (req, res) => {
    const b = req.body || {};
    const key = String(b.key || '');
    if (!EDITABLE_SETTINGS.includes(key)) return res.status(400).json({ error: 'That setting cannot be edited from a phone' });
    const value = String(b.value ?? '').slice(0, 500);
    if (typeof deps.setSetting !== 'function') return res.status(503).json({ error: 'Settings not available' });
    const r = await deps.setSetting(key, value);
    if (!r || r.success === false) return res.status(500).json({ error: 'Save failed' });
    deps.notify({ source: 'api', kind: 'settings' });
    res.json({ success: true });
  }));

  // Activity log for owner phones (role-gated above): newest first, capped.
  router.get('/api/audit', wrap(async (req, res) => {
    const dump = await load('auditLogs');
    const limit = Math.min(parseInt(req.query.limit) || 100, 200);
    const list = (dump.auditLogs || [])
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
      .slice(0, limit)
      .map(l => ({ id: l.id, action: l.action || '', details: l.details || '', user: l.user || '', createdAt: l.createdAt || '' }));
    res.json(list);
  }));

  // Shelf stocktake: set an item's counted stock. Both roles (counting is
  // floor work); every adjustment is audit-tagged with the phone's name.
  router.post('/api/inventory/adjust', wrap(async (req, res) => {
    const qty = parseInt(req.body && req.body.stock, 10);
    const id = req.body && req.body.id;
    if (id === undefined || id === null || id === '' || isNaN(qty) || qty < 0 || qty > 999999) {
      return res.status(400).json({ error: 'Valid id and stock (0-999999) required' });
    }
    if (!deps.rendererReady()) return res.status(503).json({ error: 'Window not ready' });
    const found = await deps.rendererExec(`(async()=>{const i=await dbGet('inventory',${JSON.stringify(id)});if(!i)return null;const before=i.stock||0;i.stock=${qty};await dbPut('inventory',i);return JSON.stringify({name:i.name,before});})()`);
    let info = null;
    try { info = JSON.parse(found); } catch (e) {}
    if (!info) return res.status(404).json({ error: 'Item not found' });
    try { await deps.rendererExec(`(async()=>{try{await logAudit('stocktake',${JSON.stringify(info.name)} + ': stock ' + ${info.before} + ' → ' + ${qty} + ${JSON.stringify(devTag(req))});}catch(e){}})()`); } catch (e) {}
    bump({ source: 'api', kind: 'stocktake' });
    res.json({ success: true, name: info.name, before: info.before, stock: qty });
  }));

  // Supplier payment from an owner phone: money-out, so cashiers are blocked
  // by the role gate above.
  router.post('/api/supplier-payments', wrap(async (req, res) => {
    const { supplierId, amount, paymentMethod, notes } = req.body || {};
    if (!validateAmount(amount)) return res.status(400).json({ error: 'Valid amount required' });
    const amtNum = Math.round((parseFloat(amount) || 0) * 100) / 100;
    if (amtNum <= 0) return res.status(400).json({ error: 'Amount must be greater than 0' });
    if (!deps.rendererReady()) return res.status(503).json({ error: 'Window not ready' });
    const dump = await load('suppliers');
    const s = (dump.suppliers || []).find(x => String(x.id) === String(supplierId));
    if (!s) return res.status(404).json({ error: 'Supplier not found' });
    const pm = ['Cash', 'GCash', 'Maya', 'Bank Transfer'].includes(paymentMethod) ? paymentMethod : 'Cash';
    await deps.rendererExec(`dbAdd('supplierPayments', ${JSON.stringify({ supplierId: s.id, supplierName: s.name || '', amount: amtNum, date: todayStr(), notes: sanitize(notes), paymentMethod: pm, createdAt: new Date().toISOString() })})`);
    try { await deps.rendererExec(`(async()=>{try{await logAudit('supplier-payment','Paid ' + ${JSON.stringify(s.name || '')} + ' - ₱' + (${amtNum}).toFixed(2) + ${JSON.stringify(devTag(req))});}catch(e){}})()`); } catch (e) {}
    bump({ source: 'api', kind: 'supplier-payment' });
    res.json({ success: true });
  }));

  // Edit a supplier payment (money-out record; owner-only via the role gate).
  router.put('/api/supplier-payments/:id', wrap(async (req, res) => {
    const { amount, paymentMethod, notes, date } = req.body || {};
    if (!validateAmount(amount)) return res.status(400).json({ error: 'Valid amount required' });
    const amtNum = Math.round((parseFloat(amount) || 0) * 100) / 100;
    if (amtNum <= 0) return res.status(400).json({ error: 'Amount must be greater than 0' });
    if (!deps.rendererReady()) return res.status(503).json({ error: 'Window not ready' });
    const ok = JSON.parse(await deps.rendererExec(`JSON.stringify(await (async()=>{
      const p=await dbGet('supplierPayments',${JSON.stringify(req.params.id)});
      if(!p)return false;
      p.amount=${amtNum};
      p.paymentMethod=${JSON.stringify(['Cash','GCash','Maya','Bank Transfer'].includes(paymentMethod) ? paymentMethod : (undefined))} || p.paymentMethod || 'Cash';
      ${date ? `p.date=${JSON.stringify(sanitize(date))};` : ''}
      ${notes !== undefined ? `p.notes=${JSON.stringify(sanitize(notes))};` : ''}
      await dbPut('supplierPayments',p);return true;
    })())`));
    if (!ok) return res.status(404).json({ error: 'Payment not found' });
    bump({ source: 'api', kind: 'supplier-payment' });
    res.json({ success: true });
  }));

  router.delete('/api/supplier-payments/:id', wrap(async (req, res) => {
    if (!deps.rendererReady()) return res.status(503).json({ error: 'Window not ready' });
    const ok = JSON.parse(await deps.rendererExec(`JSON.stringify(await (async()=>{
      const p=await dbGet('supplierPayments',${JSON.stringify(req.params.id)});
      if(!p)return false;
      await dbDel('supplierPayments',p.id);return true;
    })())`));
    if (!ok) return res.status(404).json({ error: 'Payment not found' });
    bump({ source: 'api', kind: 'supplier-payment' });
    res.json({ success: true });
  }));

  router.post('/api/payments', wrap(async (req, res) => {
    if (req.query.offline === 'true') {
      _offlineQueue.push({ type: 'payment', body: req.body, timestamp: Date.now() });
      return res.json({ success: true, queued: true, queueLength: _offlineQueue.length });
    }
    if (!deps.rendererReady()) return res.status(503).json({ error: 'Window not ready' });
    const { clientId, amount, type, date } = req.body;
    if (!validateAmount(amount)) return res.status(400).json({ error: 'Valid amount required' });
    if (clientId && typeof clientId !== 'number' && typeof clientId !== 'string') return res.status(400).json({ error: 'Invalid client ID' });
    const amtNum = Math.round((parseFloat(amount) || 0) * 100) / 100;
    if (amtNum <= 0) return res.status(400).json({ error: 'Amount must be greater than 0' });
    const cId = JSON.stringify(clientId);
    const amt = JSON.stringify(amtNum);
    const payType = JSON.stringify(amtNum > 0 ? (type === 'Full' || type === 'Partial' ? type : null) : null);
    const referenceNo = String((req.body && req.body.referenceNo) || '').trim().slice(0, 40);
    const notes = String((req.body && req.body.notes) || '').trim().slice(0, 300);
    const paymentMethod = String((req.body && req.body.paymentMethod) || '').trim().slice(0, 20);
    const safeDate = sanitize(date) || new Date().toISOString().split('T')[0];
    const payOut = JSON.parse(await deps.rendererExec(`JSON.stringify(await (async () => {
      const c = await dbGet('clients', ${cId});
      const balBefore = c ? (c.balance || 0) : 0;
      const pt = ${payType} || (${amt} >= balBefore ? 'Full' : 'Partial');
      const pid = await dbAdd('payments', { clientId: ${cId}, amount: ${amt}, type: pt, date: ${JSON.stringify(safeDate)}, notes: ${JSON.stringify(notes)}, referenceNo: ${JSON.stringify(referenceNo)}, paymentMethod: ${JSON.stringify(paymentMethod)}, createdAt: new Date().toISOString() });
      const balAfter = c ? Math.round((balBefore - ${amt}) * 100) / 100 : 0;
      if (c) await dbPut('clients', { ...c, balance: balAfter });
      try { await logAudit('payment', 'Mobile payment ' + (c ? c.name : 'client') + ' - ₱' + (Number(${amt})).toFixed(2) + ${JSON.stringify(devTag(req))}); } catch (e) {}
      return { success: true, paymentId: pid || null, date: ${JSON.stringify(safeDate)}, clientName: c ? c.name : 'Client', amount: ${amt}, type: pt, paymentMethod: ${JSON.stringify(paymentMethod)}, referenceNo: ${JSON.stringify(referenceNo)}, notes: ${JSON.stringify(notes)}, balanceBefore: balBefore, balanceAfter: balAfter };
    })())`));
    bump({ source: 'api', kind: 'payment' });
    res.json(payOut);
  }));

  router.post('/api/sales/settle-item', wrap(async (req, res) => {
    if (!deps.rendererReady()) return res.status(503).json({ error: 'Window not ready' });
    const { invoiceNo, index } = req.body || {};
    if (!invoiceNo || typeof invoiceNo !== 'string') return res.status(400).json({ error: 'invoiceNo required' });
    const idx = parseInt(index);
    if (isNaN(idx) || idx < 0) return res.status(400).json({ error: 'item index required' });
    const out = JSON.parse(await deps.rendererExec(`JSON.stringify(await settleTxnItemCore(${JSON.stringify(invoiceNo)}, ${idx}).then(r=>Object.assign({ok:true},r),e=>({ok:false,error:String((e&&e.message)||e)})))`));
    if (!out || !out.ok) return res.status(400).json({ error: (out && out.error) || 'Settle failed' });
    try { await deps.rendererExec(`(async()=>{try{await logAudit('settle','Mobile item settlement ' + ${JSON.stringify(invoiceNo)} + ${JSON.stringify(devTag(req))});}catch(e){}})()`); } catch (e) {}
    bump({ source: 'api', kind: 'settle' });
    res.json({ success: true, amount: out.amount, paymentId: out.paymentId, allSettled: !!out.allSettled });
  }));

  // Edit a recorded sale's items/discount/payment method, reconciling stock and
  // the client's balance. Owner-only via the role gate. Same validation and
  // per-line interest math as POST /api/sales.
  router.put('/api/sales/:invoiceNo', wrap(async (req, res) => {
    const ref = String(req.params.invoiceNo || '');
    const { clientId, items, paymentMethod, discount, scDiscount, amountPaid } = req.body || {};
    if (!items || !Array.isArray(items) || items.length === 0) return res.status(400).json({ error: 'At least one item required' });
    if (items.length > 100) return res.status(400).json({ error: 'Too many items (max 100)' });
    for (const item of items) {
      if (!item.description || typeof item.description !== 'string') return res.status(400).json({ error: 'Each item must have a description' });
      if (!validateAmount(item.unitCost)) return res.status(400).json({ error: 'Invalid item price' });
      if (item.qty !== undefined && item.qty !== null && (isNaN(parseFloat(item.qty)) || parseFloat(item.qty) <= 0)) return res.status(400).json({ error: 'Invalid item quantity' });
    }
    if (discount && !validateAmount(discount)) return res.status(400).json({ error: 'Invalid discount' });
    if (scDiscount && !validateAmount(scDiscount)) return res.status(400).json({ error: 'Invalid SC/PWD discount' });
    const hasExplicitPaid = amountPaid !== undefined && amountPaid !== null && amountPaid !== '';
    if (hasExplicitPaid && !validateAmount(amountPaid)) return res.status(400).json({ error: 'Invalid paid amount' });
    if (paymentMethod && !['Cash','GCash','Maya','Bank Transfer','Credit (Utang)'].includes(paymentMethod)) return res.status(400).json({ error: 'Invalid payment method' });
    if (!deps.rendererReady()) return res.status(503).json({ error: 'Window not ready' });
    const subtotal = r2(items.reduce((s, i) => s + ((i.qty||1) * (i.unitCost || 0)), 0));
    const totalInterest = r2(items.reduce((s, i) => s + lineInterest((i.qty||1) * (i.unitCost || 0), i.intRate, i.date, todayStr()), 0));
    const scDisc = r2(Math.min(subtotal, Math.max(0, parseFloat(scDiscount) || 0)));
    const d = r2(Math.max(scDisc, parseFloat(discount) || 0));
    const grandTotal = Math.max(0, r2(subtotal + totalInterest - d));
    const clientData = clientId ? JSON.parse(await deps.rendererExec(`JSON.stringify(await dbGet('clients', ${JSON.stringify(clientId)}))`)) : null;
    const clientName = clientData ? clientData.name : 'Walk-in';
    const payMethod = paymentMethod || 'Cash';
    let paidNow = 0, addedToBalance = 0;
    if (hasExplicitPaid) {
      paidNow = r2(Math.min(grandTotal, Math.max(0, parseFloat(amountPaid) || 0)));
      addedToBalance = clientId ? r2(Math.max(0, grandTotal - paidNow)) : 0;
      if (!clientId && paidNow < grandTotal - 0.004) return res.status(400).json({ error: 'Select a client for unpaid credit balance' });
    } else {
      paidNow = payMethod === 'Cash' ? grandTotal : 0;
      addedToBalance = (clientId && payMethod !== 'Cash') ? grandTotal : 0;
    }
    const newAdded = addedToBalance > 0;
    const sArr = (await load('settings')).settings || [];
    const regVat = sArr.find(x => x.key === 'registeredForVat')?.value === 'true';
    const vatFrac = (regVat && scDisc === 0) ? normalizeVatRate(sArr.find(x => x.key === 'vatRate')?.value) : 0;
    const vatExclusive = vatFrac > 0 ? r2(grandTotal / (1 + vatFrac)) : 0;
    const vatAmount = vatFrac > 0 ? r2(grandTotal - vatExclusive) : 0;
    const cId = clientId ? JSON.stringify(clientId) : 'null';
    const status = (grandTotal <= 0 || (hasExplicitPaid && addedToBalance === 0)) ? 'paid' : 'pending';
    const newItems = JSON.stringify(items.map(i => { const sub = (i.qty||1) * (i.unitCost || 0); return { ...i, amount: Math.round((sub + lineInterest(sub, i.intRate, i.date, todayStr())) * 100) / 100 }; }));
    const r = JSON.parse(await deps.rendererExec(`JSON.stringify(await (async()=>{
      const list=await dbAll('transactions');
      const t=list.find(x=>x.invoiceNo===${JSON.stringify(ref)}||String(x.id)===${JSON.stringify(ref)});
      if(!t)return {ok:false,error:'not found'};
      if(t.status==='voided'||t.status==='return'||t.status==='interest')return {ok:false,error:'closed'};
      for(const it of (t.items||[])){if(it.invId){const i=await dbGet('inventory',it.invId);if(i){const q=(${itemQty.toString()})(it);i.stock=(i.stock||0)+q;const vn=it.variantName;if(vn&&i.variants){const v=i.variants.find(x=>x.name===vn);if(v)v.stock=(v.stock||0)+q;}await dbPut('inventory',i);}}}
      const oldDebt=(${txnDebtAdded.toString()})(t);
      if(oldDebt&&t.clientId){const c=await dbGet('clients',t.clientId);if(c){c.balance=Math.round(((c.balance||0)-oldDebt)*100)/100;await dbPut('clients',c);}}
      const newItems=${newItems};
      for(const it of newItems){if(it.invId){const i=await dbGet('inventory',it.invId);if(i){const q=(${itemQty.toString()})(it);i.stock=(i.stock||0)-q;if(it.costPrice===undefined)it.costPrice=parseFloat(i.costPrice)||0;const vn=it.variantName;if(vn&&i.variants){const v=i.variants.find(x=>x.name===vn);if(v)v.stock=(v.stock||0)-q;}await dbPut('inventory',i);}}}
      if(${newAdded}&&${cId}){const c=await dbGet('clients',${cId});if(c){const stale=!!(c.dueDate&&c.dueDate<${JSON.stringify(todayStr())}&&(c.balance||0)<=0);c.balance=Math.round(((c.balance||0)+${addedToBalance})*100)/100;if(stale)c.dueDate='';await dbPut('clients',c);}}
      t.items=newItems;t.subtotal=${subtotal};t.totalInterest=${totalInterest};t.discount=${d};t.scDiscount=${scDisc};t.grandTotal=${grandTotal};t.amountPaid=${paidNow};t.vatExclusive=${vatExclusive};t.vatAmount=${vatAmount};t.vatRate=${vatFrac};
      t.clientId=${cId};t.clientName=${JSON.stringify(clientName)};t.paymentMethod=${JSON.stringify(payMethod)};t.balanceAdded=${newAdded};
      t.status=${JSON.stringify(status)};t.editedAt=new Date().toISOString();
      await dbPut('transactions',t);
      return {ok:true,invoiceNo:t.invoiceNo};
    })())`));
    if (!r || !r.ok) return res.status(r && r.error === 'not found' ? 404 : 400).json({ success: false, error: (r && r.error) || 'Update failed' });
    try { await deps.rendererExec(`(async()=>{try{await logAudit('sale-edit','Mobile sale ${r.invoiceNo} - ₱${grandTotal.toFixed(2)}${devTag(req)}');}catch(e){}})()`); } catch (e) {}
    bump({ source: 'api', kind: 'sale-edit' });
    res.json({ success: true, invoiceNo: r.invoiceNo });
  }));

  router.post('/api/sales', wrap(async (req, res) => {
    if (req.query.offline === 'true') {
      _offlineQueue.push({ type: 'sale', body: req.body, timestamp: Date.now() });
      return res.json({ success: true, queued: true, queueLength: _offlineQueue.length });
    }
    if (!deps.rendererReady()) return res.status(503).json({ error: 'Window not ready' });
    const { clientId, items, paymentMethod, discount, scDiscount, useRedeemed, amountPaid } = req.body;
    if (!items || !Array.isArray(items) || items.length === 0) return res.status(400).json({ error: 'At least one item required' });
    if (items.length > 100) return res.status(400).json({ error: 'Too many items (max 100)' });
    for (const item of items) {
      if (!item.description || typeof item.description !== 'string') return res.status(400).json({ error: 'Each item must have a description' });
      if (!validateAmount(item.unitCost)) return res.status(400).json({ error: 'Invalid item price' });
      if (item.qty !== undefined && item.qty !== null && (isNaN(parseFloat(item.qty)) || parseFloat(item.qty) <= 0)) return res.status(400).json({ error: 'Invalid item quantity' });
    }
    if (discount && !validateAmount(discount)) return res.status(400).json({ error: 'Invalid discount' });
    if (scDiscount && !validateAmount(scDiscount)) return res.status(400).json({ error: 'Invalid SC/PWD discount' });
    const hasExplicitPaid = amountPaid !== undefined && amountPaid !== null && amountPaid !== '';
    if (hasExplicitPaid && !validateAmount(amountPaid)) return res.status(400).json({ error: 'Invalid paid amount' });
    if (paymentMethod && !['Cash','GCash','Maya','Bank Transfer','Credit (Utang)'].includes(paymentMethod)) return res.status(400).json({ error: 'Invalid payment method' });
    const result = await enqueueInvoiceJob(async () => {
      const subtotal = r2(items.reduce((s, i) => s + ((i.qty||1) * (i.unitCost || 0)), 0));
      const totalInterest = r2(items.reduce((s, i) => s + lineInterest((i.qty||1) * (i.unitCost || 0), i.intRate, i.date, todayStr()), 0));
      const scDisc = r2(Math.min(subtotal, Math.max(0, parseFloat(scDiscount) || 0)));
      const baseDisc = r2(Math.max(scDisc, parseFloat(discount) || 0));
      const clientData = clientId ? JSON.parse(await deps.rendererExec(`JSON.stringify(await dbGet('clients', ${JSON.stringify(clientId)}))`)) : null;
      const clientName = clientData ? clientData.name : 'Walk-in';
      const payMethod = paymentMethod || 'Cash';
      let redeemedUsed = 0;
      if (useRedeemed && clientData && (parseFloat(clientData.redeemedDiscount) || 0) > 0) {
        redeemedUsed = r2(Math.min(Math.max(0, subtotal + totalInterest - baseDisc), parseFloat(clientData.redeemedDiscount) || 0));
      }
      const totalDisc = r2(baseDisc + redeemedUsed);
      const grandTotal = Math.max(0, r2(subtotal + totalInterest - totalDisc));
      let paidNow = 0, addedToBalance = 0;
      if (hasExplicitPaid) {
        paidNow = r2(Math.min(grandTotal, Math.max(0, parseFloat(amountPaid) || 0)));
        addedToBalance = clientId ? r2(Math.max(0, grandTotal - paidNow)) : 0;
        if (!clientId && paidNow < grandTotal - 0.004) throw Object.assign(new Error('Select a client for unpaid credit balance'), { status: 400 });
      } else {
        paidNow = payMethod === 'Cash' ? grandTotal : 0;
        addedToBalance = (clientId && payMethod !== 'Cash') ? grandTotal : 0;
      }
      const balanceAdded = addedToBalance > 0;
      if (balanceAdded && clientData && Number(clientData.creditLimit) > 0) {
        const nextBal = r2((clientData.balance || 0) + addedToBalance);
        if (nextBal > Number(clientData.creditLimit) + 0.004) {
          throw Object.assign(new Error('Credit limit exceeded (limit ₱' + Number(clientData.creditLimit).toFixed(2) + ', would be ₱' + nextBal.toFixed(2) + ')'), { status: 400 });
        }
      }
      const invNos = JSON.parse(await deps.rendererExec(`JSON.stringify(state.transactions.filter(t=>t.invoiceNo?.startsWith('INV-')).map(t=>parseInt(t.invoiceNo.replace('INV-',''))||0))`));
      const nextNo = invNos.length > 0 ? Math.max(...invNos) + 1 : 1;
      const invoiceNo = 'INV-' + String(nextNo).padStart(5,'0');
      const sArr = (await load('settings')).settings || [];
      const regVat = sArr.find(x => x.key === 'registeredForVat')?.value === 'true';
      const vatFrac = (regVat && scDisc === 0) ? normalizeVatRate(sArr.find(x => x.key === 'vatRate')?.value) : 0;
      const vatExclusive = vatFrac > 0 ? r2(grandTotal / (1 + vatFrac)) : 0;
      const vatAmount = vatFrac > 0 ? r2(grandTotal - vatExclusive) : 0;
      // Resolve (or auto-create) inventory ids + costPrice BEFORE serializing the sale.
      for (const item of items) {
        if (!item.invId && item.description) {
          item.invId = await deps.rendererExec(`(async()=>{
            const desc = ${JSON.stringify(String(item.description).trim())};
            const qty = ${Math.max(0.001, parseFloat(item.qty) || 1)};
            const unitCost = ${item.unitCost || 0};
            if (!desc) return null;
            const all = await dbAll('inventory');
            const f = all.find(i => String(i.name || '').trim().toLowerCase() === desc.toLowerCase());
            if (f) return f.id;
            const n = { name: desc, description: '', sku: '', category: '', stock: qty, minStock: 5, lowStock: 5, costPrice: 0, sellPrice: unitCost, price: unitCost, image: null, variants: [], createdAt: new Date().toISOString() };
            const id = await dbAdd('inventory', n);
            try { await logAudit('inventory', 'Auto-created from sale: ' + desc + ${JSON.stringify(devTag(req))}); } catch (e) {}
            return id;
          })()`);
        }
        if (item.costPrice === undefined && item.invId) {
          try {
            const invRow = JSON.parse(await deps.rendererExec(`JSON.stringify(await dbGet('inventory', ${JSON.stringify(item.invId)}))`));
            item.costPrice = r2((invRow && parseFloat(invRow.costPrice)) || 0);
          } catch (e) { item.costPrice = 0; }
        }
      }
      const status = (grandTotal <= 0 || (hasExplicitPaid && addedToBalance === 0)) ? 'paid' : 'pending';
      const txnData = JSON.stringify({ invoiceNo, clientId: clientId || null, clientName, date: todayStr(), createdAt: new Date().toISOString(), items: items.map(i => { const sub = (i.qty||1) * (i.unitCost || 0); return { ...i, amount: Math.round((sub + lineInterest(sub, i.intRate, i.date, todayStr())) * 100) / 100 }; }), subtotal, totalInterest, discount: totalDisc, scDiscount: scDisc, grandTotal, amountPaid: paidNow, paymentMethod: payMethod, status, balanceAdded, vatExclusive, vatAmount, vatRate: vatFrac });
      const txnId = JSON.parse(await deps.rendererExec(`JSON.stringify(await dbAdd('transactions', ${txnData}))`));
      const stockUndo = [];
      let balanceUndo = 0;
      let dueUndo = null;
      try {
        await deps.rendererExec(`(async()=>{try{await logAudit('sale','Mobile sale ${invoiceNo} - ₱${grandTotal.toFixed(2)}${devTag(req)}');}catch(e){}})()`);
      for (const item of items) {
        const invId = item.invId;
        if (invId) {
          await deps.rendererExec(`(async()=>{const i=await dbGet('inventory',${JSON.stringify(invId)});if(i){i.stock=Math.round(((i.stock||0)-${parseFloat(item.qty)||1})*1000)/1000;const vn=${JSON.stringify(item.variantName || null)};if(vn&&i.variants){const v=i.variants.find(x=>x.name===vn);if(v)v.stock=Math.round(((v.stock||0)-${parseFloat(item.qty)||1})*1000)/1000;}await dbPut('inventory',i);}})()`);
          stockUndo.push({ invId, qty: parseFloat(item.qty) || 1, variantName: item.variantName || null });
        }
      }
      if (clientId && balanceAdded) {
        const dueRes = JSON.parse(await deps.rendererExec(`JSON.stringify(await (async()=>{const c=await dbGet('clients',${JSON.stringify(clientId)});if(!c)return {cleared:false,oldDue:''};const oldDue=c.dueDate||'';const stale=!!(oldDue&&oldDue<${JSON.stringify(todayStr())}&&(c.balance||0)<=0);c.balance=Math.round(((c.balance||0)+${addedToBalance})*100)/100;if(stale)c.dueDate='';await dbPut('clients',c);return {cleared:stale,oldDue};})())`));
        dueUndo = dueRes && dueRes.cleared ? dueRes.oldDue : null;
        balanceUndo = addedToBalance;
      }
      // Loyalty earn + redeemed discount consumption (kept separate from the
      // balance dbPut so mid-sale fault recovery stays atomic and testable).
      if (clientId) {
        const ppp = parseFloat(sArr.find(s => s.key === 'pointsPerPeso')?.value) || 1;
        const earned = Math.floor((Number(grandTotal) || 0) * ppp);
        if (earned > 0 || redeemedUsed > 0) await deps.rendererExec(`(async()=>{const c=await dbGet('clients',${JSON.stringify(clientId)});if(c){c.loyaltyPoints=(c.loyaltyPoints||0)+${Math.max(0, earned)};c.totalSpent=(c.totalSpent||0)+${grandTotal};if(${redeemedUsed}>0)c.redeemedDiscount=Math.max(0,Math.round(((c.redeemedDiscount||0)-${redeemedUsed})*100)/100);await dbPut('clients',c);}})()`);
      }
      } catch (err) {
        for (const u of stockUndo) {
          try {
            await deps.rendererExec(`(async()=>{const i=await dbGet('inventory',${JSON.stringify(u.invId)});if(i){i.stock=(i.stock||0)+${u.qty};const vn=${JSON.stringify(u.variantName)};if(vn&&i.variants){const v=i.variants.find(x=>x.name===vn);if(v)v.stock=(v.stock||0)+${u.qty};}await dbPut('inventory',i);}})()`);
          } catch (e) {}
        }
        if (balanceUndo > 0) {
          const dueRestore = dueUndo !== null ? `c.dueDate=${JSON.stringify(dueUndo)};` : '';
          try { await deps.rendererExec(`(async()=>{const c=await dbGet('clients',${JSON.stringify(clientId)});if(c){c.balance=Math.round(((c.balance||0)-${balanceUndo})*100)/100;${dueRestore}await dbPut('clients',c);}})()`); } catch (e) {}
        }
        if (txnId !== null) {
          try { await deps.rendererExec(`dbDel('transactions', ${JSON.stringify(txnId)})`); } catch (e) {}
        }
        throw err;
      }
      bump({ source: 'api', kind: 'sale' });
      return { success: true, invoiceNo, grandTotal, scDiscount: scDisc, discount: totalDisc, redeemedUsed, vatExclusive, vatAmount, vatRate: vatFrac, amountPaid: paidNow, balanceAdded, addedToBalance };
    });
    res.json(result);
  }));

  router.get('/api/sqlite-status', async (req, res) => {
    try {
      const s = await deps.db.init(deps.userDataPath());
      res.json({ ok: !!s.ok, backend: s.ok ? 'sqlite' : 'indexeddb', path: s.path || null, size: s.size || 0, stores: s.stores || 0, needMigration: s.ok ? !!s.needMigration : false, error: s.error || null });
    } catch (err) { res.status(500).json({ error: err.message }); }
  });

  router.post('/api/sqlite/enable', async (req, res) => {
    try {
      const s = await deps.db.init(deps.userDataPath());
      res.json({ ok: !!s.ok, backend: s.ok ? 'sqlite' : 'indexeddb', path: s.path || null, size: s.size || 0, stores: s.stores || 0, needMigration: s.ok ? !!s.needMigration : false, error: s.error || null });
    } catch (err) { res.status(500).json({ error: err.message }); }
  });

  router.post('/api/settings/api-key', wrap(async (req, res) => {
    const { apiKey, type } = req.body || {};
    if (!apiKey) return res.status(400).json({ error: 'apiKey required' });
    const r = await deps.setSetting(type === 'cloud' ? 'cloudApiKey' : 'smsApiKey', String(apiKey));
    if (!r.success) return res.status(503).json(r);
    res.json(r);
  }));

  router.post('/api/settings/cashier', wrap(async (req, res) => {
    const { username } = req.body || {};
    if (!username) return res.status(400).json({ error: 'username required' });
    const r = await deps.setSetting('currentCashier', String(username));
    if (!r.success) return res.status(503).json(r);
    res.json(r);
  }));

  router.post('/api/settings/theme', wrap(async (req, res) => {
    const { theme } = req.body || {};
    if (!theme || !['dark', 'light'].includes(theme)) return res.status(400).json({ error: 'theme must be dark or light' });
    const r = await deps.setSetting('theme', theme);
    if (!r.success) return res.status(503).json(r);
    res.json(r);
  }));

  router.get('/api/backups', (req, res) => {
    try {
      res.json({ backups: deps.backupService.readBackupIndex().map(b => ({ name: b.name, date: b.date, size: b.size || 0, status: b.status, type: b.type, encrypted: !!b.encrypted, error: b.error || null })).reverse() });
    } catch (err) { res.status(500).json({ error: err.message }); }
  });

  router.get('/api/offline-queue', (req, res) => {
    res.json({ queue: getOfflineQueue(), length: _offlineQueue.length });
  });

  router.post('/api/offline-queue/process', wrap(async (req, res) => {
    if (_offlineQueue.length === 0) return res.json({ success: true, processed: 0 });
    if (!deps.rendererReady()) return res.status(503).json({ error: 'Window not ready', code: 'SERVICE_UNAVAILABLE', status: 503 });
    const items = _offlineQueue.slice();
    _offlineQueue.length = 0;
    let processed = 0;
    const errors = [];
    for (const item of items) {
      try {
        if (item.type === 'expense') {
          const { description, amount, category, date, payee } = item.body;
          if (!validateAmount(amount)) { errors.push({ type: 'expense', error: 'Invalid amount' }); continue; }
          const amountNum = Math.round((parseFloat(amount) || 0) * 100) / 100;
          if (amountNum <= 0) { errors.push({ type: 'expense', error: 'Amount must be greater than 0' }); continue; }
          const cat = EXPENSE_CATS.includes(category) ? category : 'Other';
          await deps.rendererExec(`dbAdd('expenses', { date: ${JSON.stringify(sanitize(date) || todayStr())}, category: ${JSON.stringify(cat)}, description: ${JSON.stringify(sanitize(description))}, amount: ${amountNum}, payee: ${JSON.stringify(sanitize(payee))}, createdAt: new Date().toISOString() })`);
        } else if (item.type === 'payment') {
          const { clientId, amount, type, date } = item.body;
          if (!validateAmount(amount)) { errors.push({ type: 'payment', error: 'Invalid amount' }); continue; }
          const amtNum = Math.round((parseFloat(amount) || 0) * 100) / 100;
          if (amtNum <= 0) { errors.push({ type: 'payment', error: 'Amount must be greater than 0' }); continue; }
          const safeDate = sanitize(date) || new Date().toISOString().split('T')[0];
          await deps.rendererExec(`(async()=>{const c=await dbGet('clients',${JSON.stringify(clientId)});const balBefore=c?(c.balance||0):0;const pt=${JSON.stringify(type)}||(amtNum>=balBefore?'Full':'Partial');await dbAdd('payments',{clientId:${JSON.stringify(clientId)},amount:${amtNum},type:pt,date:${JSON.stringify(safeDate)},notes:'',createdAt:new Date().toISOString()});if(c)await dbPut('clients',{...c,balance:balBefore-${amtNum}});})()`);
        } else if (item.type === 'sale') {
          const { clientId, items, paymentMethod, discount, scDiscount, amountPaid, useRedeemed } = item.body;
          if (!items || !Array.isArray(items) || items.length === 0) { errors.push({ type: 'sale', error: 'No items' }); continue; }
          const invNos = JSON.parse(await deps.rendererExec(`JSON.stringify(state.transactions.filter(t=>t.invoiceNo?.startsWith('INV-')).map(t=>parseInt(t.invoiceNo.replace('INV-',''))||0))`));
          const nextNo = invNos.length > 0 ? Math.max(...invNos) + 1 : 1;
          const invoiceNo = 'INV-' + String(nextNo).padStart(5,'0');
          const subtotal = r2(items.reduce((s, i) => s + ((i.qty||1) * (i.unitCost || 0)), 0));
          const totalInterest = r2(items.reduce((s, i) => s + lineInterest((i.qty||1) * (i.unitCost || 0), i.intRate, i.date, todayStr()), 0));
          const scDisc = r2(Math.min(subtotal, Math.max(0, parseFloat(scDiscount) || 0)));
          const baseDisc = r2(Math.max(scDisc, parseFloat(discount) || 0));
          const clientData = clientId ? JSON.parse(await deps.rendererExec(`JSON.stringify(await dbGet('clients', ${JSON.stringify(clientId)}))`)) : null;
          const clientName = clientData ? clientData.name : 'Walk-in';
          const payMethod = paymentMethod || 'Cash';
          let redeemedUsed = 0;
          if (useRedeemed && clientData && (parseFloat(clientData.redeemedDiscount) || 0) > 0) {
            redeemedUsed = r2(Math.min(Math.max(0, subtotal + totalInterest - baseDisc), parseFloat(clientData.redeemedDiscount) || 0));
          }
          const d = r2(baseDisc + redeemedUsed);
          const grandTotal = Math.max(0, r2(subtotal + totalInterest - d));
          const hasExplicitPaid = amountPaid !== undefined && amountPaid !== null && amountPaid !== '';
          const paidNow = hasExplicitPaid ? r2(Math.min(grandTotal, Math.max(0, parseFloat(amountPaid) || 0))) : (payMethod === 'Cash' ? grandTotal : 0);
          const addedToBalance = hasExplicitPaid ? (clientId ? r2(Math.max(0, grandTotal - paidNow)) : 0) : ((clientId && payMethod !== 'Cash') ? grandTotal : 0);
          const balanceAdded = addedToBalance > 0;
          for (const it of items) {
            if (it.invId || !it.description) continue;
            it.invId = await deps.rendererExec(`(async()=>{const desc=${JSON.stringify(String(it.description).trim())};const qty=${Math.max(1,parseInt(it.qty)||1)};const unitCost=${it.unitCost||0};if(!desc)return null;const all=await dbAll('inventory');const f=all.find(i=>String(i.name||'').trim().toLowerCase()===desc.toLowerCase());if(f)return f.id;const n={name:desc,description:'',sku:'',category:'',stock:qty,minStock:5,lowStock:5,costPrice:0,sellPrice:unitCost,price:unitCost,image:null,variants:[],createdAt:new Date().toISOString()};const id=await dbAdd('inventory',n);return id;})()`);
          }
          const status = (grandTotal <= 0 || (hasExplicitPaid && addedToBalance === 0)) ? 'paid' : 'pending';
          const txnData = JSON.stringify({ invoiceNo, clientId: clientId || null, clientName, date: todayStr(), createdAt: new Date().toISOString(), items: items.map(i => { const sub = (i.qty||1) * (i.unitCost || 0); return { ...i, amount: Math.round((sub + lineInterest(sub, i.intRate, i.date, todayStr())) * 100) / 100 }; }), subtotal, totalInterest, discount: d, scDiscount: scDisc, grandTotal, amountPaid: paidNow, paymentMethod: payMethod, status, balanceAdded });
          await deps.rendererExec(`dbAdd('transactions', ${txnData})`);
          for (const it of items) {
            const invId = it.invId;
            if (invId) await deps.rendererExec(`(async()=>{const i=await dbGet('inventory',${JSON.stringify(invId)});if(i){i.stock=(i.stock||0)-${parseInt(it.qty)||1};const vn=${JSON.stringify(it.variantName||null)};if(vn&&i.variants){const v=i.variants.find(x=>x.name===vn);if(v)v.stock=(v.stock||0)-${parseInt(it.qty)||1};}await dbPut('inventory',i);}})()`);
          }
          if (clientId && (balanceAdded || redeemedUsed > 0)) await deps.rendererExec(`(async()=>{const c=await dbGet('clients',${JSON.stringify(clientId)});if(c){if(${balanceAdded})c.balance=Math.round(((c.balance||0)+${addedToBalance})*100)/100;if(${redeemedUsed}>0)c.redeemedDiscount=Math.max(0,Math.round(((c.redeemedDiscount||0)-${redeemedUsed})*100)/100);await dbPut('clients',c);}})()`);
        }
        processed++;
      } catch (e) { errors.push({ type: item.type, error: e.message }); }
    }
    bump({ source: 'api', kind: 'offline-process' });
    res.json({ success: true, processed, errors });
  }));

  // Counter receipt printing from a phone: reprints a sale on the desktop's
  // configured thermal printer. Cashier-allowed (counter work).
  router.post('/api/print-thermal', wrap(async (req, res) => {
    try {
      if (typeof deps.printThermal !== 'function') return res.status(503).json({ success: false, error: 'Printing not available' });
      const dump = await load('transactions', 'settings');
      const s = {};
      (dump.settings || []).forEach(x => { s[x.key] = x.value; });
      if (!s.thermalHost) return res.status(400).json({ success: false, error: 'Set the Thermal Printer IP in desktop Settings first' });
      const peso = (n) => '₱' + (Number(n) || 0).toFixed(2);
      const lines = [];
      let t = null;
      // A caller may send a ready document (e.g. a client statement) as `lines`,
      // otherwise `transactionId` reprints a saved sale.
      if (req.body && Array.isArray(req.body.lines)) {
        for (const l of req.body.lines.slice(0, 400)) {
          if (!l || typeof l.text !== 'string') continue;
          const line = { text: String(l.text).slice(0, 200) };
          if (l.t) line.t = String(l.t).slice(0, 8);
          if (l.bold) line.bold = true;
          if (l.size) line.size = String(l.size).slice(0, 8);
          lines.push(line);
        }
        if (!lines.length) return res.status(400).json({ success: false, error: 'lines required' });
      } else {
        const id = req.body && (req.body.transactionId ?? req.body.id);
        if (id === undefined || id === null || id === '') return res.status(400).json({ success: false, error: 'transactionId required' });
        t = (dump.transactions || []).find(x => String(x.id) === String(id) || x.invoiceNo === String(id));
        if (!t) return res.status(404).json({ success: false, error: 'Transaction not found' });
      }
      if (t) {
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
      (t.items || []).forEach(item => {
        // Desktop sales store the quantity in `name` (a string); phone sales
        // also set `qty`. Accept either so a reprint never prints qty 1.
        const rawQty = (item.qty != null && item.qty !== '') ? item.qty : item.name;
        const qt = parseFloat(rawQty) || 1;
        const qn = String(item.qtyName || ((item.description && item.name && item.name !== item.description) ? item.name : '') || '').trim();
        const qLabel = (qn && !/^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(qn)) ? qn : String(qt);
        const p = item.unitCost || item.price || 0;
        const sub = Number(item.amount) || (qt * p);
        const label = (item.description || 'Item') + (item.variantName ? ' (' + item.variantName + ')' : '');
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
      if (s.registeredForVat === 'true' && Number(t.vatExclusive) > 0) {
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
      const r = await deps.printThermal({ host: s.thermalHost, port: s.thermalPort || '9100', lines });
      if (!r || !r.success) return res.status(502).json({ success: false, error: (r && r.error) || 'Print failed' });
      try { await deps.rendererExec(`(async()=>{try{await logAudit('print','Mobile print ' + ${JSON.stringify(t ? (t.invoiceNo || '') : 'statement')} + ${JSON.stringify(devTag(req))});}catch(e){}})()`); } catch (e) {}
      res.json({ success: true });
    } catch (err) { res.status(500).json({ success: false, error: 'Print failed' }); }
  }));

  // Full sale detail (items included) for receipts and sharing. Counter-visible.
  router.get('/api/transactions/:id', wrap(async (req, res) => {
    const dump = await load('transactions');
    const t = (dump.transactions || []).find(x => String(x.id) === String(req.params.id) || x.invoiceNo === String(req.params.id));
    if (!t) return res.status(404).json({ error: 'Transaction not found' });
    res.json({
      id: t.id, invoiceNo: t.invoiceNo, clientId: t.clientId || null, clientName: t.clientName,
      paymentMethod: t.paymentMethod, date: t.date, createdAt: t.createdAt,
      grandTotal: t.grandTotal, subtotal: t.subtotal, totalInterest: t.totalInterest,
      discount: t.discount, scDiscount: t.scDiscount,
      amountPaid: parseFloat(t.amountPaid) || 0, balanceAdded: !!t.balanceAdded,
      vatExclusive: parseFloat(t.vatExclusive) || 0, vatAmount: parseFloat(t.vatAmount) || 0, vatRate: parseFloat(t.vatRate) || 0,
      status: t.status, items: t.items || []
    });
  }));

  // Change a recorded sale's payment method (e.g. Cash -> Credit). When the
  // credit flag flips, the client's debt moves by the sale total, so a mis-keyed
  // Cash entry becomes a real utang balance. Owner-only: it rewrites money.
  router.put('/api/transactions/:id', wrap(async (req, res) => {
    const pm = req.body && req.body.paymentMethod;
    if (!['Cash','GCash','Maya','Bank Transfer','Credit (Utang)'].includes(pm)) {
      return res.status(400).json({ error: 'Invalid payment method' });
    }
    if (!deps.rendererReady()) return res.status(503).json({ error: 'Window not ready' });
    const r = JSON.parse(await deps.rendererExec(`JSON.stringify(await (async()=>{
      const list=await dbAll('transactions');
      const t=list.find(x=>x.invoiceNo===${JSON.stringify(String(req.params.id))}||String(x.id)===${JSON.stringify(String(req.params.id))});
      if(!t)return {ok:false,error:'not found'};
      if(t.status==='voided'||t.status==='return'||t.status==='interest')return {ok:false,error:'closed'};
      const pm=${JSON.stringify(pm)};
      const oldDebt=(${txnDebtAdded.toString()})(t);
      const newAdded=!!(t.clientId&&pm!=='Cash');
      const newPaid=newAdded?0:(t.grandTotal||0);
      const newDebt=newAdded?(t.grandTotal||0):0;
      if(oldDebt!==newDebt&&t.clientId){
        const c=await dbGet('clients',t.clientId);
        if(c){const delta=Math.round((newDebt-oldDebt)*100)/100;const stale=!!(newDebt>oldDebt&&c.dueDate&&c.dueDate<${JSON.stringify(todayStr())}&&(c.balance||0)<=0);c.balance=Math.round(((c.balance||0)+delta)*100)/100;if(stale)c.dueDate='';await dbPut('clients',c);}
      }
      t.paymentMethod=pm;t.balanceAdded=newAdded;t.amountPaid=newPaid;t.editedAt=new Date().toISOString();
      await dbPut('transactions',t);
      return {ok:true,invoiceNo:t.invoiceNo};
    })())`));
    if (!r || !r.ok) return res.status(r && r.error === 'not found' ? 404 : 400).json({ success: false, error: (r && r.error) || 'Update failed' });
    try { await deps.rendererExec(`(async()=>{try{await logAudit('sale-edit','Payment -> ' + ${JSON.stringify(pm)} + ' ' + ${JSON.stringify(String(r.invoiceNo || req.params.id))} + ${JSON.stringify(devTag(req))});}catch(e){}})()`); } catch (e) {}
    deps.notify({ source: 'api', kind: 'sale-edit' });
    res.json({ success: true, paymentMethod: pm });
  }));

  // Void a sale: reverses stock and any added credit balance, marks voided.
  // Returns void backward (the negative lines are un-restocked). Destroys
  // nothing (record kept for audit). Owner-only: voids rewrite books.
  router.post('/api/void', wrap(async (req, res) => {
    const ref = req.body && (req.body.invoiceNo ?? req.body.id);
    if (ref === undefined || ref === null || String(ref).trim() === '') {
      return res.status(400).json({ error: 'invoiceNo required' });
    }
    if (!deps.rendererReady()) return res.status(503).json({ error: 'Window not ready' });
    const r = JSON.parse(await deps.rendererExec(`JSON.stringify(await (async()=>{
      const list=await dbAll('transactions');
      const t=list.find(x=>x.invoiceNo===${JSON.stringify(String(ref))}||String(x.id)===${JSON.stringify(String(ref))});
      if(!t||t.status==='voided')return {ok:false,code:404,error:'Sale not found or already voided'};
      if(t.status!=='pending'&&t.status!=='paid'&&t.status!=='return')return {ok:false,code:400,error:'Only active sales and returns can be voided'};
      for(const it of (t.items||[])){
        if(it.invId){
          const i=await dbGet('inventory',it.invId);
          if(i){
            const q=(${signedQty.toString()})(it);
            i.stock=(i.stock||0)+q;
            const vn=it.variantName;
            if(vn&&i.variants){const v=i.variants.find(x=>x.name===vn);if(v)v.stock=(v.stock||0)+q;}
            await dbPut('inventory',i);
          }
        }
      }
      const debtRev=(${txnDebtAdded.toString()})(t);
      if(debtRev&&t.clientId){const c=await dbGet('clients',t.clientId);if(c){c.balance=Math.round(((c.balance||0)-debtRev)*100)/100;await dbPut('clients',c);}}
      t.status='voided';t.voidedAt=new Date().toISOString();
      await dbPut('transactions',t);return {ok:true,invoiceNo:t.invoiceNo};
    })())`));
    if (!r || !r.ok) return res.status((r && r.code) || 400).json({ error: (r && r.error) || 'Void failed' });
    try { await deps.rendererExec(`(async()=>{try{await logAudit('sale-void','Mobile void ' + ${JSON.stringify(String(ref))} + ${JSON.stringify(devTag(req))});}catch(e){}})()`); } catch (e) {}
    deps.notify({ source: 'api', kind: 'void' });
    res.json({ success: true });
  }));

  // Payment edit/delete with balance rebalancing. Owner-only (money records).
  router.put('/api/payments/:id', wrap(async (req, res) => {
    const amt = parseFloat(req.body && req.body.amount);
    if (!validateAmount(amt) || amt <= 0) return res.status(400).json({ error: 'Valid amount required' });
    if (!deps.rendererReady()) return res.status(503).json({ error: 'Window not ready' });
    const ref = req.body && req.body.referenceNo !== undefined ? String(req.body.referenceNo || '').trim().slice(0, 40) : null;
    const rawDate = req.body && req.body.date ? String(req.body.date).slice(0, 10) : '';
    const newDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : null;
    const ok = JSON.parse(await deps.rendererExec(`JSON.stringify(await (async()=>{
      const p=await dbGet('payments',${JSON.stringify(req.params.id)});
      if(!p)return false;
      const diff=${Math.round(amt * 100) / 100}-(p.amount||0);
      p.amount=${Math.round(amt * 100) / 100};
      ${ref !== null ? `p.referenceNo=${JSON.stringify(ref)};` : ''}
      ${newDate !== null ? `p.date=${JSON.stringify(newDate)};` : ''}
      await dbPut('payments',p);
      if(p.clientId){const c=await dbGet('clients',p.clientId);if(c){c.balance=(c.balance||0)-diff;await dbPut('clients',c);}}
      return true;
    })())`));
    if (!ok) return res.status(404).json({ error: 'Payment not found' });
    try { await deps.rendererExec(`(async()=>{try{await logAudit('payment','Mobile payment edit' + ${JSON.stringify(devTag(req))});}catch(e){}})()`); } catch (e) {}
    deps.notify({ source: 'api', kind: 'payment' });
    res.json({ success: true });
  }));

  router.delete('/api/payments/:id', wrap(async (req, res) => {
    if (!deps.rendererReady()) return res.status(503).json({ error: 'Window not ready' });
    const ok = JSON.parse(await deps.rendererExec(`JSON.stringify(await (async()=>{
      const p=await dbGet('payments',${JSON.stringify(req.params.id)});
      if(!p)return false;
      await dbDel('payments',p.id);
      if(p.clientId){const c=await dbGet('clients',p.clientId);if(c){c.balance=(c.balance||0)+(p.amount||0);await dbPut('clients',c);}}
      return true;
    })())`));
    if (!ok) return res.status(404).json({ error: 'Payment not found' });
    try { await deps.rendererExec(`(async()=>{try{await logAudit('payment','Mobile payment delete' + ${JSON.stringify(devTag(req))});}catch(e){}})()`); } catch (e) {}
    deps.notify({ source: 'api', kind: 'payment' });
    res.json({ success: true });
  }));
  // restocks the items and reverses a credit balance. Money-out, so the role
  // gate above keeps cashier phones out. Partial lines are validated against
  // what is still returnable (original minus earlier returns).
  router.post('/api/returns', wrap(async (req, res) => {
    const ref = req.body && (req.body.invoiceNo ?? req.body.id);
    if (ref === undefined || ref === null || String(ref).trim() === '') {
      return res.status(400).json({ error: 'invoiceNo required' });
    }
    const wantItems = req.body && req.body.items;
    if (wantItems !== undefined) {
      if (!Array.isArray(wantItems) || !wantItems.length || wantItems.length > 100) {
        return res.status(400).json({ error: 'items must be a non-empty list (max 100)' });
      }
      for (const li of wantItems) {
        const q = parseFloat(li && li.qty);
        if (!li || (!li.invId && !li.description) || isNaN(q) || q <= 0) {
          return res.status(400).json({ error: 'each line needs an item and qty > 0' });
        }
      }
    }
    if (!deps.rendererReady()) return res.status(503).json({ error: 'Window not ready' });
    const orig = JSON.parse(await deps.rendererExec(`JSON.stringify((await dbAll('transactions')).find(t => t.invoiceNo === ${JSON.stringify(String(ref))} || String(t.id) === ${JSON.stringify(String(ref))}) || null)`));
    if (!orig) return res.status(404).json({ error: 'Original sale not found' });
    // Returns only make sense against a live sale: a voided sale was cancelled
    // and a return-of-a-return would corrupt stock and refunds.
    if (orig.status === 'voided') return res.status(400).json({ error: 'Cannot return a voided sale' });
    if (orig.status === 'return') return res.status(400).json({ error: 'Cannot return a return; void it instead if wrong' });
    if (!Array.isArray(orig.items) || !orig.items.length) return res.status(400).json({ error: 'Original sale has no item lines' });
    const prior = JSON.parse(await deps.rendererExec(`JSON.stringify((await dbAll('transactions')).filter(t => t.status === 'return' && (${JSON.stringify(orig.id)} !== null && t.refId === ${JSON.stringify(orig.id)} || t.refInvoiceNo === ${JSON.stringify(orig.invoiceNo || '')})))`)) || [];
    const keyOf = (i) => {
      const base = (i.invId !== undefined && i.invId !== null && i.invId !== '' ? 'id:' + i.invId : 'nm:' + String(i.description || i.name || '').trim().toLowerCase());
      const vn = String(i.variantName || '').trim().toLowerCase();
      return vn ? base + '|v:' + vn : base;
    };
    // Unit cost must be resolved from the ORIGINAL line (amount ÷ original
    // qty) before qty is replaced by the requested count. Using the requested
    // qty here inflates partial refunds on multi-unit lines.
    const unitFromOrig = (line) => {
      const q0 = lineQtyAbs(line);
      const a = parseFloat(line.amount);
      if (a) return a / q0;
      return parseFloat(line.unitCost || line.price) || 0;
    };
    const remaining = {};
    for (const i of orig.items) {
      const k = keyOf(i);
      remaining[k] = remaining[k] || { item: i, left: 0 };
      remaining[k].left += lineQtyAbs(i);
    }
    for (const r of prior) {
      for (const i of (r.items || [])) {
        const k = keyOf(i);
        if (remaining[k]) remaining[k].left -= lineQtyAbs(i);
      }
    }
    let requested = [];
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
        if (!slot || slot.left + 1e-6 < q) {
          return res.status(400).json({ error: 'Cannot return that much: ' + (probe.description || ('#' + probe.invId)) });
        }
        slot.left = Math.round((slot.left - q) * 1000) / 1000;
        requested.push({ ...slot.item, qty: q, _u: unitFromOrig(slot.item) });
      }
    } else {
      for (const k of Object.keys(remaining)) {
        if (remaining[k].left > 0) requested.push({ ...remaining[k].item, qty: remaining[k].left, _u: unitFromOrig(remaining[k].item) });
      }
      if (!requested.length) return res.status(400).json({ error: 'That sale was already fully returned' });
    }
    const result = await enqueueInvoiceJob(async () => {
      const invNos = JSON.parse(await deps.rendererExec(`JSON.stringify(state.transactions.filter(t=>t.invoiceNo?.startsWith('INV-')).map(t=>parseInt(t.invoiceNo.replace('INV-',''))||0))`));
      const nextNo = invNos.length > 0 ? Math.max(...invNos) + 1 : 1;
      const invoiceNo = 'INV-' + String(nextNo).padStart(5, '0');
      // Line amounts already carry per-line interest (as stored by /api/sales);
      // discounts are prorated so a full return refunds exactly grandTotal.
      const unitOf = (line) => (typeof line._u === 'number') ? line._u : unitFromOrig(line);
      const origSub = (orig.items || []).reduce((s, i) => s + (lineQtyAbs(i) * unitOf(i)), 0);
      let retSub = 0;
      const items = requested.map(r => {
        const unit = unitOf(r);
        const q = Math.abs(parseFloat(r.qty)) || 1;
        const amt = q * unit;
        retSub += amt;
        const clean = { ...r, qty: -q, amount: -amt };
        delete clean._u;
        return clean;
      });
      const discShare = origSub > 0 ? (parseFloat(orig.discount) || 0) * (retSub / origSub) : 0;
      const grandTotal = -(Math.max(0, retSub - discShare));
      const absTotal = Math.abs(grandTotal);
      const partial = requested.length !== (orig.items || []).length || (orig.items || []).some(i => {
        const k = keyOf(i);
        return (remaining[k] ? remaining[k].left : 0) > 0;
      });
      const txnData = JSON.stringify({ invoiceNo, clientId: orig.clientId || null, clientName: orig.clientName || 'Walk-in', date: todayStr(), createdAt: new Date().toISOString(), items, subtotal: -retSub, totalInterest: 0, discount: 0, scDiscount: 0, grandTotal, paymentMethod: orig.paymentMethod || 'Cash', status: 'return', refId: orig.id || null, refInvoiceNo: orig.invoiceNo || null, partial: !!partial });
      await deps.rendererExec(`dbAdd('transactions', ${txnData})`);
      for (const item of items) {
        const q = Math.abs(parseFloat(item.qty)) || 1;
        if (item.invId) await deps.rendererExec(`(async()=>{const i=await dbGet('inventory',${JSON.stringify(item.invId)});if(i){const q=${q};i.stock=Math.round(((i.stock||0)+q)*1000)/1000;const vn=${JSON.stringify(item.variantName || null)};if(vn&&i.variants){const v=i.variants.find(x=>x.name===vn);if(v)v.stock=Math.round(((v.stock||0)+q)*1000)/1000;}await dbPut('inventory',i);}})()`);
      }
      if (orig.clientId) await deps.rendererExec(`(async()=>{const c=await dbGet('clients',${JSON.stringify(orig.clientId)});if(c && ${JSON.stringify(orig.paymentMethod || 'Cash')} !== 'Cash'){c.balance=(c.balance||0)-${absTotal};await dbPut('clients',c);}})()`);
      await deps.rendererExec(`(async()=>{try{await logAudit('return','Mobile return ' + ${JSON.stringify(orig.invoiceNo || '')} + ' → ' + ${JSON.stringify(invoiceNo)} + ' - ₱' + (${absTotal}).toFixed(2) + ${partial ? ' (partial)' : ''} + ${JSON.stringify(devTag(req))});}catch(e){}})()`);
      bump({ source: 'api', kind: 'return' });
      return { success: true, invoiceNo };
    });
    res.json(result);
  }));

  // Product photo from a phone camera. Owner-only (catalog data); images are
  // downscaled on the phone before upload, capped again here.
  router.post('/api/inventory/:id/photo', wrap(async (req, res) => {
    const img = req.body && req.body.image;
    if (typeof img !== 'string' || !img.startsWith('data:image/') || img.length > 700000) {
      return res.status(400).json({ error: 'Photo must be an image data URL under ~700KB' });
    }
    if (!deps.rendererReady()) return res.status(503).json({ error: 'Window not ready' });
    const saved = JSON.parse(await deps.rendererExec(`JSON.stringify(await (async()=>{const i=await dbGet('inventory',${JSON.stringify(req.params.id)});if(!i)return null;i.image=${JSON.stringify(img)};i.updatedAt=new Date().toISOString();await dbPut('inventory',i);return {name:i.name};})())`));
    if (!saved) return res.status(404).json({ error: 'Item not found' });
    try { await deps.rendererExec(`(async()=>{try{await logAudit('inventory','Photo updated: ' + ${JSON.stringify(saved.name || '')} + ${JSON.stringify(devTag(req))});}catch(e){}})()`); } catch (e) {}
    bump({ source: 'api', kind: 'inventory-photo' });
    res.json({ success: true });
  }));

  router.post('/api/auth/verify', wrap(async (req, res) => {
    const { token } = req.body;
    let valid = false;
    try {
      if (typeof deps.verifyToken === 'function') valid = !!(deps.verifyToken(token) || {}).ok;
      else valid = !!token && token === deps.lanToken;
    } catch (e) { valid = false; }
    if (!valid) {
      return res.json({ valid: false });
    }
    const dump = await load('settings');
    const s = {};
    (dump.settings || []).forEach(x => { s[x.key] = x.value; });
    res.json({ valid: true, shopName: s.shopName || 'My Sari-Sari Store' });
  }));

  // Overdue SMS reminders via the desktop's configured gateway (costs apply
  // per message — owner-only). Runs the same routine as Settings → Reminders.
  router.post('/api/sms-reminders', wrap(async (req, res) => {
    if (!deps.rendererReady()) return res.status(503).json({ error: 'Window not ready' });
    if (typeof deps.sendRemindersNow !== 'function') return res.status(503).json({ error: 'SMS not available' });
    const r = await deps.sendRemindersNow();
    if (r && r.error) return res.status(400).json({ success: false, error: r.error });
    res.json({ success: true, sent: (r && r.sent) || 0, failed: (r && r.failed) || 0, total: (r && r.total) || 0 });
  }));

  // Quick-sale presets for the phone counter screen. Read-only list.
  router.get('/api/quick-items', wrap(async (req, res) => {
    const dump = await load('quickItems');
    res.json((dump.quickItems || []).map(q => ({ id: q.id, name: q.name, price: q.price, invId: q.invId || null })));
  }));

  router.get('/api/access-control', (req, res) => {
    res.json(getAccessControl());
  });

  router.post('/api/access-control/whitelist', (req, res) => {
    const { action, ip } = req.body;
    if (!ip) return res.status(400).json({ error: 'IP required' });
    if (action === 'add') {
      addToWhitelist(ip);
    } else if (action === 'remove') {
      removeFromWhitelist(ip);
    } else {
      return res.status(400).json({ error: 'Action must be add or remove' });
    }
    res.json(getAccessControl());
  });

  router.post('/api/access-control/blacklist', (req, res) => {
    const { action, ip } = req.body;
    if (!ip) return res.status(400).json({ error: 'IP required' });
    if (action === 'add') {
      addToBlacklist(ip);
    } else if (action === 'remove') {
      removeFromBlacklist(ip);
    } else {
      return res.status(400).json({ error: 'Action must be add or remove' });
    }
    res.json(getAccessControl());
  });

  return router;
}

module.exports = { createLanApiRouter, lineInterest, getOfflineQueue, clearOfflineQueue, getAccessControl, addToWhitelist, removeFromWhitelist, addToBlacklist, removeFromBlacklist };
