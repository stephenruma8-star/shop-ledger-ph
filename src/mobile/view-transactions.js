// ---------- TRANSACTIONS ----------
let txnStatusFilter = 'all';
let txnDateFilter = 'all';
let txnLimit = 100;
let txnHasMore = true;
function txnFilteredList(q) {
  const query = (q == null ? ((document.getElementById('txn-search') || {}).value || '') : q).trim().toLowerCase();
  const today = phoneToday();
  const month = today.slice(0, 7);
  return (data.transactions || []).filter(t => {
    const st = t.status || '';
    const isCredit = st === 'pending' && t.paymentMethod && t.paymentMethod !== 'Cash';
    if (txnStatusFilter === 'paid' && (isCredit || st === 'voided' || st === 'return' || st === 'interest')) return false;
    if (txnStatusFilter === 'credit' && !isCredit) return false;
    if (txnStatusFilter === 'voided' && st !== 'voided') return false;
    if (txnStatusFilter === 'return' && st !== 'return') return false;
    const td = String(t.date || t.createdAt || '').slice(0, 10);
    if (txnDateFilter === 'today' && td !== today) return false;
    if (txnDateFilter === 'month' && !td.startsWith(month)) return false;
    if (!query) return true;
    const hay = ((t.invoiceNo || '') + ' ' + (t.clientName || '') + ' ' + (t.itemNames || '') + ' ' + (t.paymentMethod || '') + ' ' + st).toLowerCase();
    return hay.includes(query);
  });
}
function setTxnStatusFilter(f) { txnStatusFilter = f || 'all'; renderTransactions(); }
function setTxnDateFilter(f) { txnDateFilter = f || 'all'; renderTransactions(); }
async function loadMoreTransactions() {
  const nextOff = (data.transactions || []).length;
  try {
    const more = await apiGet('/api/transactions?limit=100&offset=' + nextOff);
    if (!Array.isArray(more) || !more.length) { txnHasMore = false; renderTransactions(); return; }
    const seen = new Set((data.transactions || []).map(x => String(x.id || x.invoiceNo)));
    for (const row of more) {
      const k = String(row.id || row.invoiceNo);
      if (!seen.has(k)) { seen.add(k); data.transactions.push(row); }
    }
    txnHasMore = more.length >= 100;
    txnLimit = data.transactions.length;
    renderTransactions();
  } catch (e) { toast(T('txn.load_fail', { msg: e.message }), 'err'); }
}
async function renderTransactions() {
  const v = document.getElementById('view');
  if (!data.transactions.length) { v.innerHTML = skeleton(T('common.loading')); await loadAll(); }
  txnHasMore = (data.transactions || []).length >= Math.min(100, txnLimit);
  const keepQ = (document.getElementById('txn-search') || {}).value || '';
  const total = data.transactions.reduce((s, t) => (t.status === 'voided' || t.status === 'interest') ? s : s + (t.grandTotal || 0), 0);
  const statusBtns = [
    ['all', 'All'], ['paid', 'Paid'], ['credit', 'Credit'], ['return', 'Returns'], ['voided', 'Voided']
  ].map(([k, lbl]) => `<button onclick="setTxnStatusFilter('${k}')" class="shrink-0 px-2.5 py-1 rounded-full text-[11px] font-semibold ${txnStatusFilter === k ? 'bg-blue-600 text-white' : 'bg-white/5 text-gray-300 border border-white/10'}">${lbl}</button>`).join('');
  const dateBtns = [
    ['all', 'All dates'], ['today', 'Today'], ['month', 'This month']
  ].map(([k, lbl]) => `<button onclick="setTxnDateFilter('${k}')" class="shrink-0 px-2.5 py-1 rounded-full text-[11px] font-semibold ${txnDateFilter === k ? 'bg-indigo-600 text-white' : 'bg-white/5 text-gray-300 border border-white/10'}">${lbl}</button>`).join('');
  const list = txnFilteredList(keepQ);
  v.innerHTML = `
    <div class="flex items-center justify-between gap-2 mb-3 fade-in">
      <h2 class="card-title text-base"><span class="icon-tile bg-blue-500/15 text-blue-400"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg></span>${T('view.transactions.title')}</h2>
      <span class="chip chip-blue">${peso(total)} ${T('txn.total_word')}</span>
    </div>
    <div class="relative mb-2 fade-in">
      <svg class="absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#64748b" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
      <input id="txn-search" type="text" value="${escAttr(keepQ)}" placeholder="Invoice, client, or item…" oninput="filterTransactions(this.value)" autocomplete="off" class="inp pl-10" />
    </div>
    <div class="flex gap-1.5 mb-2 overflow-x-auto fade-in" style="scrollbar-width:none">${statusBtns}</div>
    <div class="flex gap-1.5 mb-3 overflow-x-auto fade-in" style="scrollbar-width:none">${dateBtns}</div>
    <div class="grid gap-2.5 md:grid-cols-2 fade-in" id="txn-grid">${txnListHTML(list)}</div>
    ${txnHasMore && (data.transactions || []).length >= 100 ? `<button onclick="loadMoreTransactions()" class="btn btn-ghost w-full mt-3">Load older transactions</button>` : ''}`;
}
function txnListHTML(items) {
  if (!(items || []).length) return `<div class="text-center text-gray-500 py-10 fade-in md:col-span-2"><svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="#475569" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" class="mx-auto mb-2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg><p class="text-sm">No sales found.</p></div>`;
  return items.map(t => {
    const st = t.status || '';
    const isCredit = st === 'pending' && t.paymentMethod && t.paymentMethod !== 'Cash';
    const chipCls = st === 'return' || st === 'voided' ? 'chip-red'
      : st === 'interest' ? 'chip-blue'
      : isCredit ? 'chip-amber' : 'chip-green';
    const chipTxt = st === 'return' ? T('txn.returned_chip')
      : st === 'voided' ? T('txn.voided_chip')
      : st === 'interest' ? T('txn.interest_chip')
      : isCredit ? T('txn.credit') : T('txn.paid');
    return `
        <div class="glass-card rounded-2xl p-3 row card-hover" onclick='openTxnDetail(${jsArg(t.invoiceNo || t.id)})' style="cursor:pointer">
          <div class="flex-1 min-w-0">
            <div class="font-semibold text-sm text-gray-200 truncate">${esc(t.clientName || 'Walk-in')}</div>
            <div class="text-[11px] text-gray-500 truncate">${esc(t.invoiceNo || '')} · ${fmtDate(t.date)} · ${esc(t.paymentMethod || 'Cash')}${t.items ? ' · ' + t.items + ' ' + (t.items === 1 ? T('cat.item') : T('cat.items')) : ''}</div>
            ${t.itemNames ? `<div class="text-[10.5px] text-gray-500 truncate">${esc(t.itemNames)}</div>` : ''}
          </div>
          <div class="text-right shrink-0">
            <div class="font-bold text-sm ${Number(t.grandTotal) < 0 ? 'text-red-400' : 'text-green-400'} num">${peso(t.grandTotal)}</div>
            <span class="chip ${chipCls}" style="padding:.1rem .5rem;font-size:.68rem">${esc(chipTxt)}</span>
          </div>
        </div>`;
  }).join('');
}
function filterTransactions(q) {
  const g = document.getElementById('txn-grid');
  if (g) g.innerHTML = txnListHTML(txnFilteredList(q));
}
let returnArmedFor = null;
let voidArmedFor = null;
async function voidTxn(id) {
  const btn = document.getElementById('void-btn');
  if (voidArmedFor !== id) {
    voidArmedFor = id;
    if (btn) btn.textContent = T('txn.void_confirm');
    setTimeout(() => {
      if (voidArmedFor === id) {
        voidArmedFor = null;
        const b = document.getElementById('void-btn');
        if (b) b.textContent = T('txn.void');
      }
    }, 5000);
    return;
  }
  voidArmedFor = null;
  if (!takeSubmitLock('void')) return;
  try {
    const reason = ((document.getElementById('txn-reason') || {}).value || '').trim().slice(0, 200);
    await apiPost('/api/void', { invoiceNo: id, reason });
    closeQuick();
    feelSale();
    toast(T('txn.voided'), 'ok');
    await refreshAll();
  } catch (e) { feelErr(); toast(T('txn.void_failed', { msg: e.message }), 'err'); }
  finally { releaseSubmitLock('void'); }
}
let returnArmTimer = null;
let detailTxn = null;
let detailTxnId = null;
let returnSel = new Set();
let settleArmedFor = null;
let settleArmTimer = null;
async function openTxnDetail(id) {
  // A stale arm from another invoice must never confirm a new one.
  returnArmedFor = null;
  settleArmedFor = null;
  returnSel = new Set();
  detailTxn = null;
  detailTxnId = String(id);
  try { if (returnArmTimer) clearTimeout(returnArmTimer); } catch (e) {}
  try { if (settleArmTimer) clearTimeout(settleArmTimer); } catch (e) {}
  document.getElementById('modal-root').innerHTML = `
    <div class="fixed inset-0 bg-black/70 z-[45] flex items-end sm:items-center justify-center fade-in" onclick="if(event.target===this)closeQuick()">
      <div class="w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl p-4 pb-6 slide-up glass-card" style="max-height:94vh;max-height:94dvh;overflow-y:auto" onclick="event.stopPropagation()">
        <div class="grabber mb-3" style="margin-bottom:.9rem"></div>
        <div id="txn-detail-body">${skeleton(T('common.loading'))}</div>
      </div>
    </div>`;
  let t = null;
  try { t = await apiGet('/api/transactions/' + encodeURIComponent(id)); }
  catch (e) { toast(T('txn.load_fail', { msg: e.message }), 'err'); closeQuick(); return; }
  // A slower response for an older invoice must not overwrite a newer detail.
  if (detailTxnId !== String(id)) return;
  const box = document.getElementById('txn-detail-body');
  if (!box) return;
  detailTxn = t;
  const owner = phoneRole() !== 'cashier';
  const canReturn = owner && t.status !== 'return' && t.status !== 'voided';
  box.innerHTML = `
    <div class="flex items-center justify-between gap-2 mb-1"><h3 class="font-bold text-gray-100 text-sm flex items-center gap-2"><span class="icon-tile bg-blue-500/15 text-blue-400"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg></span>${esc(t.invoiceNo || 'Receipt')}</h3><button onclick="closeQuick()" aria-label="Close" class="w-9 h-9 rounded-xl btn-ghost flex items-center justify-center text-gray-400 shrink-0"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button></div>
    <p class="text-[11px] text-gray-500 mb-3">${esc(t.clientName || 'Walk-in')} · ${esc(t.date || '')} · ${esc(t.paymentMethod || 'Cash')}</p>
    ${canReturn && (t.items || []).length ? `<p class="text-[11px] text-gray-500 mb-2">${T('ret.pick_hint')}</p>` : ''}
    <div class="space-y-1.5 mb-3">
      ${(t.items || []).map((it, idx) => {
        const qty = itemQtyNum(it);
        const ql = itemQtyDisplay(it);
        const qShow = /^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(ql) ? ('x' + qty) : ql;
        const payoff = (parseFloat(it.amount) || 0) > 0 ? parseFloat(it.amount) : qty * (it.unitCost || it.price || 0);
        const clientBal = t.clientId ? ((((data.clients || []).find(x => String(x.id) === String(t.clientId))) || {}).balance || 0) : 0;
        const canSettle = t.clientId && (t.status === 'pending') && t.paymentMethod !== 'Cash' && !it.settled && clientBal > 0;
        return `<div class="py-1">
        <div class="flex justify-between text-sm gap-2 ${canReturn ? 'rounded-xl px-2 -mx-2 py-1' : ''}" ${canReturn ? `id="ret-line-${idx}" onclick="toggleReturnLine(${idx})" style="cursor:pointer"` : ''}>
          <span class="text-gray-200 truncate">${esc(it.description || it.name || 'Item')} <span class="text-gray-500">${esc(qShow)}</span></span>
          <span class="num shrink-0">${peso(qty * (it.unitCost || it.price || 0))}</span>
        </div>
        ${it.settled ? `<div class="text-[11px] text-green-400 font-semibold mt-0.5">${esc(T('txn.settled_chip', { amt: peso(it.settled.amount), date: it.settled.date || '' }))}</div>`
          : (canSettle ? `<button id="settle-btn-${idx}" onclick="event.stopPropagation();settleTxnLine(${jsArg(t.invoiceNo || t.id)}, ${idx})" class="btn btn-sm mt-1 w-full" style="background:rgba(59,130,246,.14);border:1px solid rgba(59,130,246,.4);color:#93c5fd">${esc(T('txn.settle_item', { amt: peso(payoff) }))}</button>` : '')}
        </div>`;
      }).join('') || `<p class="text-xs text-gray-500">${T('txn.no_lines')}</p>`}
    </div>
    <div class="flex justify-between items-center border-t border-white/10 pt-2 mb-3">
      <span class="font-bold text-gray-200">${T('txn.total')}</span>
      <span class="font-bold text-green-400 num">${peso(t.grandTotal)}</span>
    </div>
    ${(t.voidReason || t.returnReason) ? `<p class="text-[11px] text-gray-500 mb-3">Reason: ${esc(t.voidReason || t.returnReason)}</p>` : ''}
    ${(() => {
      if (t.status === 'voided' || t.status === 'return' || Number(t.scDiscount) > 0) return '';
      if (t.vatAmount != null) {
        const va = Number(t.vatAmount) || 0;
        const vrPct = ((Number(t.vatRate) || 0) * (Number(t.vatRate) > 1 ? 1 : 100)).toFixed(0);
        return va > 0 ? `<div class="flex justify-between text-[11px] text-gray-500 mb-3"><span>VAT (${vrPct}%) incl.</span><span class="num">${peso(va)}</span></div>` : '';
      }
      const s = data.settings || {};
      const vatOn = (typeof IS_STANDALONE !== 'undefined' && IS_STANDALONE) || s.registeredForVat === 'true';
      const vrRaw = parseFloat(s.vatRate) || 0;
      const vrPct = vrRaw > 1 ? vrRaw : vrRaw * 100;
      return (vatOn && vrPct > 0) ? `<div class="flex justify-between text-[11px] text-gray-500 mb-3"><span>VAT (${vrPct.toFixed(0)}%) incl.</span><span class="num">${peso((t.grandTotal || 0) * vrPct / (100 + vrPct))}</span></div>` : '';
    })()}
    <div class="grid grid-cols-2 gap-2">
      <button onclick="printSaleReceipt(${jsArg(t.invoiceNo || '')})" class="btn btn-ghost btn-sm"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>${T('txn.print')}</button>
      ${(canReturn || (owner && t.status !== 'voided' && t.status !== 'return')) ? `<input id="txn-reason" type="text" maxlength="200" placeholder="Reason (optional)" autocomplete="off" class="inp col-span-2" style="height:2.4rem" />` : ''}
      ${owner && t.status !== 'voided' && t.status !== 'return' ? `<button onclick="closeQuick();editTxnPayment(${jsArg(t.invoiceNo || t.id)})" class="btn btn-ghost btn-sm col-span-2"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><rect x="1" y="4" width="22" height="16" rx="2" ry="2"/><line x1="1" y1="10" x2="23" y2="10"/></svg>${esc(T('txn.change_payment'))}: ${esc(t.paymentMethod || 'Cash')}</button>` : ''}
      ${owner && t.status !== 'voided' && t.status !== 'return' ? `<button onclick="closeQuick();editSaleFromDetail(${jsArg(t.invoiceNo || t.id)})" class="btn btn-ghost btn-sm col-span-2"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><path d="M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z"/></svg>Edit items</button>` : ''}
      <button onclick="previewReceiptTxn(${jsArg(t.invoiceNo || t.id)})" class="btn btn-ghost btn-sm"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>${T('txn.preview')}</button>
      <button onclick="shareReceiptTxn(${jsArg(t.invoiceNo || t.id)})" class="btn btn-ghost btn-sm col-span-2"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.6" y1="13.5" x2="15.4" y2="17.5"/><line x1="15.4" y1="6.5" x2="8.6" y2="10.5"/></svg>${T('txn.share')}</button>
      ${canReturn ? `<button id="return-btn" onclick="returnTxn(${jsArg(t.invoiceNo || t.id)})" class="btn btn-sm col-span-2" style="background:rgba(239,68,68,.12);border:1px solid rgba(239,68,68,.4);color:#f87171"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>${T('txn.return')}</button>` : ''}
      ${owner && t.status !== 'voided' && t.status !== 'return' ? `<button id="void-btn" onclick="voidTxn(${jsArg(t.invoiceNo || t.id)})" class="btn btn-sm col-span-2" style="background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.12);color:#94a3b8"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><circle cx="12" cy="12" r="10"/><line x1="4.9" y1="4.9" x2="19.1" y2="19.1"/></svg>${T('txn.void')}</button>` : ''}
    </div>`;
}
async function editTxnPayment(id) {
  let t = (detailTxn && (String(detailTxn.id) === String(id) || detailTxn.invoiceNo === String(id))) ? detailTxn : null;
  if (!t) {
    try { t = await apiGet('/api/transactions/' + encodeURIComponent(id)); }
    catch (e) { toast(T('txn.load_fail', { msg: e.message }), 'err'); return; }
  }
  const opts = ['Cash', 'GCash', 'Maya', 'Bank Transfer', 'Credit (Utang)']
    .map(m => `<option${t.paymentMethod === m ? ' selected' : ''}>${esc(m)}</option>`).join('');
  document.getElementById('modal-root').innerHTML = `
    <div class="fixed inset-0 bg-black/70 z-[45] flex items-end sm:items-center justify-center fade-in" onclick="if(event.target===this)closeQuick()">
      <div class="w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl p-5 pb-6 slide-up glass-card" onclick="event.stopPropagation()">
        <div class="grabber mb-3" style="margin-bottom:.9rem"></div>
        <h3 class="font-bold text-gray-100 text-sm mb-1">${esc(T('txn.payment_title'))}</h3>
        <p class="text-[11px] text-gray-500 mb-3">${esc(t.invoiceNo || '')} · ${esc(t.clientName || 'Walk-in')}</p>
        <label class="text-[11px] text-gray-500 block mb-1">${esc(T('txn.payment_method'))}</label>
        <select id="tp-payment" class="inp mb-3">${opts}</select>
        <button onclick="submitTxnPayment(${jsArg(t.invoiceNo || t.id)})" class="btn btn-primary btn-lg mb-2">${esc(T('cli.save'))}</button>
        <button onclick="closeQuick()" class="btn btn-ghost btn-lg">Cancel</button>
      </div>
    </div>`;
}
async function submitTxnPayment(id) {
  const pm = (document.getElementById('tp-payment') || {}).value;
  if (!pm) return;
  if (!takeSubmitLock('txnpay')) return;
  try {
    await apiPost('/api/transactions/' + encodeURIComponent(id), { paymentMethod: pm }, 'PUT');
    feelOk();
    toast(T('txn.payment_saved'), 'ok');
    closeQuick();
    await refreshAll();
    openTxnDetail(id);
  } catch (e) { feelErr(); toast(T('txn.save_failed', { msg: e.message }), 'err'); }
  finally { releaseSubmitLock('txnpay'); }
}
async function toggleReturnLine(idx) {
  try {
    if (returnSel.has(idx)) returnSel.delete(idx);
    else returnSel.add(idx);
    const row = document.getElementById('ret-line-' + idx);
    if (row) row.classList.toggle('picked', returnSel.has(idx));
    const btn = document.getElementById('return-btn');
    if (btn) btn.textContent = returnSel.size ? T('ret.selected', { n: returnSel.size }) : T('txn.return');
  } catch (e) {}
}
// Per-item settlement: two-tap confirm (first tap arms, second posts),
// same pattern as return/void. Reopens the detail so settled flags show.
async function settleTxnLine(inv, idx) {
  const key = String(inv) + ':' + idx;
  const btn = document.getElementById('settle-btn-' + idx);
  if (settleArmedFor !== key) {
    settleArmedFor = key;
    if (btn) btn.textContent = T('txn.settle_confirm');
    try { if (settleArmTimer) clearTimeout(settleArmTimer); } catch (e) {}
    settleArmTimer = setTimeout(() => { settleArmedFor = null; }, 5000);
    return;
  }
  settleArmedFor = null;
  try { if (settleArmTimer) clearTimeout(settleArmTimer); } catch (e) {}
  if (!takeSubmitLock('settle')) return;
  try {
    const r = await apiPost('/api/sales/settle-item', { invoiceNo: inv, index: idx });
    closeQuick();
    feelSale();
    toast(T('txn.settled', { amt: peso(r.amount) }), 'ok');
    await refreshAll();
    openTxnDetail(inv);
  } catch (e) { feelErr(); toast(T('txn.settle_failed', { msg: e.message }), 'err'); }
  finally { releaseSubmitLock('settle'); }
}
async function returnTxn(id) {
  const btn = document.getElementById('return-btn');
  // Two-tap confirm: first tap arms, second tap posts (mobile has no modal confirm).
  if (returnArmedFor !== id) {
    returnArmedFor = id;
    if (btn) { btn.textContent = T('txn.return_confirm'); btn.style.background = 'rgba(239,68,68,.3)'; }
    try { if (returnArmTimer) clearTimeout(returnArmTimer); } catch (e) {}
    returnArmTimer = setTimeout(() => {
      returnArmedFor = null;
      const b = document.getElementById('return-btn');
      if (b) { b.textContent = returnSel.size ? T('ret.selected', { n: returnSel.size }) : T('txn.return'); b.style.background = ''; }
    }, 5000);
    return;
  }
  returnArmedFor = null;
  try { if (returnArmTimer) clearTimeout(returnArmTimer); } catch (e) {}
  if (!takeSubmitLock('return')) return;
  const reason = ((document.getElementById('txn-reason') || {}).value || '').trim().slice(0, 200);
  const body = { invoiceNo: id, reason };
  if (returnSel.size && detailTxn && Array.isArray(detailTxn.items)) {
    body.items = [...returnSel]
      .map(i => detailTxn.items[i])
      .filter(Boolean)
      .map(it => ({ invId: it.invId ?? null, description: it.description || it.name || '', variantName: it.variantName || null, qty: 1 }));
  }
  try {
    const r = await apiPost('/api/returns', body);
    closeQuick();
    feelSale();
    toast(r && r.invoiceNo ? T('txn.returned_as', { inv: r.invoiceNo }) : T('txn.returned'), 'ok');
    await refreshAll();
  } catch (e) { feelErr(); toast(T('txn.failed', { msg: e.message }), 'err'); }
  finally { releaseSubmitLock('return'); }
}
// ---------- receipt preview ----------
// 32-column thermal layout in monospace — what the printer gets, before it
// gets it. Print + Share act on the same sale from here.
// Pure line builder shared by the saved-sale preview and the pre-save draft.
function receiptLines(t) {
  const s = (typeof data !== 'undefined' && data.settings) || {};
  const W = 32;
  const clip = (x) => String(x == null ? '' : x).slice(0, W);
  const center = (x) => { x = clip(x); const p = Math.max(0, Math.floor((W - x.length) / 2)); return ' '.repeat(p) + x; };
  const row2 = (l, r) => { l = String(l); r = String(r); return (l + ' '.repeat(Math.max(1, W - l.length - r.length)) + r); };
  const pesoPlain = (n) => 'P' + (Number(n) || 0).toFixed(2);
  const L = [];
  if (s.receiptHeaderText) L.push(s.receiptHeaderText);
  L.push(center(s.shopName || 'Shop Ledger PH'));
  if (s.shopAddress) L.push(center(s.shopAddress));
  if (s.shopContact) L.push(center('Contact: ' + s.shopContact));
  L.push('-'.repeat(W));
  L.push(center('OFFICIAL RECEIPT'));
  if (t.status === 'voided') L.push(center('*** VOIDED ***'));
  if (t.status === 'return') L.push(center('*** RETURN ***'));
  L.push(clip('Invoice: ' + (t.invoiceNo || 'N/A')));
  L.push(clip('Date: ' + (t.createdAt || t.date || '')));
  if (t.clientName && t.clientName !== 'Walk-in') L.push(clip('Client: ' + t.clientName));
  L.push('-'.repeat(W));
  (t.items || []).forEach(it => {
    const q = itemQtyNum(it);
    const ql = itemQtyDisplay(it);
    const qLabel = /^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(ql) ? String(q) : ql;
    const p = it.unitCost || it.price || 0;
    const amt = Number(it.amount) || (q * p);
    const label = String(it.description || it.name || 'Item') + (it.variantName ? ' (' + it.variantName + ')' : '');
    L.push(label.slice(0, W));
    const intTxt = Number(it.intRate) > 0 ? ' +' + it.intRate + '%' : '';
    L.push(row2('  ' + qLabel + ' x ' + pesoPlain(p) + intTxt, pesoPlain(amt)));
  });
  L.push('-'.repeat(W));
  L.push(row2('Subtotal:', pesoPlain(t.subtotal)));
  if (t.totalInterest > 0) L.push(row2('Interest:', pesoPlain(t.totalInterest)));
  const scEx = Number(t.scDiscount) || 0;
  const extraEx = Math.max(0, (Number(t.discount) || 0) - scEx);
  if (scEx > 0) L.push(row2('SC/PWD 20%:', '-' + pesoPlain(scEx)));
  if (extraEx > 0) L.push(row2('Discount:', '-' + pesoPlain(extraEx)));
  if (Number(t.vatExclusive) > 0) {
    L.push(row2('VAT Excl:', pesoPlain(t.vatExclusive)));
    L.push(row2('VAT (' + ((Number(t.vatRate) || 0) * 100).toFixed(0) + '%):', pesoPlain(t.vatAmount)));
  }
  L.push(row2('TOTAL:', pesoPlain(t.grandTotal)));
  if (t.balanceAdded && Number(t.amountPaid) > 0) {
    L.push(row2('Paid now:', pesoPlain(t.amountPaid)));
    L.push(row2('Added to Bal:', pesoPlain(Math.max(0, (t.grandTotal || 0) - (Number(t.amountPaid) || 0)))));
  }
  L.push('-'.repeat(W));
  L.push('Payment: ' + (t.paymentMethod || 'Cash'));
  if (s.cashierName) L.push(clip('Served by: ' + s.cashierName));
  L.push('');
  L.push(center(s.receiptFooter || 'Thank you for your patronage!'));
  return L;
}
/** Builds a readable plain-text receipt (shared across LAN and Standalone Share/Copy). */
function buildReceiptText(t, shop) {
  t = t || {}; shop = shop || {};
  const L = [];
  if (shop.receiptHeaderText) L.push(shop.receiptHeaderText);
  L.push(shop.shopName || 'Shop Ledger PH');
  if (shop.shopAddress) L.push(shop.shopAddress);
  if (shop.shopContact) L.push(shop.shopContact);
  L.push('--------------------------------');
  L.push('OFFICIAL RECEIPT');
  if (t.status === 'voided') L.push('*** VOIDED ***');
  if (t.status === 'return') L.push('*** RETURN ***');
  L.push('Invoice: ' + (t.invoiceNo || 'N/A'));
  L.push('Date: ' + (t.createdAt || t.date || ''));
  if (t.clientName && t.clientName !== 'Walk-in') L.push('Client: ' + t.clientName);
  L.push('--------------------------------');
  (t.items || []).forEach(it => {
    const q = itemQtyNum(it);
    const ql = itemQtyDisplay(it);
    const qLabel = /^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(ql) ? String(q) : ql;
    const p = it.unitCost || it.price || 0;
    const amt = Number(it.amount) || (q * p);
    const label = String(it.description || it.name || 'Item') + (it.variantName ? ' (' + it.variantName + ')' : '');
    const intTxt = Number(it.intRate) > 0 ? ' (+' + it.intRate + '%)' : '';
    L.push(`${label}  ${qLabel} x ${peso(p)}${intTxt} = ${peso(amt)}`);
  });
  L.push('--------------------------------');
  if (t.subtotal != null) L.push('Subtotal: ' + peso(t.subtotal));
  if (Number(t.totalInterest) > 0) L.push('Interest: ' + peso(t.totalInterest));
  const scEx = Number(t.scDiscount) || 0;
  const extraEx = Math.max(0, (Number(t.discount) || 0) - scEx);
  if (scEx > 0) L.push('SC/PWD 20%: -' + peso(scEx));
  if (extraEx > 0) L.push('Discount: -' + peso(extraEx));
  if (Number(t.vatExclusive) > 0) {
    L.push('VAT Excl: ' + peso(t.vatExclusive));
    L.push('VAT (' + ((Number(t.vatRate) || 0) * 100).toFixed(0) + '%): ' + peso(t.vatAmount));
  }
  L.push('TOTAL: ' + peso(t.grandTotal) + ' (' + (t.paymentMethod || 'Cash') + ')');
  if (t.balanceAdded && Number(t.amountPaid) > 0) {
    L.push('Paid now: ' + peso(t.amountPaid));
    L.push('Added to Bal: ' + peso(Math.max(0, (t.grandTotal || 0) - (Number(t.amountPaid) || 0))));
  }
  const cashier = t.cashierName || shop.cashierName;
  if (cashier) L.push('Cashier: ' + cashier);
  L.push(shop.receiptFooter || 'Thank you for your patronage!');
  return L.join('\n');
}
function bondReceiptCss(opts) {
  const p = opts || (typeof printPrefs === 'function' ? printPrefs() : {});
  const grid = p.grid || 'framed';
  const zebra = p.zebra !== false;
  const inkSaver = p.inkSaver !== false;
  const hdrBg = p.headerTint ? '#e2e8f0' : '#fff';
  const evenBg = zebra ? '#f8fafc' : '#ffffff';
  const lblBg = zebra ? '#f8fafc' : '#ffffff';
  const tblOuter = grid === 'framed'
    ? 'border:1.5px solid #000'
    : 'border-top:1.5px solid #000;border-bottom:1.5px solid #000;border-left:none;border-right:none';
  const thBorder = grid === 'framed'
    ? 'border:1px solid #000;border-bottom:1.5px solid #000'
    : 'border:none;border-bottom:1.5px solid #000';
  const tdBorder = grid === 'framed'
    ? 'border:1px solid #000'
    : (grid === 'horizontal' ? 'border:none;border-bottom:1px solid #000' : 'border:none');
  const totOuter = grid === 'framed'
    ? 'border:1.5px solid #000'
    : 'border-top:1.5px solid #000;border-bottom:1.5px solid #000;border-left:none;border-right:none';
  const totTdBorder = grid === 'framed'
    ? 'border:1px solid #000'
    : (grid === 'horizontal' ? 'border:none;border-bottom:1px solid #000' : 'border:none');
  const grandCss = inkSaver
    ? 'background:#f1f5f9;color:#000;font-weight:800;font-size:1rem;border-top:2px solid #000'
    : 'background:#000;color:#fff;font-weight:800;font-size:1rem;border-color:#000';
  const lastRowReset = grid === 'horizontal'
    ? '\n.bond-receipt table.bond-table tbody tr:last-child td,.bond-receipt .bond-totals tr:last-child td{border-bottom:none}'
    : '';
  return `.bond-receipt{background:#fff;color:#000;border:1.5px solid #000;border-radius:.5rem;padding:1rem 1.05rem;font-family:Arial,Helvetica,'Segoe UI',sans-serif;font-size:13px;line-height:1.4;-webkit-font-smoothing:subpixel-antialiased;text-rendering:optimizeLegibility;box-shadow:0 4px 16px rgba(0,0,0,.16);text-align:left;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.bond-receipt *{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.bond-receipt .bond-head{display:flex;justify-content:space-between;align-items:flex-start;gap:.9rem;border-bottom:2px solid #000;padding-bottom:.55rem;margin-bottom:.65rem}
.bond-receipt .bond-shop{font-size:1.2rem;font-weight:800;letter-spacing:.1px;color:#000}
.bond-receipt .bond-muted{color:#000;font-size:.82rem;margin-top:.14rem}
.bond-receipt .bond-badge{align-self:flex-start;border:1.5px solid #000;color:#000;border-radius:.35rem;padding:.28rem .55rem;font-weight:800;font-size:.78rem;letter-spacing:.6px;white-space:nowrap}
.bond-receipt .bond-status{text-align:center;font-weight:800;font-size:.85rem;letter-spacing:1.5px;border:2px solid;border-radius:.4rem;padding:.3rem;margin-bottom:.5rem}
.bond-receipt .bond-meta{display:grid;grid-template-columns:1fr 1fr;gap:.15rem .9rem;font-size:.84rem;margin:.15rem 0 .65rem}
.bond-receipt .bond-meta div{display:flex;justify-content:space-between;gap:.5rem;border-bottom:1px dotted #000;padding:.18rem 0}
.bond-receipt .bond-meta span{color:#111;font-weight:600}
.bond-receipt .bond-meta b{font-weight:700;color:#000}
.bond-receipt table.bond-table{width:100%;border-collapse:collapse;margin:.35rem 0 0;${tblOuter};table-layout:fixed}
.bond-receipt table.bond-table col.c-date{width:16%}
.bond-receipt table.bond-table col.c-desc{width:31%}
.bond-receipt table.bond-table col.c-qty{width:14%}
.bond-receipt table.bond-table col.c-unit{width:14%}
.bond-receipt table.bond-table col.c-int{width:10%}
.bond-receipt table.bond-table col.c-amt{width:15%}
.bond-receipt table.bond-table th{background:${hdrBg};color:#000;${thBorder};padding:.38rem .35rem;font-size:.76rem;font-weight:800;line-height:1.25;text-transform:uppercase;letter-spacing:.2px;text-align:left}
.bond-receipt table.bond-table td{${tdBorder};color:#000;padding:.34rem .35rem;font-size:.88rem;vertical-align:top;word-break:break-word;text-align:left}
.bond-receipt table.bond-table tbody tr:nth-child(odd){background:#ffffff}
.bond-receipt table.bond-table tbody tr:nth-child(even){background:${evenBg}}
.bond-receipt table.bond-table .num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
.bond-receipt table.bond-table .bond-qty{text-align:right;word-break:break-word;font-variant-numeric:tabular-nums}
.bond-receipt table.bond-table .bond-date{white-space:nowrap;font-variant-numeric:tabular-nums;font-size:.84rem}
.bond-receipt .bond-totals{width:100%;border-collapse:collapse;margin-top:.5rem;${totOuter}}
.bond-receipt .bond-totals td{padding:.34rem .48rem;${totTdBorder};color:#000;font-size:.9rem;text-align:left}
.bond-receipt .bond-totals .lbl{background:${lblBg};font-weight:700;color:#000}
.bond-receipt .bond-totals .num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
.bond-receipt .bond-totals tr.grand td{${grandCss}}${lastRowReset}
.bond-receipt .bond-sign{display:flex;gap:1.6rem;margin-top:1.15rem}
.bond-receipt .bond-sign .line{flex:1;text-align:center;border-top:1px solid #000;padding-top:.3rem;font-size:.8rem;color:#000}
.bond-receipt .bond-foot{text-align:center;border-top:1px dashed #000;margin-top:.9rem;padding-top:.5rem;font-size:.82rem;color:#000}
@media print{.bond-receipt{box-shadow:none;border-radius:0;border:none;padding:0}}
@media screen{.bond-receipt.bond-preview{min-width:34rem}.bond-receipt.bond-preview.bond-landscape{min-width:46rem}}`;
}
function bondReceiptHtml(t, opts) {
  const preview = !!(opts && opts.preview);
  const landscape = !!(opts && opts.orientation === 'landscape');
  const s = (typeof data !== 'undefined' && data.settings) || {};
  const money = (n) => peso(n);
  const rows = (t.items || []).map(i => {
    // Desktop sale lines store the quantity/label in `name`; phone lines carry `qty` + `qtyName`.
    const qty = itemQtyNum(i);
    const qtyLabel = itemQtyDisplay(i);
    const unit = Number(i.unitCost ?? i.price) || 0;
    const rate = Number(i.intRate) || 0;
    const rawDate = String(i.date || t.date || t.createdAt || '').slice(0, 10);
    const amt = Number(i.amount) || qty * unit + lineIntCalc(qty * unit, rate, rawDate);
    const desc = i.description || (isNaN(parseFloat(i.name)) ? i.name : '') || 'Item';
    return `<tr><td class="bond-date">${esc(bondShortDate(rawDate))}</td><td>${esc(desc)}${i.variantName ? ' - ' + esc(i.variantName) : ''}</td><td class="bond-qty">${esc(qtyLabel)}</td><td class="num">${money(unit)}</td><td class="num">${rate}%</td><td class="num">${money(amt)}</td></tr>`;
  }).join('');
  const sc = Number(t.scDiscount) || 0;
  const extraDisc = Math.max(0, (Number(t.discount) || 0) - sc);
  const stamped = new Date().toLocaleString('en-PH', { year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const dateOnly = String(t.createdAt || t.date || '').slice(0, 10);
  return `<div class="bond-receipt${preview ? ' bond-preview' : ''}${landscape ? ' bond-landscape' : ''}">
    ${t.status === 'voided' ? '<div class="bond-status" style="border-color:#dc2626;color:#dc2626">VOIDED</div>' : ''}
    ${t.status === 'return' ? '<div class="bond-status" style="border-color:#7c3aed;color:#7c3aed">RETURN / REFUND</div>' : ''}
    <div class="bond-head">
      <div>
        <div class="bond-shop">${esc(s.shopName || 'Shop Ledger PH')}</div>
        ${s.shopAddress ? `<div class="bond-muted">${esc(s.shopAddress)}</div>` : ''}
        ${s.shopContact ? `<div class="bond-muted">${esc(s.shopContact)}</div>` : ''}
        ${s.receiptHeaderText ? `<div class="bond-muted">${esc(s.receiptHeaderText)}</div>` : ''}
      </div>
      <div class="bond-badge">OFFICIAL RECEIPT</div>
    </div>
    <div class="bond-meta">
      <div><span>Invoice</span><b>${esc(t.invoiceNo || 'N/A')}</b></div>
      <div><span>Date</span><b>${esc(dateOnly)}</b></div>
      <div><span>Client</span><b>${esc(t.clientName || 'Walk-in')}</b></div>
      <div><span>Payment</span><b>${esc(t.paymentMethod || 'Cash')}</b></div>
    </div>
    <table class="bond-table">
      <colgroup><col class="c-date"><col class="c-desc"><col class="c-qty"><col class="c-unit"><col class="c-int"><col class="c-amt"></colgroup>
      <thead><tr><th>Date</th><th>Item Description</th><th class="num">Qty/Name</th><th class="num">Unit Price</th><th class="num">Interest</th><th class="num">Amount</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="6" style="text-align:center;color:#000">No items</td></tr>`}</tbody>
    </table>
    <table class="bond-totals">
      <tr><td class="lbl">Subtotal</td><td class="num">${money(t.subtotal)}</td></tr>
      ${Number(t.totalInterest) > 0 ? `<tr><td class="lbl">Interest</td><td class="num">${money(t.totalInterest)}</td></tr>` : ''}
      ${sc > 0 ? `<tr><td class="lbl">SC/PWD 20%</td><td class="num">-${money(sc)}</td></tr>` : ''}
      ${extraDisc > 0 ? `<tr><td class="lbl">Discount</td><td class="num">-${money(extraDisc)}</td></tr>` : ''}
      ${Number(t.vatExclusive) > 0 ? `<tr><td class="lbl">VAT Excl</td><td class="num">${money(t.vatExclusive)}</td></tr><tr><td class="lbl">VAT (${((Number(t.vatRate) || 0) * 100).toFixed(0)}%)</td><td class="num">${money(t.vatAmount)}</td></tr>` : ''}
      <tr class="grand"><td>TOTAL</td><td class="num">${money(t.grandTotal)}</td></tr>
      ${t.balanceAdded && Number(t.amountPaid) > 0 ? `<tr><td class="lbl">Paid now</td><td class="num">${money(t.amountPaid)}</td></tr><tr><td class="lbl">Added to Balance</td><td class="num">${money(Math.max(0, (Number(t.grandTotal) || 0) - (Number(t.amountPaid) || 0)))}</td></tr>` : ''}
    </table>
    <div class="bond-sign">
      <div class="line">Served by${s.cashierName ? ' — ' + esc(s.cashierName) : ''}</div>
      <div class="line">Received by (signature)</div>
    </div>
    <div class="bond-foot">${esc(s.receiptFooter || 'Thank you for your patronage!')}<br>Printed ${esc(stamped)}</div>
  </div>`;
}
function bondPrintDocument(t) {
  const p = printPrefs();
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Receipt ${esc(t.invoiceNo || '')}</title><style>${printPageRule(p.size, p.orientation)}body{margin:0;background:#fff}${bondReceiptCss()}</style></head><body>${bondReceiptHtml(t)}</body></html>`;
}
let receiptPreviewState = { t: null, draft: false, paper: 'bond' };
function setReceiptPaper(paper) {
  if (!receiptPreviewState.t) return;
  showReceiptPreview(receiptPreviewState.t, { draft: receiptPreviewState.draft, paper });
}
function setReceiptBondSize(bondSize) {
  if (!receiptPreviewState.t) return;
  savePrintPrefs(bondSize, printPrefs().orientation);
  preserveModalScroll(() => showReceiptPreview(receiptPreviewState.t, { draft: receiptPreviewState.draft, paper: 'bond' }));
}
function setReceiptOrientation(orientation) {
  if (!receiptPreviewState.t) return;
  savePrintPrefs(printPrefs().size, orientation);
  preserveModalScroll(() => showReceiptPreview(receiptPreviewState.t, { draft: receiptPreviewState.draft, paper: 'bond' }));
}
function setReceiptStyle() {
  if (!receiptPreviewState.t) return;
  preserveModalScroll(() => showReceiptPreview(receiptPreviewState.t, { draft: receiptPreviewState.draft, paper: 'bond' }));
}
function printPreviewReceipt() {
  const st = receiptPreviewState;
  if (!st.t) return;
  if (st.paper === 'bond') printBondReceipt(st.t);
  else printSaleReceipt(st.t.invoiceNo || st.t.id);
}
function printBondReceipt(t) {
  systemPrintHtml(bondPrintDocument(t), 'Receipt ' + (t.invoiceNo || ''));
}
// 32-column receipt rendered as a printable page for the system print dialog.
function thermalPrintDocument(t) {
  const L = receiptLines(t);
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Receipt ${esc(t.invoiceNo || '')}</title><style>@page{size:A4;margin:12mm}body{margin:0;background:#fff;color:#111;font-family:"Courier New",Consolas,monospace;font-size:12px;white-space:pre-wrap}</style></head><body>${esc(L.join('\n'))}</body></html>`;
}
// Renders arbitrary printer lines as a printable page (systemPrintHtml fallback).
function printLinesHtml(lines, title) {
  const W = 32;
  const body = (lines || []).map(l => {
    if (!l) return '';
    if (l.t === 'spacer') return '';
    if (l.t === 'divider') return '-'.repeat(W);
    const text = String(l.text == null ? '' : l.text);
    if (l.t === 'center') { const p = Math.max(0, Math.floor((W - text.length) / 2)); return ' '.repeat(p) + text; }
    return text;
  }).join('\n');
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>${esc(title || 'Receipt')}</title><style>@page{size:A4;margin:12mm}body{margin:0;background:#fff;color:#111;font-family:"Courier New",Consolas,monospace;font-size:12px;white-space:pre-wrap}</style></head><body>${esc(body)}</body></html>`;
}
// Opens the OS printer selection/search for the receipt currently previewed.
function findPrinterForReceipt() {
  const st = receiptPreviewState;
  if (!st || !st.t) return;
  const html = st.paper === 'bond' ? bondPrintDocument(st.t) : thermalPrintDocument(st.t);
  systemPrintHtml(html, 'Receipt ' + (st.t.invoiceNo || ''));
}
// Open the OS printer chooser for a saved sale (used from the success sheet).
async function openSystemPrintForSale(invoiceNo) {
  if (!invoiceNo) return;
  let t = (receiptPreviewState.t && (String(receiptPreviewState.t.invoiceNo) === String(invoiceNo) || String(receiptPreviewState.t.id) === String(invoiceNo))) ? receiptPreviewState.t : null;
  if (!t) {
    try { t = await apiGet('/api/transactions/' + encodeURIComponent(invoiceNo)); }
    catch (e) { toast(T('txn.load_fail', { msg: e.message }), 'err'); return; }
  }
  if (!t) return;
  systemPrintHtml(bondPrintDocument(t), 'Receipt ' + (t.invoiceNo || ''));
}
// Modal shell for a receipt preview. opts.draft = unsaved sale: shows a
// not-saved banner and only a "back to sale" action (no print/share yet —
// there is no invoice to print until the sale is saved).
function showReceiptPreview(t, opts) {
  const o = opts || {};
  const draft = !!o.draft;
  const paper = o.paper || 'bond';
  const setup = printPrefs();
  const wide = paper === 'bond' && setup.orientation === 'landscape';
  receiptPreviewState = { t, draft, paper };
  const L = receiptLines(t);
  document.getElementById('modal-root').innerHTML = `
    <div class="fixed inset-0 bg-black/70 z-[45] flex items-end sm:items-center justify-center fade-in" onclick="if(event.target===this)closeQuick()">
      <div class="w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl p-4 pb-6 slide-up glass-card" style="max-height:94vh;max-height:94dvh;overflow-y:auto${wide ? ';max-width:56rem' : ''}" onclick="event.stopPropagation()">
        <style>${bondReceiptCss()}</style>
        <div class="grabber mb-3" style="margin-bottom:.9rem"></div>
        <h3 class="font-bold text-gray-100 text-sm mb-3 flex items-center gap-2"><span class="icon-tile bg-blue-500/15 text-blue-400"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg></span>${draft ? esc(T('sale.preview_title')) : esc(t.invoiceNo || 'Receipt')}</h3>
        ${draft ? `<p class="text-[11px] font-semibold uppercase tracking-wider text-amber-400 mb-2">${esc(T('sale.preview_note'))}</p>` : ''}
        ${printChoiceRow(T('receipt.paper'), [{ value: 'thermal', label: T('receipt.thermal') }, { value: 'bond', label: T('receipt.bond') }], paper, 'setReceiptPaper')}
        ${paper === 'bond' ? printChoiceRow(T('receipt.bond_size'), PRINT_PAGE_SIZES.map(sz => ({ value: sz, label: sz })), setup.size, 'setReceiptBondSize') : ''}
        ${paper === 'bond' ? printChoiceRow(T('receipt.orientation'), [{ value: 'portrait', label: T('receipt.portrait') }, { value: 'landscape', label: T('receipt.landscape') }], setup.orientation, 'setReceiptOrientation') : ''}
        ${paper === 'bond' ? printStyleControlsHtml('setReceiptStyle()') : ''}
        ${paper === 'bond' ? `<div style="overflow-x:auto;-webkit-overflow-scrolling:touch">${bondReceiptHtml(t, { preview: true, orientation: setup.orientation })}</div>` : `<pre class="receipt-paper">${esc(L.join('\n'))}</pre>`}
        ${draft
          ? `<button onclick="closeQuick()" class="btn btn-primary w-full">${esc(T('sale.preview_ok'))}</button>`
          : `<div class="grid grid-cols-2 gap-2">
          <button onclick="printPreviewReceipt()" class="btn btn-primary btn-sm"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>${T('txn.print')}</button>
          <button onclick="shareReceiptTxn(${jsArg(t.invoiceNo || t.id)})" class="btn btn-ghost btn-sm"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.6" y1="13.5" x2="15.4" y2="17.5"/><line x1="15.4" y1="6.5" x2="8.6" y2="10.5"/></svg>${T('txn.share')}</button>
        </div>
        <button onclick="findPrinterForReceipt()" class="btn btn-ghost w-full mt-2">${T('receipt.find_printer')}</button>
        <button onclick="openTxnDetail(${jsArg(t.invoiceNo || t.id)})" class="btn btn-ghost w-full mt-2"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>${T('txn.back_detail')}</button>`}
      </div>
    </div>`;
}
async function previewReceiptTxn(id) {
  let t = (typeof detailTxn !== 'undefined' && detailTxn && (String(detailTxn.id) === String(id) || detailTxn.invoiceNo === String(id))) ? detailTxn : null;
  if (!t) {
    try { t = await apiGet('/api/transactions/' + encodeURIComponent(id)); }
    catch (e) { toast(T('txn.load_fail', { msg: e.message }), 'err'); return; }
  }
  showReceiptPreview(t);
}
// Open the receipt preview (with the Thermal/Bond chooser) for a saved sale,
// so Print / Find printer are consistent instead of silently picking a paper.
async function previewSaleReceipt(invoiceNo, paper) {
  if (!invoiceNo) return;
  let t = (receiptPreviewState.t && (String(receiptPreviewState.t.invoiceNo) === String(invoiceNo) || String(receiptPreviewState.t.id) === String(invoiceNo))) ? receiptPreviewState.t : null;
  if (!t) {
    try { t = await apiGet('/api/transactions/' + encodeURIComponent(invoiceNo)); }
    catch (e) { toast(T('txn.load_fail', { msg: e.message }), 'err'); return; }
  }
  if (!t) return;
  showReceiptPreview(t, { paper: paper || 'bond' });
}

