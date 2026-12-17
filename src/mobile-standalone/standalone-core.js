// ---------- STANDALONE CORE ----------
// Local-first replacements for the network/session layer. Same function
// names and response shapes as the LAN client, so every shared view works
// unchanged. No imports/exports: concatenated. Requires store.js first.
const IS_STANDALONE = true;
const STANDALONE_VERSION = '4.8.67';
function isNativeApp() {
  try { return !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()); } catch (e) { return false; }
}
function nativePlugin(name) {
  try { return (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins[name]) || null; } catch (e) { return null; }
}
const API = '';
const HDR = () => ({});
const peso = (n) => '₱' + (Number(n) || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// A negative balance is a credit the store holds for the client; label it on
// statements instead of showing a bare negative. (core.js defines this for the
// paired app; the standalone bundle needs its own copy.)
function pesoBal(n) { const v = Number(n) || 0; return v < 0 ? peso(Math.abs(v)) + ' ' + (typeof T === 'function' ? T('cli.credit') : 'credit') : peso(v); }
function esc(s) { const d = document.createElement('div'); d.textContent = s == null ? '' : s; return d.innerHTML; }
// escAttr: esc() does NOT escape quotes (text-node serialization leaves ' and
// " raw), so it is unsafe inside attribute values and quoted JS strings.
// Use this for value="...", placeholder="...", data-* and similar spots.
function escAttr(s) { return esc(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }
// jsArg: a JS literal safe to embed inside a double-quoted onclick attribute.
// JSON.stringify's own double quotes would otherwise close the attribute early,
// truncating the handler into a silently dead button.
function jsArg(x) { const s = JSON.stringify(x); return (s === undefined ? 'null' : s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '\\u0027').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
// Local YYYY-MM-DD (matches the store _todayStr; toISOString would be UTC
// and can disagree near midnight).
function phoneToday() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
// Typeable date fields: Android's native date picker has no keyboard, so date
// inputs are text boxes with a numeric keypad. onDateInput auto-inserts the
// dashes while typing; validDateStr accepts only a complete, real YYYY-MM-DD.
function onDateInput(el) {
  if (!el) return;
  const digits = String(el.value || '').replace(/\D/g, '').slice(0, 8);
  let out = digits;
  if (digits.length > 4) out = digits.slice(0, 4) + '-' + digits.slice(4, 6) + (digits.length > 6 ? '-' + digits.slice(6) : '');
  if (el.value !== out) el.value = out;
}
function validDateStr(s) {
  const v = String(s || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return '';
  const y = +v.slice(0, 4), m = +v.slice(5, 7), d = +v.slice(8, 10);
  const dt = new Date(v + 'T00:00:00');
  if (isNaN(dt.getTime()) || dt.getFullYear() !== y || dt.getMonth() + 1 !== m || dt.getDate() !== d) return '';
  return v;
}
function dateTypedAttrs() {
  return 'type="text" inputmode="numeric" maxlength="10" autocomplete="off" placeholder="YYYY-MM-DD" oninput="onDateInput(this)"';
}
// Calendar affordance beside a typeable date. A transparent native
// <input type="date"> sits over the icon, so a REAL tap opens the system
// picker (programmatic showPicker/click is unreliable in Android WebView);
// the chosen day is written back into the text field. Typing AND picking work.
function datePickBtn(targetId) {
  const id = String(targetId).replace(/'/g, "\\'");
  const onchange = "if(this.value){var t=document.getElementById('" + id + "');if(t){t.value=this.value;try{t.dispatchEvent(new Event('change',{bubbles:true}));}catch(e){}}}";
  return '<span class="relative inline-flex shrink-0" style="width:2.9rem;min-height:2.2rem;align-self:stretch">'
    + '<span class="absolute inset-0 flex items-center justify-center rounded-lg border border-white/10 text-gray-300" style="background:rgba(30,41,59,.6);pointer-events:none">' + icon('calendar', 16) + '</span>'
    + '<input type="date" aria-label="Pick a date" onchange="' + onchange + '" style="position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer" />'
    + '</span>';
}
// Line interest: rate is %/MONTH, prorated by whole days from the line date
// (min 1 day): sub * rate/100 * days/30.
function lineIntCalc(sub, rate, dateStr, todayStr) {
  sub = Number(sub) || 0; rate = Number(rate) || 0;
  if (!sub || !rate) return 0;
  const t = String(todayStr || phoneToday()).slice(0, 10);
  const d = String(dateStr || t).slice(0, 10);
  let days = Math.floor((new Date(t) - new Date(d)) / 86400000);
  if (isNaN(days)) return 0;
  days = Math.max(1, days);
  return Math.round(sub * (rate / 100) * (days / 30) * 100) / 100;
}
function fmtDate(d) {
  if (!d) return '';
  const dt = new Date(d);
  if (isNaN(dt)) return d;
  return dt.toLocaleDateString('en-PH', { month: 'short', day: 'numeric' });
}
let data = { stats: null, clients: [], inventory: [], transactions: [], expenses: [], suppliers: [], purchaseOrders: [], reports: null, settings: {}, quickItems: [] };
let cart = [];
let currentView = 'home';
let navModalOpen = false;
let qStepQty = 1;
let qStepQtyName = '1';
let poItems = [];
let refreshBusy = false;
// Standalone: one owner, always signed in. No pairing, no tokens.
function getToken() { return 'local'; }
function getClaim() { return ''; }
function phoneRole() {
  try { return localStorage.getItem('slpStandaloneRole') === 'cashier' ? 'cashier' : 'owner'; } catch (e) { return 'owner'; }
}
// Local API: same paths, same shapes, zero network.
async function apiGet(path) {
  try {
    return await localApi('GET', path);
  } catch (e) {
    throw new Error((e && e.json && e.json.error) || (e && e.message) || ('HTTP ' + (e && e.status)));
  }
}
// CSV routes on the local API return { success, csv }; expose the same raw
// text contract as the LAN client so the shared Reports view works unchanged.
async function apiGetText(path) {
  const r = await apiGet(path);
  if (typeof r === 'string') return r;
  if (r && typeof r.csv === 'string') return r.csv;
  throw new Error('empty report');
}
async function apiPostRaw(path, body, method) {
  let j;
  try {
    j = await localApi(method || 'POST', path, body);
  } catch (e) {
    throw new Error((e && e.json && e.json.error) || (e && e.message) || ('HTTP ' + (e && e.status)));
  }
  if (!j || j.success === false) throw new Error((j && j.error) || 'Request failed');
  return j;
}
async function apiPost(path, body, method) { return apiPostRaw(path, body, method); }
let itemImages = {};
async function loadItemImages() {
  try {
    const missing = (data.inventory || []).map(i => i.id).filter(id => id !== undefined && id !== null && !(id in itemImages));
    if (!missing.length) return;
    for (let k = 0; k < missing.length; k += 100) {
      const chunk = missing.slice(k, k + 100);
      const m = await apiGet('/api/inventory/images?ids=' + chunk.map(id => encodeURIComponent(id)).join(',')).catch(() => null);
      if (m) for (const id of Object.keys(m)) itemImages[id] = m[id] || null;
      chunk.forEach(id => { if (!(id in itemImages)) itemImages[id] = null; });
    }
  } catch (e) {}
}
function itemImage(item) {
  try {
    if (!item) return '';
    if (item.image) return item.image;
    return itemImages[item.id] || '';
  } catch (e) { return ''; }
}
function applyRoleGating() {
  try {
    const hide = phoneRole() === 'cashier';
    document.querySelectorAll('[data-nav="reports"], [data-nav="expenses"], [data-nav="suppliers"], [data-nav="purchase-orders"]').forEach(el => {
      el.style.display = hide ? 'none' : '';
    });
  } catch (e) {}
}
function applyBrand() {
  try {
    const el = document.getElementById('brand-name');
    if (el) el.textContent = (data.settings && data.settings.shopName) || 'Shop Ledger PH';
  } catch (e) {}
}
function toast(msg, type) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const el = document.createElement('div');  el.className = (type === 'err' ? 'bg-red-600' : type === 'ok' ? 'bg-green-600' : 'bg-blue-600') + ' text-white text-sm px-4 py-3 rounded-xl shadow-xl border border-white/10 slide-in text-center';
  el.textContent = msg;
  root.appendChild(el);
  setTimeout(() => { el.style.transition = 'opacity .3s'; el.style.opacity = '0'; setTimeout(() => { try { el.remove(); } catch (e) {} }, 300); }, 2600);
}
let audioCtx = null;
function buzz(pattern) {
  try {
    const H = nativePlugin('Haptics');
    if (H && typeof H.vibrate === 'function') {
      H.vibrate({ duration: Array.isArray(pattern) ? pattern[0] : (pattern || 15) }).catch(() => {});
      return;
    }
    if (navigator.vibrate) navigator.vibrate(pattern);
  } catch (e) {}
}
function beep(freq, dur, delay) {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    audioCtx = audioCtx || new AC();
    if (audioCtx.state === 'suspended') { try { audioCtx.resume().catch(() => {}); } catch (e) {} }
    const t = audioCtx.currentTime + (delay || 0);
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = 'sine'; o.frequency.value = freq || 880;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.22, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + (dur || 0.12));
    o.connect(g); g.connect(audioCtx.destination);
    o.start(t); o.stop(t + (dur || 0.12) + 0.05);
  } catch (e) {}
}
function feelAdd() { buzz(12); beep(660, 0.08); }
function feelOk() { buzz(15); beep(880, 0.1); }
function feelSale() { buzz([20, 40, 20]); beep(660, 0.1); beep(990, 0.16, 0.12); }
function feelErr() { buzz([45, 45, 45]); beep(220, 0.18); }
// Diagnostics stay on the phone (nothing to upload to). Same cap/hook.
const DIAG_KEY = 'slpDiag';
const DIAG_MAX = 50;
function diagPush(kind, message) {
  try {
    const list = JSON.parse(localStorage.getItem(DIAG_KEY) || '[]');
    if (!Array.isArray(list)) return;
    list.push({ at: new Date().toISOString(), kind: String(kind || 'error').slice(0, 20), message: String(message || '').slice(0, 500) });
    while (list.length > DIAG_MAX) list.shift();
    localStorage.setItem(DIAG_KEY, JSON.stringify(list));
  } catch (e) {}
}
function diagTake() {
  try {
    const list = JSON.parse(localStorage.getItem(DIAG_KEY) || '[]');
    localStorage.setItem(DIAG_KEY, '[]');
    return Array.isArray(list) ? list : [];
  } catch (e) { return []; }
}
function setupDiagHook() {
  try {
    window.addEventListener('error', (e) => {
      diagPush('js-error', ((e && e.message) || 'error') + ' @ ' + ((e && e.filename) || '') + ':' + ((e && e.lineno) || ''));
    });
    window.addEventListener('unhandledrejection', (e) => {
      const r = e && e.reason;
      diagPush('unhandled-rejection', (r && (r.stack || r.message)) || String(r));
    });
  } catch (e) {}
}
async function uploadDiagnostics(manual) {
  const entries = diagTake();
  if (!entries.length) { if (manual) toast(T('diag.empty'), 'info'); return 0; }
  // Standalone keeps the log on-device: mark reviewed, report the count.
  try { localStorage.setItem('slpDiagSent', new Date().toISOString()); } catch (e) {}
  if (manual) toast(T('diag.sent', { n: entries.length }), 'ok');
  updateDiagRow();
  return entries.length;
}
async function updateDiagRow() {
  const box = document.getElementById('diag-row');
  if (!box) return;
  let pending = 0, sent = '';
  try {
    const list = JSON.parse(localStorage.getItem(DIAG_KEY) || '[]');
    if (Array.isArray(list)) pending = list.length;
    sent = localStorage.getItem('slpDiagSent') || '';
  } catch (e) {}
  box.innerHTML = `
    <p class="text-[11px] text-gray-500 mb-2">${T('diag.desc')}</p>
    <p class="text-[11px] text-gray-500 mb-2">${pending ? T('diag.pending', { n: pending }) : T('diag.empty_short')}${sent ? ' · ' + T('diag.last', { at: String(sent).slice(0, 10) }) : ''}</p>
    <button onclick="uploadDiagnostics(true)" class="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-500">${T('diag.send')}</button>`;
}
function buildStatementText(client, sales, payments) {
  client = client || {};
  const L = [];
  L.push(T('cli.stmt_title'));
  L.push(client.name || '');
  if (client.phone) L.push(client.phone);
  if (client.address) L.push(client.address);
  const status = (typeof clientStatusInfo === 'function') ? clientStatusInfo(client).label : '';
  if (status) L.push(T('cli.status_line', { status }));
  L.push('--------------------------------');
  (sales || []).forEach(t => {
    L.push(`${t.date || ''}  ${t.invoiceNo || ''}  ${peso(t.grandTotal)} (${t.status || ''})`);
  });
  (payments || []).forEach(p => {
    L.push(`${p.date || ''}  ${T('cli.stmt_pay')}  -${peso(p.amount)}${p.type ? ' (' + p.type + ')' : ''}`);
  });
  const saleTotal = (sales || []).reduce((sum, t) => sum + (Number(t.grandTotal) || 0), 0);
  const payTotal = (payments || []).reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
  L.push('--------------------------------');
  const payStatus = (typeof statementPaymentStatus === 'function') ? statementPaymentStatus(client, saleTotal, payTotal) : '';
  if (payStatus) L.push('Payment: ' + payStatus);
  L.push(T('cli.stmt_balance', { amt: pesoBal(client.balance) }));
  return L.join('\n');
}
// buildReceiptText() lives in shared view-transactions.js so LAN and Standalone stay in parity.
const submitLocks = {};
function takeSubmitLock(key) {
  try {
    if (submitLocks[key]) return false;
    submitLocks[key] = true;
    return true;
  } catch (e) { return true; }
}
function releaseSubmitLock(key) {
  try { submitLocks[key] = false; } catch (e) {}
}
// ---------- PRINT PAGE SETUP ----------
// Receipts and statements print on bond paper by default. The page size and
// orientation are remembered on the device so Print / Save PDF uses the same
// setup the cashier last picked. (core.js defines these for the paired app;
// the standalone bundle needs its own copies.)
const PRINT_PAGE_SIZES = ['A4', 'Letter', 'Legal'];
const PRINT_GRID_MODES = ['framed', 'horizontal', 'off'];
function printPrefs() {
  let size = 'A4';
  let orientation = 'portrait';
  let grid = 'framed';
  let zebra = true;
  let inkSaver = true;
  let headerTint = false;
  try {
    const saved = JSON.parse(localStorage.getItem('slpPrintPrefs') || 'null');
    if (saved) {
      if (PRINT_PAGE_SIZES.indexOf(saved.size) >= 0) size = saved.size;
      if (saved.orientation === 'landscape') orientation = 'landscape';
      if (PRINT_GRID_MODES.indexOf(saved.grid) >= 0) grid = saved.grid;
      if (typeof saved.zebra === 'boolean') zebra = saved.zebra;
      if (typeof saved.inkSaver === 'boolean') inkSaver = saved.inkSaver;
      if (typeof saved.headerTint === 'boolean') headerTint = saved.headerTint;
    }
  } catch (e) {}
  return { size, orientation, grid, zebra, inkSaver, headerTint };
}
function savePrintPrefs(size, orientation, extra) {
  const cur = printPrefs();
  const ext = extra || {};
  const next = {
    size: PRINT_PAGE_SIZES.indexOf(size) >= 0 ? size : cur.size,
    orientation: orientation === 'landscape' ? 'landscape' : (orientation === 'portrait' ? 'portrait' : cur.orientation),
    grid: PRINT_GRID_MODES.indexOf(ext.grid) >= 0 ? ext.grid : cur.grid,
    zebra: typeof ext.zebra === 'boolean' ? ext.zebra : cur.zebra,
    inkSaver: typeof ext.inkSaver === 'boolean' ? ext.inkSaver : cur.inkSaver,
    headerTint: typeof ext.headerTint === 'boolean' ? ext.headerTint : cur.headerTint
  };
  try { localStorage.setItem('slpPrintPrefs', JSON.stringify(next)); } catch (e) {}
  return next;
}
function savePrintStylePref(patch) {
  const cur = printPrefs();
  return savePrintPrefs(cur.size, cur.orientation, patch);
}
function preserveModalScroll(renderFn) {
  const getBox = () => (typeof document !== 'undefined' && typeof document.querySelector === 'function' ? document.querySelector('#modal-root .glass-card') : null);
  const box = getBox();
  const top = box ? box.scrollTop : 0;
  const restore = () => {
    const nextBox = getBox();
    if (nextBox && top > 0) nextBox.scrollTop = top;
  };
  const res = renderFn.call(null);
  if (res && typeof res.then === 'function') return res.then(() => { restore(); });
  restore();
  return res;
}
function printPageRule(size, orientation) {
  const sz = PRINT_PAGE_SIZES.indexOf(size) >= 0 ? size : 'A4';
  const or = orientation === 'landscape' ? 'landscape' : 'portrait';
  return `@page{size:${sz} ${or};margin:12mm}`;
}
// Read the page setup back out of a printable document so the Android print
// bridge can open the system dialog with the same paper and orientation.
function printPageFromHtml(html) {
  const m = String(html || '').match(/@page\{size:([A-Za-z0-9]+)(?:\s+(portrait|landscape))?/);
  return { size: m ? m[1] : 'A4', orientation: m && m[2] === 'landscape' ? 'landscape' : 'portrait' };
}
// Shared pill-row used by both previews so paper, size and orientation
// controls look and behave the same everywhere.
function printChoiceRow(label, choices, active, fnName) {
  return `<div class="mb-2"><div class="text-[10px] uppercase tracking-wider text-gray-500 mb-1">${esc(label)}</div><div class="flex gap-1 p-1 rounded-xl bg-white/5">${choices.map(c => `<button onclick="${fnName}('${escAttr(c.value)}')" class="flex-1 py-1.5 rounded-lg text-xs font-semibold ${active === c.value ? 'bg-blue-600 text-white' : 'text-gray-400'}">${esc(c.label)}</button>`).join('')}</div></div>`;
}
function printStyleControlsHtml(rerenderCall) {
  const p = printPrefs();
  const chip = (label, active, gridVal) =>
    `<button onclick="savePrintStylePref({grid:'${gridVal}'});${rerenderCall}" class="flex-1 py-1.5 rounded-lg text-xs font-semibold ${active ? 'bg-blue-600 text-white' : 'text-gray-400'}">${esc(label)}</button>`;
  const tog = (label, active, key) =>
    `<button onclick="savePrintStylePref({${key}:${!active}});${rerenderCall}" class="py-1.5 px-2 rounded-lg text-xs font-semibold border flex items-center justify-between gap-1 ${active ? 'bg-blue-500/15 border-blue-500/50 text-blue-400' : 'bg-white/5 border-white/10 text-gray-400'}"><span>${esc(label)}</span><span>${active ? 'ON' : 'OFF'}</span></button>`;
  return `<div class="mb-2">
    <div class="text-[10px] uppercase tracking-wider text-gray-500 mb-1">Gridlines &amp; Style</div>
    <div class="flex gap-1 p-1 rounded-xl bg-white/5 mb-1.5">
      ${chip('Framed', p.grid === 'framed', 'framed')}
      ${chip('Horizontal', p.grid === 'horizontal', 'horizontal')}
      ${chip('Off', p.grid === 'off', 'off')}
    </div>
    <div class="grid grid-cols-3 gap-1.5">
      ${tog('Zebra', p.zebra, 'zebra')}
      ${tog('Ink-saver', p.inkSaver, 'inkSaver')}
      ${tog('Shaded hdr', p.headerTint, 'headerTint')}
    </div>
  </div>`;
}
// MM/DD/YY for narrow bond-paper columns; calculations keep the raw ISO date.
function bondShortDate(v) {
  const raw = String(v || '').slice(0, 10);
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? m[2] + '/' + m[3] + '/' + m[1].slice(2) : raw;
}
/** Parses desktop-style Qty/Name text (e.g. "2 sacks", "sack", "1.5 kg") into numeric qty + preserved label. */
function parseQtyNameInput(raw) {
  const txt = String(raw == null ? '' : raw).trim().slice(0, 40);
  const m = txt.match(/^(\d+(?:\.\d+)?|\.\d+)/);
  const n = m ? parseFloat(m[1]) : NaN;
  const qty = (Number.isFinite(n) && n > 0) ? Math.round(n * 1000) / 1000 : 1;
  return { qty, qtyName: txt || '1' };
}
/** Updates the leading number in a descriptive Qty/Name string when stepping +/- while keeping any unit suffix. */
function stepQtyNameText(rawName, nextNum) {
  const q = Math.max(0.001, Math.round((Number(nextNum) || 1) * 1000) / 1000);
  const txt = String(rawName == null ? '' : rawName).trim();
  if (!txt || /^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(txt)) return String(q);
  if (/^(?:\d+(?:\.\d+)?|\.\d+)/.test(txt)) return txt.replace(/^(?:\d+(?:\.\d+)?|\.\d+)/, String(q));
  return q + ' ' + txt;
}
/** Resolves the display label for a sale line's Qty/Name column (prefers descriptive name/qtyName when distinct from description). */
function itemQtyDisplay(it) {
  if (!it) return '1';
  const qn = (it.qtyName != null && String(it.qtyName).trim() !== '') ? String(it.qtyName).trim() : '';
  if (qn) return qn;
  const desc = String(it.description || '').trim();
  const nm = String(it.name || '').trim();
  if (desc && nm && nm !== desc) return nm;
  const q = Number(it.qty);
  return String((it.qty != null && it.qty !== '' && Number.isFinite(q)) ? q : 1);
}
/** Resolves the numeric multiplier from a saved sale item line. */
function itemQtyNum(it) {
  if (!it) return 1;
  const q = parseFloat(it.qty);
  if (Number.isFinite(q) && q !== 0) return q;
  const m = String(it.qtyName || it.name || '').trim().match(/^-?(?:\d+(?:\.\d+)?|\.\d+)/);
  if (m) { const k = parseFloat(m[0]); if (Number.isFinite(k) && k !== 0) return k; }
  return 1;
}
/** Default Qty/Name string for an inventory item (includes non-pcs unit, e.g. "1 sack"). */
function defaultQtyNameFor(item) {
  const u = item && item.unit ? String(item.unit).trim() : '';
  return (u && u.toLowerCase() !== 'pcs') ? ('1 ' + u) : '1';
}
// Open the OS print dialog (printer selection / "search for printer", like
// Word) for an HTML document. Uses the native ShopPrinter bridge when present;
// otherwise a hidden iframe + browser print as a fallback.
function systemPrintHtml(html, jobName) {
  try {
    const S = nativePlugin('ShopPrinter');
    if (S && typeof S.printHtml === 'function') {
      toast(T('receipt.search_printers'), 'info');
      const page = printPageFromHtml(html);
      S.printHtml({ html, jobName: jobName || 'Receipt', paperSize: page.size, orientation: page.orientation }).catch(e => toast(T('sale.print_failed', { msg: e.message }), 'err'));
      return true;
    }
  } catch (e) {}
  try {
    const frame = document.createElement('iframe');
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
    frame.onload = () => {
      try { frame.contentWindow.focus(); frame.contentWindow.print(); }
      catch (e) { toast(T('sale.print_failed', { msg: e.message }), 'err'); }
      setTimeout(() => { try { frame.remove(); } catch (e) {} }, 60000);
    };
    frame.srcdoc = html;
    document.body.appendChild(frame);
    return true;
  } catch (e) { toast(T('sale.print_failed', { msg: e.message }), 'err'); return false; }
}
async function shareText(title, text) {
  try {
    const S = nativePlugin('Share');
    if (S && typeof S.share === 'function') {
      await S.share({ title, text, dialogTitle: title });
      return true;
    }
  } catch (e) {
    if (e && (/cancel|abort/i.test(String(e.message || e.name || '')))) return true;
  }
  try {
    if (navigator.share) { await navigator.share({ title, text }); return true; }
  } catch (e) { if (e && e.name === 'AbortError') return true; }
  try {
    await navigator.clipboard.writeText(text);
    toast(T('share.copied'), 'ok');
    return true;
  } catch (e) {}
  toast(T('share.unavailable'), 'err');
  return false;
}
async function shareReceiptTxn(id) {
  let t = null;
  try { t = await apiGet('/api/transactions/' + encodeURIComponent(id)); }
  catch (e) { toast(T('txn.load_fail', { msg: e.message }), 'err'); return; }
  const text = buildReceiptText(t, (data.settings || {}));
  await shareText('Receipt ' + (t.invoiceNo || ''), text);
}
// Pull-to-refresh without the network guards (PIN + modal guards kept).
function setupPullRefresh() {
  let startY = null;
  try {
    window.addEventListener('touchstart', (e) => {
      try {
        if ((e.touches || []).length !== 1) { startY = null; return; }
        startY = e.touches[0].clientY;
      } catch (err) { startY = null; }
    }, { passive: true });
    window.addEventListener('touchmove', (e) => {
      try {
        if (startY === null || (e.touches || []).length !== 1) return;
        const dy = e.touches[0].clientY - startY;
        if (dy < 80) return;
        startY = null;
        if (pinHashGet() && !pinSessionOk()) return;
        if (navModalOpen || document.getElementById('pin-lock')) return;
        try {
          const sc = document.getElementById('scan-overlay');
          if (sc && sc.style.display !== 'none') return;
        } catch (err) {}
        const ae = document.activeElement;
        if (ae && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName || '')) return;
        if ((window.scrollY || 0) > 0) return;
        if (refreshBusy) return;
        const cs = document.getElementById('conn-status');
        if (cs) cs.textContent = T('common.refreshing');
        refreshAll();
      } catch (err) {}
    }, { passive: true });
    window.addEventListener('touchend', () => { startY = null; }, { passive: true });
  } catch (e) {}
}
// ---------- local dataset ----------
function setConn(ok) {
  const el = document.getElementById('conn-status');
  if (el) el.textContent = ok ? T('conn.live') : T('conn.offline');
  const dot = document.getElementById('conn-dot');
  if (dot) { dot.className = 'w-1.5 h-1.5 rounded-full inline-block ' + (ok ? 'bg-green-400' : 'bg-red-500'); }
}
async function loadClients() {
  try { data.clients = await apiGet('/api/clients'); setConn(true); }
  catch (e) { setConn(false); }
}
async function loadAll() {
  try {
    const safeGet = (p, fallback) => apiGet(p).catch(() => fallback);
    const [stats, inventory, transactions, expenses, suppliers, purchaseOrders, reports, settings, alerts] = await Promise.all([
      apiGet('/api/stats'), apiGet('/api/inventory'), apiGet('/api/transactions?limit=100'),
      safeGet('/api/expenses', []), safeGet('/api/suppliers', []), safeGet('/api/purchase-orders', []),
      safeGet('/api/reports', null), safeGet('/api/settings', {}), safeGet('/api/alerts', { out: [], low: [], outCount: 0, lowCount: 0 })
    ]);
    const quickItems = await safeGet('/api/quick-items', []);
    data.stats = stats; data.inventory = inventory; data.transactions = transactions;
    data.expenses = expenses; data.suppliers = suppliers; data.purchaseOrders = purchaseOrders;
    data.reports = reports; data.settings = settings; data.alerts = alerts;
    data.quickItems = Array.isArray(quickItems) ? quickItems : [];
    await loadItemImages();
    await loadClients();
    setConn(true);
    return true;
  } catch (e) { setConn(false); return false; }
}
async function refreshAll() {
  if (refreshBusy) return;
  refreshBusy = true;
  try {
    const ok = await loadAll();
    if (ok && currentView && typeof showView === 'function') showView(currentView);
    applyBrand();
  } finally { refreshBusy = false; }
}
function syncNow() { toast(T('conn.live'), 'ok'); }
function openSyncQueueModal() { toast(T('conn.live'), 'ok'); }
// Dead-path guard: desktop-only flows reference the pair screen, but the
// standalone app is always signed in (getToken() === 'local'), so this is
// unreachable. Defined anyway so nothing can throw a ReferenceError.
function renderPairScreen() { setConn(true); }
function popEl(el) {
  if (!el) return;
  el.classList.remove('badge-pop'); void el.offsetWidth; el.classList.add('badge-pop');
}
function updateCartUI() {
  const c = Math.round(cart.reduce((s, i) => s + i.qty, 0) * 1000) / 1000;
  const btn = document.getElementById('cart-count');
  if (btn) { if (btn.textContent !== String(c)) { btn.textContent = c; popEl(btn); } }
  const badge = document.getElementById('cart-badge');
  if (badge) {
    const was = badge.textContent;
    badge.textContent = c;
    badge.classList.toggle('hidden', c === 0); badge.classList.toggle('flex', c > 0);
    if (c > 0 && was !== String(c)) popEl(badge);
  }
  if (currentView === 'sale' && navModalOpen) updateNavMeta('sale');
}
// Low-stock push: once per day at boot when something needs restocking.
// Silent everywhere the plugin is absent (browser, old builds).
async function checkStockNotify() {
  try {
    const N = nativePlugin('LocalNotifications');
    if (!N || typeof N.schedule !== 'function') return;
    const a = data.alerts || {};
    const out = a.outCount || 0, low = a.lowCount || 0;
    if (!out && !low) return;
    const today = phoneToday();
    let stamped = '';
    try { stamped = localStorage.getItem('slpStockNote') || ''; } catch (e) {}
    if (stamped === today) return;
    try {
      if (typeof N.requestPermissions === 'function') await N.requestPermissions().catch(() => {});
      await N.schedule({ notifications: [{
        id: 7, title: 'Shop Ledger: restock needed',
        body: out ? (out + ' item(s) out of stock' + (low ? ', ' + low + ' running low' : '')) : (low + ' item(s) running low'),
        schedule: { at: new Date(Date.now() + 1000) }, smallIcon: 'ic_launcher'
      }] });
      try { localStorage.setItem('slpStockNote', today); } catch (e) {}
    } catch (e) {}
  } catch (e) {}
}
// Settings substitutes (no desktop to check for updates, no PWA install).
async function bundledAppVersion() { return 'standalone-' + STANDALONE_VERSION; }
function updateInstallRow() {
  try {
    const hint = document.getElementById('install-hint');
    if (hint) hint.textContent = 'Standalone v' + STANDALONE_VERSION + ' — this phone holds its own ledger.';
    const btn = document.getElementById('install-app-btn');
    if (btn) btn.classList.add('hidden');
  } catch (e) {}
}
function installApp() { return false; }
function updateUpdateRow() {
  const box = document.getElementById('update-row');
  if (!box) return;
  box.innerHTML = `<p class="text-[11px] text-gray-500 mb-2">Standalone v${STANDALONE_VERSION} — updates arrive as a new APK.</p>
    <div id="upd-check"></div>
    <button onclick="checkStandaloneUpdate(true)" class="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-500">Check for updates</button>`;
}
function _cmpVersions(a, b) {
  const pa = String(a || '').split('.').map(x => parseInt(x) || 0);
  const pb = String(b || '').split('.').map(x => parseInt(x) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}
let pendingStandaloneUpdate = null;
function standaloneUpdatePromptHTML(best) {
  // Never interpolate the URL into an inline handler: JSON.stringify adds
  // double quotes, which terminate the onclick attribute and make the button
  // dead. Keep the payload in JS and call a no-argument handler instead.
  return `<div class="rounded-xl p-3 mb-2" style="background:rgba(59,130,246,.1);border:1px solid rgba(59,130,246,.35)">
      <p class="text-xs font-bold text-blue-300 mb-2">New version ${esc(best.tag)} available</p>
      <button onclick="openPendingStandaloneUpdate()" class="w-full py-2 rounded-xl bg-blue-600 text-white text-xs font-semibold mb-1.5">Download & install ${esc(best.tag)}</button>
      <button onclick="openPendingStandaloneUpdateFallback()" class="w-full py-2 rounded-xl text-xs font-semibold btn-ghost">Open in browser instead</button>
    </div>`;
}
async function checkStandaloneUpdate(manual) {
  const slot = document.getElementById('upd-check');
  const say = (html) => { if (slot) slot.innerHTML = html; };
  if (manual) say('<p class="text-[11px] text-gray-500 mb-2">Checking…</p>');
  try {
    const res = await fetch('https://api.github.com/repos/stephenruma8-star/shop-ledger-ph/releases?per_page=20', { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' });
    // A 403 (unauthenticated rate limit) or any error returns a JSON object, not
    // an array. Treating that as "no releases" used to make the app claim it was
    // up to date when it had not actually checked.
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const r = await res.json();
    if (!Array.isArray(r)) throw new Error('bad release feed');
    const mobile = r
      .filter(x => x && /^mobile-v\d+\.\d+\.\d+$/.test(x.tag_name || ''))
      .map(x => {
        const apk = (x.assets || []).find(a => /standalone\.apk$/i.test(a.name || a.browser_download_url || ''));
        if (!apk || !apk.browser_download_url) return null;
        return { tag: x.tag_name.slice('mobile-v'.length), url: apk.browser_download_url, file: String(apk.name || 'Shop-Ledger-Mobile-update.apk'), name: x.name || x.tag_name, digest: String(apk.digest || '') };
      })
      .filter(Boolean);
    if (!mobile.length) throw new Error('no mobile release found');
    mobile.sort((x, y) => _cmpVersions(y.tag, x.tag));
    const best = mobile[0];
    try { localStorage.setItem('slpUpdCheck', new Date().toISOString()); } catch (e) {}
    if (_cmpVersions(best.tag, STANDALONE_VERSION) <= 0) {
      if (manual) say('<p class="text-[11px] text-green-400 mb-2">Up to date (v' + STANDALONE_VERSION + ').</p>');
      else if (slot) slot.innerHTML = '';
      return false;
    }
    pendingStandaloneUpdate = best;
    say(standaloneUpdatePromptHTML(best));
    if (!manual) toast('App update available: v' + best.tag, 'info');
    return true;
  } catch (e) {
    if (manual) say('<p class="text-[11px] text-red-400 mb-2">Check failed — needs internet.</p>');
    return false;
  }
}
function openPendingStandaloneUpdate() {
  const u = pendingStandaloneUpdate;
  if (!u) return;
  openStandaloneUpdate(u.url, u.file, u.tag, u.digest);
}
function openPendingStandaloneUpdateFallback() {
  const u = pendingStandaloneUpdate;
  if (!u) return;
  openStandaloneUpdateFallback(u.url);
}
function openStandaloneUpdate(url, fileName, tag, expectedSha256) {
  // Primary path: system downloader + installer prompt, with a live in-app
  // progress bar. Every outcome toasts — nothing in this chain is allowed
  // to fail silently anymore.
  try {
    const U = nativePlugin('ShopUpdater');
    if (U && typeof U.fetchAndInstall === 'function') {
      toast('Saving safety backup…', 'info');
      // A dated auto-backup lands in Documents BEFORE the APK touches the
      // app: even in the worst case the ledger is restorable. Never blocks
      // the download — failures here are silent by design.
      autoPreUpdateBackup().catch(() => {}).then(() => {
        U.fetchAndInstall({ url, fileName: fileName || 'Shop-Ledger-Mobile-update.apk', expectedSha256: expectedSha256 || '' })
          .then((ret) => {
            toast('Downloading update — watch it here', 'ok');
            try { pollStandaloneDownload(U, ret && ret.downloadId, tag); } catch (e) {}
          })
          .catch((e) => {
            const msg = String((e && e.message) || '');
            if (msg.indexOf('ENABLE_INSTALL') === 0) toast('Allow installs for this app in Settings, then tap Download again', 'info');
            else if (msg) { toast('System download failed: ' + msg.slice(0, 90), 'err'); openStandaloneUpdateFallback(url); }
            else openStandaloneUpdateFallback(url);
          });
      });
      return;
    }
    toast('System installer not available — opening browser', 'info');
  } catch (e) {}
  openStandaloneUpdateFallback(url);
}
// Automatic pre-update safety backup in Documents/ShopLedger/backups.
// Encrypted with the saved safety-backup password (stored in Android Keystore)
// whenever configured, falling back to plain JSON only if none is set.
async function autoPreUpdateBackup() {
  const r = await apiGet('/api/backup/export');
  if (!r || !r.backup) throw new Error('empty backup');
  const envelope = typeof buildSafetyBackupEnvelope === 'function'
    ? await buildSafetyBackupEnvelope(r.backup, 'pre-update')
    : { app: 'shop-ledger-standalone-backup', v: 1, enc: 'none', auto: 'pre-update', data: r.backup };
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const name = 'auto-pre-update-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + '.json';
  const F = nativePlugin('Filesystem');
  if (!F || typeof F.writeFile !== 'function') throw new Error('no fs');
  await F.writeFile({ path: 'ShopLedger/backups/' + name, data: JSON.stringify(envelope), directory: 'DOCUMENTS', encoding: 'utf8', recursive: true });
}
let slpUpdTimer = null;
function pollStandaloneDownload(U, downloadId, tag) {
  try { if (slpUpdTimer) { clearInterval(slpUpdTimer); slpUpdTimer = null; } } catch (e) {}
  const slot = document.getElementById('upd-check');
  if (!slot || !U || typeof U.queryProgress !== 'function' || downloadId == null) return;
  const label = 'v' + (tag || 'update');
  const paint = (pct, text) => {
    slot.innerHTML = `<div class="rounded-xl p-3 mb-2" style="background:rgba(59,130,246,.1);border:1px solid rgba(59,130,246,.35)">
      <p class="text-xs font-bold text-blue-300 mb-2">Downloading ${esc(label)}… ${esc(text)}</p>
      <div class="h-2.5 rounded-full" style="background:rgba(148,163,184,.2)"><div class="h-2.5 rounded-full" style="width:${pct}%;background:#3b82f6;transition:width .3s"></div></div>
    </div>`;
  };
  paint(0, 'starting…');
  slpUpdTimer = setInterval(async () => {
    const stop = () => { try { clearInterval(slpUpdTimer); } catch (e) {} slpUpdTimer = null; };
    let st = null;
    try { st = await U.queryProgress({ downloadId }); }
    catch (e) { stop(); return; }
    if (!st) return;
    if (st.status === 'done') { stop(); paint(100, 'finished'); toast('Download finished — opening installer…', 'ok'); return; }
    if (st.status === 'failed') { stop(); toast('Download failed — try the browser option below', 'err'); try { updateUpdateRow(); await checkStandaloneUpdate(true); } catch (e) {} return; }
    const dl = st.downloaded || 0, total = st.total || 0;
    if (total > 0) {
      const p = Math.max(0, Math.min(99, Math.round(dl * 100 / total)));
      paint(p, p + '%');
    } else paint(0, dl > 0 ? (dl / 1048576).toFixed(1) + ' MB' : 'starting…');
  }, 600);
}
function openStandaloneUpdateFallback(url) {
  try {
    const B = nativePlugin('Browser');
    if (B && typeof B.open === 'function') {
      B.open({ url })
        .then(() => toast('Browser opened — finish the download there, then tap the APK', 'info'))
        .catch(() => toast('Browser could not open the download', 'err'));
      return;
    }
    toast('Browser plugin missing — opening download directly', 'info');
  } catch (e) {}
  try { window.open(url, '_blank'); toast('Opening download…', 'info'); }
  catch (e) { toast('Could not open download', 'err'); }
}
async function maybeAutoUpdateCheck() {
  try {
    const last = localStorage.getItem('slpUpdCheck') || '';
    if (last && (Date.now() - new Date(last).getTime()) < 24 * 3600000) return;
    await checkStandaloneUpdate(false);
  } catch (e) {}
}
