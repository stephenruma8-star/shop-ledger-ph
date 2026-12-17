// ---------- offline write queue ----------
const QUEUE_KEY = 'slpOfflineQueue';
let offlineQueue = [];
function loadQueue() {
  try { offlineQueue = JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]'); } catch (e) { offlineQueue = []; }
  if (!Array.isArray(offlineQueue)) offlineQueue = [];
  updateQueueUI();
}
function saveQueue() { try { localStorage.setItem(QUEUE_KEY, JSON.stringify(offlineQueue)); } catch (e) {} }
function updateQueueUI() {
  const b = document.getElementById('offline-banner');
  const c = document.getElementById('pending-count');
  if (!b || !c) return;
  const n = offlineQueue.length;
  const failed = offlineQueue.filter(x => x && x.status === 'failed').length;
  c.textContent = String(n);
  b.classList.toggle('hidden', n === 0);
  b.classList.toggle('flex', n > 0);
  b.classList.toggle('bg-red-600', failed > 0);
  b.classList.toggle('bg-amber-500', failed === 0);
}
function queueOp(path, body, method) {
  offlineQueue.push({ id: Date.now() + '-' + Math.random().toString(36).slice(2, 8), path, body, method: method || 'POST', at: new Date().toISOString(), status: 'pending', error: '' });
  saveQueue(); updateQueueUI();
}
function queueSummaryText(op) {
  const p = String((op && op.path) || '');
  const b = (op && op.body) || {};
  if (p.indexOf('/api/sales/settle-item') === 0) return 'Settle item · ' + (b.invoiceNo || '');
  if (p.indexOf('/api/sales') === 0) {
    const items = Array.isArray(b.items) ? b.items : [];
    const total = items.reduce((s, i) => s + ((Number(i.qty) || 1) * (Number(i.unitCost) || 0)), 0) - (Number(b.discount) || 0);
    return 'Sale (' + items.length + ' items) · ' + peso(Math.max(0, total));
  }
  if (p.indexOf('/api/payments') === 0) return op.method === 'DELETE' ? 'Delete payment' : 'Payment · ' + peso(b.amount || 0);
  if (p.indexOf('/api/inventory/adjust') === 0) return 'Stock adjust · ' + (b.stock != null ? b.stock : '');
  if (p.indexOf('/api/inventory/import') === 0) return 'Inventory import (' + (Array.isArray(b.items) ? b.items.length : 0) + ' items)';
  if (p.indexOf('/api/inventory') === 0) return 'Inventory · ' + (b.name || (op.method === 'DELETE' ? 'Delete item' : 'Update'));
  if (p.indexOf('/api/clients') === 0) return 'Client · ' + (b.name || (op.method === 'DELETE' ? 'Delete' : ''));
  if (p.indexOf('/api/expenses') === 0) return 'Expense · ' + (b.description || b.category || '') + ' ' + peso(b.amount || 0);
  if (p.indexOf('/api/interest/apply') === 0) return 'Apply overdue interest';
  if (p.indexOf('/api/returns') === 0) return 'Return · ' + (b.invoiceNo || '');
  if (p.indexOf('/api/void') === 0) return 'Void · ' + (b.invoiceNo || '');
  return (op.method || 'POST') + ' ' + p;
}
let flushPromise = null;
async function flushQueue() {
  // Single-flight: concurrent triggers (WS + online event + manual sync)
  // share one run instead of interleaving replays.
  if (flushPromise) return flushPromise;
  flushPromise = (async () => {
    let synced = 0, failed = 0;
    const keptFailed = [];
    while (offlineQueue.length) {
      const op = offlineQueue[0];
      try {
        await apiPostRaw(op.path, op.body, op.method);
        offlineQueue.shift();
        synced++;
      } catch (e) {
        if (e && (e.name === 'TypeError' || e.name === 'AbortError')) break;
        op.status = 'failed';
        op.error = String((e && e.message) || 'Rejected by shop');
        diagPush('queue-failed', (op.path || '') + ' ' + op.error);
        keptFailed.push(offlineQueue.shift());
        failed++;
      }
    }
    if (keptFailed.length) offlineQueue = offlineQueue.concat(keptFailed);
    saveQueue(); updateQueueUI();
    if (synced) {
      toast(synced === 1 ? T('sync.synced_one') : T('sync.synced_many', { n: synced }), 'ok');
      refreshAll();
    }
    if (failed) toast(T('sync.failed', { n: failed }), 'err');
    return synced;
  })().finally(() => { flushPromise = null; });
  return flushPromise;
}
async function retryQueueItem(id) {
  const idx = offlineQueue.findIndex(x => x && x.id === id);
  if (idx < 0) return;
  const op = offlineQueue[idx];
  try {
    await apiPostRaw(op.path, op.body, op.method);
    offlineQueue.splice(idx, 1);
    saveQueue(); updateQueueUI();
    toast(T('sync.synced_one'), 'ok');
    refreshAll();
  } catch (e) {
    if (e && (e.name === 'TypeError' || e.name === 'AbortError')) { toast(T('conn.offline'), 'err'); }
    else {
      op.status = 'failed';
      op.error = String((e && e.message) || 'Failed');
      saveQueue(); updateQueueUI();
      toast(op.error, 'err');
    }
  }
  openSyncQueueModal();
}
function discardQueueItem(id) {
  offlineQueue = offlineQueue.filter(x => x && x.id !== id);
  saveQueue(); updateQueueUI();
  if (!offlineQueue.length) { closeQuick(); return; }
  openSyncQueueModal();
}
function openSyncQueueModal() {
  const mr = document.getElementById('modal-root');
  if (!mr) return;
  if (!offlineQueue.length) {
    toast(T('sync.none'), 'info');
    return;
  }
  mr.innerHTML = `
    <div class="fixed inset-0 bg-black/70 z-[45] flex items-end sm:items-center justify-center fade-in" onclick="if(event.target===this)closeQuick()">
      <div class="w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl p-4 pb-6 slide-up glass-card" style="max-height:90vh;max-height:90dvh;overflow-y:auto" onclick="event.stopPropagation()">
        <div class="grabber mb-3" style="margin-bottom:.9rem"></div>
        <div class="flex items-center justify-between gap-2 mb-3">
          <h3 class="font-bold text-gray-100 text-sm">${esc(T('sync.queue_title'))} (${offlineQueue.length})</h3>
          <button onclick="closeQuick()" class="w-8 h-8 rounded-xl btn-ghost flex items-center justify-center text-gray-400">&times;</button>
        </div>
        <div class="space-y-2 mb-3">
          ${offlineQueue.map(op => {
            const isFail = op.status === 'failed';
            return `<div class="rounded-xl p-3" style="background:rgba(255,255,255,.04);border:1px solid ${isFail ? 'rgba(239,68,68,.45)' : 'rgba(255,255,255,.08)'}">
              <div class="flex items-start justify-between gap-2">
                <div class="min-w-0 flex-1">
                  <div class="font-semibold text-xs text-gray-100 truncate">${esc(queueSummaryText(op))}</div>
                  <div class="text-[10px] text-gray-400">${esc(String(op.at || '').slice(0, 19).replace('T', ' '))}</div>
                </div>
                <span class="chip ${isFail ? 'chip-red' : 'chip-amber'}" style="font-size:.62rem">${isFail ? 'Failed' : 'Pending'}</span>
              </div>
              ${isFail && op.error ? `<div class="text-[11px] text-red-300 mt-1.5">${esc(op.error)}</div>` : ''}
              <div class="flex gap-2 mt-2">
                <button onclick="retryQueueItem(${jsArg(op.id)})" class="flex-1 py-1.5 rounded-lg bg-blue-600/80 text-white text-xs font-semibold">Retry</button>
                <button onclick="discardQueueItem(${jsArg(op.id)})" class="px-3 py-1.5 rounded-lg bg-white/5 border border-white/10 text-gray-300 text-xs">Discard</button>
              </div>
            </div>`;
          }).join('')}
        </div>
        <button onclick="flushQueue().then(()=>{if(!offlineQueue.length)closeQuick();else if(document.getElementById('modal-root').innerHTML)openSyncQueueModal();})" class="btn btn-primary btn-lg w-full">${esc(T('ban.syncnow'))}</button>
      </div>
    </div>`;
}
async function syncNow() {
  let n = 0;
  try { n = await flushQueue(); } catch (e) {}
  if (!n) {
    if (offlineQueue.some(x => x && x.status === 'failed')) openSyncQueueModal();
    else toast(T('sync.none'), 'err');
  }
}

// Last dataset revision we hold. Survives reloads so a fresh boot with
// unchanged shop data still skips the heavy endpoints after one probe.
let cachedDataVersion = null;
try {
  const _cv = JSON.parse(localStorage.getItem('slpDataV') ?? 'null');
  if (typeof _cv === 'number') cachedDataVersion = _cv;
} catch (e) {}
const DATA_CACHE_KEY = 'slpDataCache';
function saveDataCache() {
  try {
    const snap = {
      stats: data.stats, inventory: (data.inventory || []).slice(0, 2000),
      clients: (data.clients || []).slice(0, 2000), transactions: (data.transactions || []).slice(0, 200),
      expenses: (data.expenses || []).slice(0, 200), quickItems: data.quickItems || [],
      settings: data.settings || {}, alerts: data.alerts || { out: [], low: [], outCount: 0, lowCount: 0 },
      reports: data.reports || null, savedAt: new Date().toISOString()
    };
    localStorage.setItem(DATA_CACHE_KEY, JSON.stringify(snap));
  } catch (e) {}
}
function loadDataCache() {
  try {
    const raw = JSON.parse(localStorage.getItem(DATA_CACHE_KEY) || 'null');
    if (!raw || typeof raw !== 'object') return false;
    if (Array.isArray(raw.inventory)) data.inventory = raw.inventory;
    if (Array.isArray(raw.clients)) data.clients = raw.clients;
    if (Array.isArray(raw.transactions)) data.transactions = raw.transactions;
    if (Array.isArray(raw.expenses)) data.expenses = raw.expenses;
    if (Array.isArray(raw.quickItems)) data.quickItems = raw.quickItems;
    if (raw.settings) data.settings = raw.settings;
    if (raw.alerts) data.alerts = raw.alerts;
    if (raw.stats !== undefined) data.stats = raw.stats;
    if (raw.reports !== undefined) data.reports = raw.reports;
    return !!((data.inventory && data.inventory.length) || (data.clients && data.clients.length));
  } catch (e) { return false; }
}
async function loadAll() {
  try {
    const safeGet = (p, fallback) => apiGet(p).catch(() => fallback);
    const cashier = phoneRole() === 'cashier';
    // Refresh diet: one tiny version probe first. When the shop data hasn't
    // changed since our cached copy, skip all nine heavy endpoints.
    let serverV = null;
    try {
      const vv = await apiGet('/api/version');
      if (vv && typeof vv.v === 'number') serverV = vv.v;
    } catch (e) {}
    const hasData = !!((data.inventory && data.inventory.length) || (data.clients && data.clients.length));
    if (serverV !== null && hasData && serverV === cachedDataVersion) {
      if (offlineQueue.length) flushQueue();
      return true;
    }
    const [stats, inventory, transactions, expenses, suppliers, purchaseOrders, reports, settings, alerts] = await Promise.all([
      cashier ? null : apiGet('/api/stats'), apiGet('/api/inventory'), apiGet('/api/transactions?limit=100'),
      safeGet('/api/expenses', []), safeGet('/api/suppliers', []), safeGet('/api/purchase-orders', []),
      safeGet('/api/reports', null), safeGet('/api/settings', {}), safeGet('/api/alerts', { out: [], low: [], outCount: 0, lowCount: 0 })
    ]);
    const quickItems = await safeGet('/api/quick-items', []);
    if (stats && typeof stats === 'object' && !Array.isArray(stats)) data.stats = stats;
    if (Array.isArray(inventory)) data.inventory = inventory;
    if (Array.isArray(transactions)) data.transactions = transactions;
    if (Array.isArray(expenses)) data.expenses = expenses;
    if (Array.isArray(suppliers)) data.suppliers = suppliers;
    if (Array.isArray(purchaseOrders)) data.purchaseOrders = purchaseOrders;
    if (reports && typeof reports === 'object') data.reports = reports;
    if (settings && typeof settings === 'object' && !Array.isArray(settings)) data.settings = settings;
    if (alerts && typeof alerts === 'object' && !Array.isArray(alerts)) data.alerts = alerts;
    data.quickItems = Array.isArray(quickItems) ? quickItems : [];
    if (serverV !== null) {
      cachedDataVersion = serverV;
      try { localStorage.setItem('slpDataV', JSON.stringify(serverV)); } catch (e) {}
    }
    await loadItemImages();
    await loadClients();
    saveDataCache();
    if (offlineQueue.length) flushQueue();
    return true;
  } catch (e) {
    if (!(data.inventory && data.inventory.length)) loadDataCache();
    setConn(false);
    return false;
  }
}
let lastClientsLoad = 0;
async function loadClients() {
  try { data.clients = await apiGet('/api/clients'); setConn(true); }
  catch (e) { setConn(false); }
}
function setConn(ok) {
  const el = document.getElementById('conn-status');
  if (el) el.textContent = ok ? T('conn.live') : T('conn.offline');
  const dot = document.getElementById('conn-dot');
  if (dot) { dot.className = 'w-1.5 h-1.5 rounded-full inline-block ' + (ok ? 'bg-green-400' : 'bg-red-500'); }
}

let ws = null; let wsAuthed = false;
let wsBackoffMs = 5000;
// Set when the shop rejects our token: retrying is pointless (and drains the
// battery) until a fresh pairing, which reloads the page and resets this.
let wsTokenDead = false;
// API may point at the shop computer while this page is bundled locally
// (native app) — derive the socket host from it, not from our own URL.
function serverLink() {
  try {
    const u = new URL(API);
    if (u.hostname) return { host: u.hostname, secure: u.protocol === 'https:' };
  } catch (e) {}
  return { host: window.location.hostname, secure: window.location.protocol === 'https:' };
}
function storedWsPort() {
  try { return localStorage.getItem('slpWsPort') || ''; } catch (e) { return ''; }
}
function wsRetryLater() {
  // Exponential backoff with jitter so a dead desktop doesn't keep every
  // phone hammering it: 5s → ~30s max. Reset on successful auth. Never
  // scheduled for a rejected token (fresh pairing reloads the page anyway).
  if (wsTokenDead) return;
  try {
    const jitter = Math.floor(Math.random() * 2000);
    setTimeout(connectWS, Math.min(wsBackoffMs, 30000) + jitter);
    wsBackoffMs = Math.min(Math.floor(wsBackoffMs * 1.5), 30000);
  } catch (e) {}
}
function connectWS() {
  const tok = getToken();
  if (!tok || wsTokenDead) return;
  const params = new URLSearchParams(window.location.search);
  const wsPort = params.get('ws') || storedWsPort() || '3458';
  const link = serverLink();
  const proto = link.secure ? 'wss' : 'ws';
  const url = proto + '://' + link.host + ':' + wsPort;
  try { ws = new WebSocket(url); } catch (e) { wsRetryLater(); return; }
  ws.onopen = () => { try { ws.send(JSON.stringify({ type: 'auth', token: getToken() })); } catch (e) {} };
  ws.onmessage = (ev) => {
    let msg; try { msg = JSON.parse(ev.data); } catch (e) { return; }
    if (msg.type === 'auth-ok') { wsAuthed = true; wsBackoffMs = 5000; setConn(true); if (offlineQueue.length) flushQueue(); }
    else if (msg.type === 'auth-error') { wsTokenDead = true; try { ws.close(); } catch (e) {} }
    else if (msg.type === 'update') refreshAll();
  };
  ws.onclose = () => { wsAuthed = false; wsRetryLater(); };
  ws.onerror = () => { try { ws.close(); } catch (e) {} };
}

let refreshBusy = false;
async function refreshAll() {
  if (refreshBusy) return; refreshBusy = true;
  try {
    await loadAll();
    applyBrand();
    if (currentView === 'home') renderHome();
    else if (currentView === 'clients') renderClients();
    else if (currentView === 'inventory') renderInventory();
    else if (currentView === 'transactions') renderTransactions();
    else if (currentView === 'catalog') renderCatalog(null);
    else if (currentView === 'sale') renderSale();
    else if (currentView === 'pay') renderPay();
    else if (currentView === 'expenses') renderExpenses();
    else if (currentView === 'suppliers') renderSuppliers();
    else if (currentView === 'purchase-orders') renderPOs();
    else if (currentView === 'reports') renderReports();
    else if (currentView === 'settings') renderSettings();
    else if (currentView === 'stocktake') renderStocktake();
    else if (currentView === 'audit') renderAudit();
    else if (currentView === 'help') renderHelp();
    else if (currentView === 'debts') renderDebts();
    toast(T('common.refreshed'), 'ok');
  } catch (e) { /* keep current view */ }
  refreshBusy = false;
}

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

