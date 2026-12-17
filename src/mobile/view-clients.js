// ---------- CLIENTS ----------
async function renderClients() {
  const v = document.getElementById('view');
  v.innerHTML = skeleton(T('common.loading'));
  if (!data.clients.length) await loadClients();
  const total = data.clients.reduce((s, c) => s + Math.max(0, c.balance || 0), 0);
  v.innerHTML = `
    <div class="mb-3 fade-in">
      <button onclick="renderClientForm(null)" class="btn btn-primary w-full mb-2.5"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>${T('cli.add')}</button>
      <div class="grid grid-cols-2 gap-2.5 mb-2.5">
      <div class="stat-card rounded-2xl p-3 text-center">
        <div class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 mb-1">${T('cli.total_clients')}</div>
        <div class="text-xl font-bold text-blue-400 num">${data.clients.length}</div>
      </div>
      <div class="stat-card rounded-2xl p-3 text-center">
        <div class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 mb-1">${T('cli.total_debts')}</div>
        <div class="text-xl font-bold text-orange-400 num">${peso(total)}</div>
      </div>
      </div>
      <div class="flex gap-1.5 flex-wrap">
      <button onclick="showView('debts')" class="btn btn-ghost btn-sm flex-1"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><rect x="1" y="4" width="22" height="16" rx="2" ry="2"/><line x1="1" y1="10" x2="23" y2="10"/></svg>${T('view.debts.title')}</button>
      ${(typeof IS_STANDALONE !== 'undefined' && IS_STANDALONE) ? `<button onclick="importClientsCsv()" class="btn btn-ghost btn-sm flex-1"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>Import</button>` : ''}
      ${phoneRole() === 'cashier' ? '' : `<button onclick="exportClientsCsv()" class="btn btn-ghost btn-sm flex-1">${icon('download', 14)} CSV</button>`}
      </div>
    </div>
    <div class="relative mb-3 fade-in">
      <svg class="absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#64748b" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
      <input id="search" type="text" placeholder="${esc(T('cli.search_ph'))}" oninput="filterClients(this.value)" class="inp pl-10" />
    </div>
    <div class="grid sm:grid-cols-2 gap-2.5 fade-in" id="client-grid">${clientListHTML(data.clients)}</div>`;
}
function clientListHTML(clients) {
  if (!(clients || []).length) return `<div class="text-center text-gray-500 py-10 fade-in sm:col-span-2"><svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="#475569" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" class="mx-auto mb-2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg><p class="text-sm">No clients found.</p></div>`;
  return clients.map(c => `
    <div class="glass-card rounded-2xl p-3 row card-hover" onclick='openClientDetail(${jsArg(c.id)})' style="cursor:pointer">
      <span class="w-10 h-10 rounded-full bg-blue-600/20 text-blue-300 border border-blue-500/30 font-bold text-sm flex items-center justify-center shrink-0">${esc(((c.name || '?').trim().charAt(0) || '?').toUpperCase())}</span>
      <div class="flex-1 min-w-0">
        <div class="font-semibold text-sm text-gray-200 truncate">${esc(c.name)}</div>
        <div class="text-xs text-gray-500 truncate">${esc(c.phone || '—')}</div>
        <div class="mt-1">${clientStatusChip(c, { compact: true })}</div>
      </div>
      <div class="text-right shrink-0">
        <div class="font-bold text-sm num ${(c.balance || 0) <= 0 ? 'text-green-400' : 'text-orange-400'}">${pesoBal(c.balance)}</div>
      </div>
      <button onclick="event.stopPropagation();showView('pay', ${jsArg(c.id)})" class="btn btn-success btn-sm"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><rect x="1" y="4" width="22" height="16" rx="2" ry="2"/><line x1="1" y1="10" x2="23" y2="10"/></svg>${T('cli.pay')}</button>
    </div>`).join('');
}
function filterClients(q) {
  q = (q || '').toLowerCase();
  const grid = document.getElementById('client-grid');
  if (grid) grid.innerHTML = clientListHTML(data.clients.filter(c => (c.name || '').toLowerCase().includes(q) || (c.phone || '').includes(q) || (c.address || '').toLowerCase().includes(q)));
}
function csvCell(v) {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
async function exportClientsCsv() {
  const rows = [['Name', 'Phone', 'Address', 'Balance', 'Loyalty points']];
  for (const c of (data.clients || [])) {
    rows.push([c.name || '', c.phone || '', c.address || '', c.balance || 0, c.loyaltyPoints || 0]);
  }
  await shareText('Clients export', '﻿' + rows.map(r => r.map(csvCell).join(',')).join('\n'));
  return true;
}
// Standalone-only CSV import (same columns as the export + desktop:
// Name, Phone, Address, Balance). Balances allowed — this is migration.
function parseCsvLine(line) {
  const out = [];
  let cur = '', inQ = false;
  for (let i = 0; i < (line || '').length; i++) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; }
        else inQ = false;
      } else cur += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out.map(s => s.trim());
}
async function importClientsCsv() {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = '.csv,text/csv';
  inp.onchange = async () => {
    const file = inp.files && inp.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const lines = text.split(/\r?\n/).filter(l => l.trim() !== '');
      if (!lines.length) { toast('Empty file', 'err'); return; }
      const hasHeader = /^"?name"?\s*,/i.test(lines[0]);
      if (hasHeader && lines.length < 2) { toast('Empty file', 'err'); return; }
      const rows = (hasHeader ? lines.slice(1) : lines).map(l => {
        const p = parseCsvLine(l);
        return { name: p[0] || '', phone: p[1] || '', address: p[2] || '', balance: parseFloat(p[3]) || 0 };
      });
      const r = await apiPost('/api/clients/import', { clients: rows });
      feelSale();
      toast('Imported ' + (r.added || 0) + ((r.skipped || 0) ? ' (' + r.skipped + ' skipped)' : ''), 'ok');
      await refreshAll();
    } catch (e) { feelErr(); toast('Import failed: ' + e.message, 'err'); }
  };
  inp.click();
}
let detailClientId = null;
let detailClientHistory = null;
async function openClientDetail(id) {
  detailClientId = id;
  detailClientHistory = null;
  document.getElementById('modal-root').innerHTML = `
    <div class="fixed inset-0 bg-black/70 z-[45] flex items-end sm:items-center justify-center fade-in" onclick="if(event.target===this)closeQuick()">
      <div class="w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl p-4 pb-6 slide-up glass-card" style="max-height:94vh;max-height:94dvh;overflow-y:auto" onclick="event.stopPropagation()">
        <div class="grabber mb-3" style="margin-bottom:.9rem"></div>
        <div id="client-detail-body">${skeleton(T('common.loading'))}</div>
      </div>
    </div>`;
  let h = null;
  try { h = await apiGet('/api/clients/' + encodeURIComponent(id) + '/history'); }
  catch (e) { toast(T('cli.load_fail', { msg: e.message }), 'err'); closeQuick(); return; }
  // A slow response for client A must not overwrite client B's modal.
  if (detailClientId !== id) return;
  const box = document.getElementById('client-detail-body');
  if (!box || !h || !h.client) return;
  detailClientHistory = h;
  const c = h.client;
  box.innerHTML = `
    <div class="flex items-center gap-3 mb-3">
      <span class="w-14 h-14 rounded-full bg-blue-600/20 text-blue-300 border border-blue-500/30 font-bold text-xl flex items-center justify-center shrink-0">${esc(((c.name || '?').trim().charAt(0) || '?').toUpperCase())}</span>
      <div class="flex-1 min-w-0">
        <div class="font-bold text-gray-100 truncate">${esc(c.name)}</div>
        <div class="text-[11px] text-gray-500 truncate">${esc(c.phone || '')}${c.address ? ' · ' + esc(c.address) : ''}</div>
        <div class="text-[11px] ${c.isSC || c.isPWD ? 'text-amber-400 font-semibold' : 'text-gray-500'}">${[c.isSC ? 'SC' : '', c.isPWD ? 'PWD' : ''].filter(Boolean).join(' + ') || ''}</div>
        <div class="mt-1">${clientStatusChip(c)}</div>
      </div>
      <div class="text-right shrink-0">
        <div class="font-bold num ${(c.balance || 0) <= 0 ? 'text-green-400' : 'text-orange-400'}">${pesoBal(c.balance)}</div>
        ${Number(c.creditLimit) > 0 ? `<div class="text-[10px] text-gray-400 num">Limit: ${peso(c.creditLimit)}</div>` : ''}
        <div class="text-[11px] text-amber-400">${icon('star', 11)} ${c.loyaltyPoints || 0}${(Number(c.redeemedDiscount) || 0) > 0 ? ' · ' + peso(c.redeemedDiscount) + ' credit' : ''}</div>
      </div>
      <button onclick="closeQuick()" aria-label="Close" class="w-9 h-9 rounded-xl btn-ghost flex items-center justify-center text-gray-400 shrink-0"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
    </div>
    <div class="grid grid-cols-2 gap-2 mb-2">
      <button onclick="renderClientForm(${jsArg(c.id)})" class="btn btn-ghost btn-sm"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><path d="M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z"/></svg>${T('cli.edit')}</button>
      <button onclick="shareClientStatement()" class="btn btn-ghost btn-sm">${icon('upload', 14)} ${T('cli.statement')}</button>
      <button onclick="previewClientStatement()" class="btn btn-ghost btn-sm">${icon('receipt', 14)} Preview</button>
      <button onclick="printClientStatement()" class="btn btn-ghost btn-sm">${icon('printer', 14)} Print</button>
    </div>
    ${(c.loyaltyPoints || 0) >= 100 ? `<button id="redeem-btn" onclick="redeemClientPoints(${jsArg(c.id)})" class="btn btn-sm w-full mb-2" style="background:rgba(245,158,11,.15);border:1px solid rgba(245,158,11,.5);color:#fbbf24"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>${T('cli.redeem')}</button>` : ''}
    <div class="grid grid-cols-2 gap-2 mb-3">
      <button onclick="closeQuick();showView('pay', ${jsArg(c.id)})" class="btn btn-ghost btn-sm"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><rect x="1" y="4" width="22" height="16" rx="2" ry="2"/><line x1="1" y1="10" x2="23" y2="10"/></svg>${T('cli.record_payment')}</button>
      <button onclick="closeQuick();startNewSale(${jsArg(c.id)})" class="btn btn-primary btn-sm"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"/></svg>${T('sale.new')}</button>
    </div>
    ${phoneRole() === 'cashier' ? '' : `<button id="client-del-btn" onclick="deleteClient(${jsArg(c.id)})" class="btn btn-sm w-full mb-3" style="background:rgba(239,68,68,.1);border:1px solid rgba(239,68,68,.35);color:#f87171">${icon('trash', 14)} Delete client</button>`}
    <h4 class="text-xs font-bold text-gray-400 uppercase tracking-wider mb-1.5">${T('cli.history_sales')}</h4>
    <div class="space-y-1.5 mb-3">
      ${(h.sales || []).slice(0, 20).map(t => `
        <div class="rounded-xl px-2 -mx-2 py-1 card-hover" onclick='openTxnDetail(${jsArg(t.invoiceNo || t.id)})' style="cursor:pointer">
          <div class="flex justify-between items-center text-sm gap-2">
            <span class="text-gray-200 truncate">${esc(t.invoiceNo || '')} <span class="text-gray-500">· ${fmtDate(t.date)}</span></span>
            <span class="flex items-center gap-1 shrink-0"><span class="num ${Number(t.grandTotal) < 0 ? 'text-red-400' : ''}">${peso(t.grandTotal)}</span><span class="text-gray-600">›</span></span>
          </div>
          ${(t.items || []).length ? `<div class="mt-1 mb-0.5 pl-2 border-l border-white/10 space-y-0.5">${(t.items || []).map(i => `
            <div class="flex justify-between gap-2 text-[11px] text-gray-500">
              <span class="truncate">${esc(i.description || i.name || '')}${i.variantName ? ` (${esc(i.variantName)})` : ''} <span class="text-gray-600">${(() => { const ql = itemQtyDisplay(i); return esc(/^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(ql) ? ('x' + (i.qty || ql)) : ql); })()}</span>${(i.intRate || 0) > 0 ? ` <span class="text-amber-500">+${i.intRate}%</span>` : ''}</span>
              <span class="num shrink-0">${peso(i.amount || ((i.qty || 1) * (i.unitCost || 0)))}</span>
            </div>`).join('')}</div>` : ''}
        </div>`).join('') || `<p class="text-[11px] text-gray-500">${T('cli.no_history')}</p>`}
    </div>
    <h4 class="text-xs font-bold text-gray-400 uppercase tracking-wider mb-1.5">${T('cli.history_pay')}</h4>
    <div class="space-y-1.5">
      ${(h.payments || []).slice(0, 20).map(p => `
        <div class="flex justify-between items-center text-sm gap-2">
          <span class="text-gray-200">${fmtDate(p.date)} <span class="text-gray-500">· ${esc(p.type || '')}${p.referenceNo ? ' · #' + esc(p.referenceNo) : ''}</span></span>
          <span class="flex items-center gap-1.5">
            <span class="text-green-400 num shrink-0">-${peso(p.amount)}</span>
            ${phoneRole() === 'cashier' ? '' : `<button onclick="renderPaymentEdit(${jsArg(p.id)}, ${jsArg(p.amount || 0)}, ${jsArg(p.referenceNo || '')}, ${jsArg(p.date || '')})" class="text-[11px] text-blue-400 px-1.5" aria-label="Edit payment">${icon('edit', 12)}</button><button onclick="deletePayment(${jsArg(p.id)})" class="text-[11px] text-red-400 px-1.5" aria-label="Delete payment">${icon('x', 12)}</button>`}
          </span>
        </div>`).join('') || `<p class="text-[11px] text-gray-500">${T('cli.no_history')}</p>`}
    </div>`;
}
function renderClientForm(id) {
  const c = id ? (data.clients || []).find(x => String(x.id) === String(id)) : null;
  document.getElementById('modal-root').innerHTML = `
    <div class="fixed inset-0 bg-black/70 z-[45] flex items-end sm:items-center justify-center fade-in" onclick="if(event.target===this)closeQuick()">
      <div class="w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl p-5 pb-6 slide-up glass-card" style="max-height:94vh;max-height:94dvh;overflow-y:auto" onclick="event.stopPropagation()">
        <div class="grabber mb-3" style="margin-bottom:.9rem"></div>
        <div class="flex items-center justify-between gap-2 mb-4"><h3 class="font-bold text-gray-100 text-base flex items-center gap-2"><span class="icon-tile bg-blue-500/15 text-blue-400"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg></span>${id ? T('cli.edit_title') : T('cli.add_title')}</h3><button onclick="closeQuick()" aria-label="Close" class="w-9 h-9 rounded-xl btn-ghost flex items-center justify-center text-gray-400 shrink-0"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button></div>
        <div class="space-y-4">
          <div>
            <label class="text-xs font-semibold uppercase tracking-wider text-gray-400 block mb-1.5">${T('cli.name')}</label>
            <input id="cf-name" type="text" maxlength="80" value="${escAttr(c?.name || '')}" class="inp" style="height:3.1rem;font-size:1rem" />
          </div>
          <div class="grid grid-cols-2 gap-2.5">
            <div>
              <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">${T('cli.phone')}</label>
              <input id="cf-phone" type="tel" maxlength="20" value="${escAttr(c?.phone || '')}" class="inp" />
            </div>
            <div>
              <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">${T('cli.due')}</label>
              <div class="flex gap-1.5"><input id="cf-due" ${dateTypedAttrs()} value="${escAttr(c?.dueDate || '')}" class="inp flex-1" />${datePickBtn('cf-due')}</div>
            </div>
          </div>
          <div class="grid grid-cols-2 gap-2.5">
            <div>
              <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">${id ? T('cli.balance') : T('cli.open_bal')}</label>
              <input id="cf-balance" type="number" step="0.01" inputmode="decimal" value="${escAttr(String(id ? (c?.balance || 0) : 0))}" class="inp" />
            </div>
            <div>
              <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">Credit limit (0 = unlimited)</label>
              <input id="cf-limit" type="number" step="0.01" min="0" value="${escAttr(String(c?.creditLimit || 0))}" ${phoneRole() === 'cashier' ? 'disabled' : ''} class="inp" />
            </div>
          </div>
          <p class="text-[11px] text-gray-600 -mt-2">${id ? T('cli.balance_hint') : T('cli.open_bal_hint')}</p>
          <div>
            <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">${T('cli.address')}</label>
            <input id="cf-address" type="text" maxlength="200" value="${escAttr(c?.address || '')}" class="inp" />
          </div>
          <div class="grid grid-cols-2 gap-2.5">
            <label class="flex items-center gap-2 py-1 cursor-pointer">
              <input type="checkbox" id="cf-sc" ${(c && c.isSC) ? 'checked' : ''} class="switch" />
              <span class="text-sm text-gray-300">SC</span>
            </label>
            <label class="flex items-center gap-2 py-1 cursor-pointer">
              <input type="checkbox" id="cf-pwd" ${(c && c.isPWD) ? 'checked' : ''} class="switch" />
              <span class="text-sm text-gray-300">PWD</span>
            </label>
          </div>
          <button onclick="submitClientForm(${id ? jsArg(id) : 'null'})" class="btn ${id ? 'btn-primary btn-lg' : 'btn-primary'}"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><polyline points="20 6 9 17 4 12"/></svg>${T('cli.save')}</button>
          ${id ? '' : `<button onclick="submitClientForm(null, true)" class="btn btn-lg" style="background:rgba(34,197,94,.15);border:1px solid rgba(34,197,94,.5);color:#4ade80"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"/></svg>${T('cli.save_new_sale')}</button>`}
        </div>
      </div>
    </div>`;
}
async function submitClientForm(id, andSale) {
  const name = ((document.getElementById('cf-name') || {}).value || '').trim();
  if (!name) { toast(T('cli.need_name'), 'err'); return; }
  if (!takeSubmitLock('client')) return;
  const body = {
    name,
    phone: ((document.getElementById('cf-phone') || {}).value || '').trim(),
    address: ((document.getElementById('cf-address') || {}).value || '').trim(),
    dueDate: validDateStr((document.getElementById('cf-due') || {}).value)
  };
  // Opening balance on create, or a manual correction on edit. Normal sales
  // and payments still update the balance automatically.
  const balEl = document.getElementById('cf-balance');
  const balance = parseFloat(balEl && balEl.value);
  // Negative balances are valid credits; never clamp them to zero on edit.
  body.balance = isFinite(balance) ? balance : 0;
  const limEl = document.getElementById('cf-limit');
  const limit = parseFloat(limEl && limEl.value);
  if (phoneRole() !== 'cashier') body.creditLimit = isFinite(limit) && limit > 0 ? limit : 0;
  const scEl = document.getElementById('cf-sc');
  const pwdEl = document.getElementById('cf-pwd');
  body.isSC = !!(scEl && scEl.checked);
  body.isPWD = !!(pwdEl && pwdEl.checked);
  let newId = null;
  try {
    const r = id
      ? await apiPost('/api/clients/' + encodeURIComponent(id), body, 'PUT')
      : await apiPost('/api/clients', body);
    if (r && r.queued) {
      closeQuick();
      toast(T('cli.queued'), 'ok');
      if (currentView === 'clients') renderClients();
      return;
    }
    if (!id) newId = r && r.id;
    closeQuick();
    toast(id ? T('cli.updated') : T('cli.added'), 'ok');
    await refreshAll();
    if (id) openClientDetail(id);
    else if (andSale && newId != null) { startNewSale(newId); return; }
  } catch (e) { toast(T('cli.failed', { msg: e.message }), 'err'); }
  finally { releaseSubmitLock('client'); }
}
let redeemArmedFor = null;
async function redeemClientPoints(id) {
  const btn = document.getElementById('redeem-btn');
  if (redeemArmedFor !== id) {
    redeemArmedFor = id;
    if (btn) { btn.textContent = T('cli.redeem_confirm'); }
    setTimeout(() => {
      if (redeemArmedFor === id) {
        redeemArmedFor = null;
        const b = document.getElementById('redeem-btn');
        if (b) b.textContent = T('cli.redeem');
      }
    }, 5000);
    return;
  }
  redeemArmedFor = null;
  if (!takeSubmitLock('redeem')) return;
  try {
    const r = await apiPost('/api/clients/' + encodeURIComponent(id) + '/redeem', {});
    closeQuick();
    feelSale();
    toast(T('cli.redeemed', { pts: r.points, amt: peso(r.discount) }), 'ok');
    await refreshAll();
  } catch (e) { feelErr(); toast(T('cli.failed', { msg: e.message }), 'err'); }
  finally { releaseSubmitLock('redeem'); }
}
// Delete a client. Empty clients delete outright; clients with history ask again
// (two taps) and then remove their sales and payments too, like the desktop.
let clientDeleteArmed = null;
function clientHasHistory() {
  return !!(detailClientHistory && ((detailClientHistory.sales || []).length || (detailClientHistory.payments || []).length));
}
async function deleteClient(id) {
  const withHistory = clientHasHistory();
  if (clientDeleteArmed !== id) {
    clientDeleteArmed = id;
    const btn = document.getElementById('client-del-btn');
    if (btn) btn.textContent = withHistory ? 'Tap again to delete client + all history' : 'Tap again to delete this client';
    setTimeout(() => { if (clientDeleteArmed === id) { clientDeleteArmed = null; const b = document.getElementById('client-del-btn'); if (b) b.innerHTML = icon('trash', 14) + ' Delete client'; } }, 5000);
    return;
  }
  clientDeleteArmed = null;
  if (!takeSubmitLock('clientdel')) return;
    try {
      await apiPost('/api/clients/' + encodeURIComponent(id), { force: withHistory }, 'DELETE');
      // Drop any unsaved sale cart/draft for this client so its items can't
      // leak into a later "New Sale" (ids can be reused after a delete).
      try { clearSaleDraft(id); } catch (e2) {}
      try {
        if (String(saleCartClient) === String(id)) {
          cart = []; saleCartClient = ''; saleClientPreset = null; cartInsertAfter = null;
          if (typeof updateCartUI === 'function') updateCartUI();
        }
      } catch (e2) {}
      closeQuick();
    feelOk();
    toast('Client deleted', 'ok');
    await refreshAll();
  } catch (e) { feelErr(); toast(e.message, 'err'); }
  finally { releaseSubmitLock('clientdel'); }
}
async function shareClientStatement() {
  if (!detailClientId) return;
  let h = detailClientHistory || null;
  if (!h) { try { h = await apiGet('/api/clients/' + encodeURIComponent(detailClientId) + '/history'); } catch (e) { toast(T('cli.load_fail', { msg: e.message }), 'err'); return; } }
  await shareText((h.client.name || '') + ' — statement', buildStatementText(h.client, statementSales(h), h.payments || []));
}
// Voided sales and interest ledger rows never moved the client's balance, so
// they must not appear on a statement of account.
function statementSales(h) {
  return ((h && h.sales) || []).filter(t => t.status !== 'voided' && t.status !== 'interest');
}
// Client statement as printer lines (shared by preview and print).
function clientStatementParts(h) {
  const s = data.settings || {};
  const c = (h && h.client) || {};
  const L = [];
  if (s.receiptHeaderText) L.push({ t: 'center', text: s.receiptHeaderText });
  L.push({ t: 'center', bold: true, size: 'double', text: s.shopName || 'Shop Ledger PH' });
  if (s.shopAddress) L.push({ t: 'center', text: s.shopAddress });
  if (s.shopContact) L.push({ t: 'center', text: 'Contact: ' + s.shopContact });
  L.push({ t: 'divider' });
  L.push({ t: 'center', bold: true, text: 'STATEMENT OF ACCOUNT' });
  L.push({ text: 'Client: ' + (c.name || '') });
  if (c.phone) L.push({ text: 'Phone: ' + c.phone });
  L.push({ text: 'Date: ' + phoneToday() });
  L.push({ text: T('cli.status_line', { status: clientStatusInfo(c).label }) });
  L.push({ t: 'divider' });
  const sales = statementSales(h);
  if (sales.length) {
    L.push({ bold: true, text: 'Sales' });
    sales.slice(0, 30).forEach((t) => L.push({ text: (t.invoiceNo || '') + '  ' + (t.date || '') + '  ' + peso(t.grandTotal) }));
  }
  const pays = (h && h.payments) || [];
  if (pays.length) {
    L.push({ t: 'divider' });
    L.push({ bold: true, text: 'Payments' });
    pays.slice(0, 30).forEach((p) => L.push({ text: (p.date || '') + '  ' + (p.type || '') + '  -' + peso(p.amount) }));
  }
  const saleTotal = sales.reduce((sum, t) => sum + (Number(t.grandTotal) || 0), 0);
  const payTotal = pays.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
  L.push({ t: 'divider' });
  L.push({ text: 'Payment: ' + statementPaymentStatus(c, saleTotal, payTotal) });
  L.push({ bold: true, size: 'double', text: 'BALANCE: ' + pesoBal(c.balance) });
  L.push({ t: 'spacer' });
  L.push({ t: 'center', text: 'Please settle your balance. Thank you!' });
  L.push({ t: 'spacer' });
  return L;
}
function statementLinesToText(L, W) {
  W = W || 32;
  const center = (x) => { x = String(x).slice(0, W); return ' '.repeat(Math.max(0, Math.floor((W - x.length) / 2))) + x; };
  return L.map((l) => {
    const text = l.text || '';
    if (l.t === 'divider') return '-'.repeat(W);
    if (l.t === 'spacer') return '';
    if (l.t === 'center') return center(text);
    return text.slice(0, W);
  }).join('\n');
}
async function loadDetailHistory() {
  if (!detailClientId) return null;
  if (detailClientHistory) return detailClientHistory;
  try { detailClientHistory = await apiGet('/api/clients/' + encodeURIComponent(detailClientId) + '/history'); }
  catch (e) { toast(T('cli.load_fail', { msg: e.message }), 'err'); return null; }
  return detailClientHistory;
}
let statementPaper = 'bond';
function setStatementPaper(p) { previewClientStatement(p); }
function setStatementBondSize(size) { savePrintPrefs(size, printPrefs().orientation); return preserveModalScroll(() => previewClientStatement(statementPaper)); }
function setStatementOrientation(orientation) { savePrintPrefs(printPrefs().size, orientation); return preserveModalScroll(() => previewClientStatement(statementPaper)); }
function setStatementStyle() { return preserveModalScroll(() => previewClientStatement(statementPaper)); }
function clientStatementBondCss(opts) {
  // Reuse the receipt bond-paper base so every printed document matches.
  return bondReceiptCss(opts) + `
.bond-receipt.st .st-line{font-size:.78rem;color:#111;margin-top:.12rem}
.bond-receipt.st .st-sec-title{margin:.55rem 0 .2rem;font-size:.78rem;font-weight:800;letter-spacing:.4px;text-transform:uppercase;color:#000}
.bond-receipt.st table.st-pay-table{margin-top:0}
.bond-receipt.st table.st-pay-table tr.st-pay td{background:#f0fdf4;color:#000}
.bond-receipt.st table.st-pay-table tr.st-pay td:first-child{border-left:3px solid #16a34a}
.bond-receipt.st table.st-pay-table tr.st-pay td.num{color:#15803d;font-weight:700}
@media screen{.bond-receipt.st.bond-preview{min-width:34rem}.bond-receipt.st.bond-preview.bond-landscape{min-width:46rem}}`;
}
// Whole days past the due date; 0 means not overdue (also used by Debts and
// Reports so every screen ages a debt the same way).
function clientOverdueDays(c) {
  const due = String((c && c.dueDate) || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) return 0;
  const today = phoneToday();
  if (due >= today) return 0;
  const days = Math.floor((new Date(today + 'T00:00:00') - new Date(due + 'T00:00:00')) / 86400000);
  return Math.max(1, isFinite(days) ? days : 1);
}
// Client account status for the detail sheet, compact list chips, and the
// printed statement. Labels are localized; colors stay stable across languages.
function clientStatusInfo(c) {
  const bal = Number(c && c.balance) || 0;
  if (bal < 0) return { key: 'credit', label: T('status.credit'), color: '#15803d' };
  if (bal === 0) return { key: 'paid', label: T('status.paid'), color: '#15803d' };
  const days = clientOverdueDays(c);
  if (days > 0) return { key: 'overdue', days, label: T(days === 1 ? 'status.overdue_one' : 'status.overdue', { n: days }), color: '#dc2626' };
  if (c && c.dueDate) return { key: 'due', label: T('status.due', { d: bondShortDate(c.dueDate) }), color: '#d97706' };
  return { key: 'balance', label: T('status.balance'), color: '#d97706' };
}
// Small inline badge shared by the client list/detail, Pay, New Sale, and Debts.
function clientStatusChip(c, opts) {
  const st = clientStatusInfo(c);
  const compact = !!(opts && opts.compact);
  return `<span class="inline-flex items-center rounded-full font-bold uppercase tracking-wider align-middle ${compact ? 'text-[9px] px-1.5 py-0' : 'text-[10px] px-2 py-0.5'}" style="background:${st.color}1f;color:${st.color};border:1px solid ${st.color}55">${esc(st.label)}</span>`;
}
function clientStatusBadge(c) {
  return clientStatusChip(c, { compact: true });
}
// Payment coverage summary shown at the bottom of statements and exports.
function statementPaymentInfo(client, saleTotal, payTotal) {
  const bal = Number(client && client.balance) || 0;
  const sales = Number(saleTotal) || 0;
  const paid = Number(payTotal) || 0;
  if (bal < 0) return { label: 'Full Payment (Credit)', color: '#15803d' };
  if (bal === 0) return { label: (paid > 0 || sales > 0) ? 'Full Payment' : 'Paid (No Balance)', color: '#15803d' };
  if (paid > 0) return { label: 'Partial Payment', color: '#d97706' };
  return { label: 'Unpaid', color: '#dc2626' };
}
function statementPaymentStatus(client, saleTotal, payTotal) {
  return statementPaymentInfo(client, saleTotal, payTotal).label;
}
// Itemised statement rows in the same six columns as the sale receipt.
function clientStatementRows(h) {
  const rows = [];
  statementSales(h).forEach(t => {
    const items = Array.isArray(t.items) ? t.items : [];
    const ref = t.invoiceNo || '';
    const status = t.status ? String(t.status) : '';
    if (items.length) {
      items.forEach(i => {
        const qty = itemQtyNum(i);
        const qtyName = itemQtyDisplay(i);
        const unit = Number(i.unitCost ?? i.price) || 0;
        const rate = Number(i.intRate) || 0;
        const rawDate = String(i.date || t.date || t.createdAt || '').slice(0, 10);
        const amt = Number(i.amount) || qty * unit + lineIntCalc(qty * unit, rate, rawDate);
        const desc = i.description || (isNaN(parseFloat(i.name)) ? i.name : '') || 'Item';
        rows.push({
          kind: 'sale', date: rawDate, at: String(t.createdAt || ''),
          desc, variant: i.variantName || '', qty, qtyName, unit, rate, amt, ref, status
        });
      });
    } else {
      rows.push({
        kind: 'sale', date: String(t.date || t.createdAt || '').slice(0, 10), at: String(t.createdAt || ''),
        desc: 'Sale', variant: '', qty: '', unit: '', rate: '',
        amt: Number(t.grandTotal) || 0, ref, status
      });
    }
  });
  ((h && h.payments) || []).forEach(p => {
    rows.push({
      kind: 'payment', date: String(p.date || p.createdAt || '').slice(0, 10), at: String(p.createdAt || ''),
      desc: 'Payment' + (p.type ? ' (' + p.type + ')' : ''),
      variant: '', qty: '', unit: '', rate: '',
      amt: -(Number(p.amount) || 0), ref: p.referenceNo ? '#' + p.referenceNo : '', status: ''
    });
  });
  rows.sort((a, b) => String(a.date).localeCompare(String(b.date))
    || String(a.at).localeCompare(String(b.at))
    || (a.kind === b.kind ? 0 : a.kind === 'sale' ? -1 : 1));
  return rows;
}
// Bond-paper statement: same card/header/table columns as the sale receipt.
function clientStatementBondBody(h, opts) {
  const preview = !!(opts && opts.preview);
  const landscape = !!(opts && opts.orientation === 'landscape');
  const s = data.settings || {};
  const c = (h && h.client) || {};
  const money = (n) => peso(n);
  const st = clientStatusInfo(c);
  const rows = clientStatementRows(h);
  const saleRows = rows.filter(r => r.kind !== 'payment');
  const payRows = rows.filter(r => r.kind === 'payment');
  const saleTotal = statementSales(h).reduce((sum, t) => sum + (Number(t.grandTotal) || 0), 0);
  const payTotal = ((h && h.payments) || []).reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
  const payInfo = statementPaymentInfo(c, saleTotal, payTotal);
  const body = saleRows.map(r => {
    const meta = [r.ref, r.status ? r.status.charAt(0).toUpperCase() + r.status.slice(1) : ''].filter(Boolean).join(' · ');
    const desc = esc(r.desc) + (r.variant ? ' - ' + esc(r.variant) : '') + (meta ? `<div class="st-line">${esc(meta)}</div>` : '');
    return `<tr>
      <td class="bond-date">${esc(bondShortDate(r.date))}</td>
      <td>${desc}</td>
      <td class="bond-qty">${r.qty === '' ? '' : esc(r.qtyName || r.qty)}</td>
      <td class="num">${r.unit === '' ? '' : money(r.unit)}</td>
      <td class="num">${r.rate === '' ? '' : r.rate + '%'}</td>
      <td class="num">${r.amt < 0 ? '-' + money(Math.abs(r.amt)) : money(r.amt)}</td>
    </tr>`;
  }).join('') || `<tr><td colspan="6" style="text-align:center;color:#000">No items</td></tr>`;
  const paySection = payRows.length ? `
    <div class="st-sec-title">Payments</div>
    <table class="bond-table st-pay-table">
      <colgroup><col style="width:16%"><col style="width:50%"><col style="width:18%"><col style="width:16%"></colgroup>
      <thead><tr><th>Date</th><th>Payment</th><th>Ref #</th><th class="num">Amount</th></tr></thead>
      <tbody>${payRows.map(r => `<tr class="st-pay">
        <td class="bond-date">${esc(bondShortDate(r.date))}</td>
        <td>${esc(r.desc)}</td>
        <td>${esc(r.ref || '-')}</td>
        <td class="num">-${money(Math.abs(r.amt))}</td>
      </tr>`).join('')}</tbody>
    </table>` : '';
  const stamped = new Date().toLocaleString('en-PH', { year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  return `<div class="bond-receipt st${preview ? ' bond-preview' : ''}${landscape ? ' bond-landscape' : ''}">
    <div class="bond-status" style="border-color:${st.color};color:${st.color}">${esc(st.label)}</div>
    <div class="bond-head">
      <div>
        <div class="bond-shop">${esc(s.shopName || 'Shop Ledger PH')}</div>
        ${s.shopAddress ? `<div class="bond-muted">${esc(s.shopAddress)}</div>` : ''}
        ${s.shopContact ? `<div class="bond-muted">${esc(s.shopContact)}</div>` : ''}
        ${s.receiptHeaderText ? `<div class="bond-muted">${esc(s.receiptHeaderText)}</div>` : ''}
      </div>
      <div class="bond-badge">STATEMENT</div>
    </div>
    <div class="bond-meta">
      <div><span>Client</span><b>${esc(c.name || '')}</b></div>
      <div><span>Date</span><b>${esc(phoneToday())}</b></div>
      <div><span>Phone</span><b>${esc(c.phone || '-')}</b></div>
      <div><span>Due</span><b>${esc(c.dueDate ? bondShortDate(c.dueDate) : '-')}</b></div>
    </div>
    <table class="bond-table">
      <colgroup><col class="c-date"><col class="c-desc"><col class="c-qty"><col class="c-unit"><col class="c-int"><col class="c-amt"></colgroup>
      <thead><tr><th>Date</th><th>Item Description</th><th class="num">Qty/Name</th><th class="num">Unit Price</th><th class="num">Interest</th><th class="num">Amount</th></tr></thead>
      <tbody>${body}</tbody>
    </table>
    ${paySection}
    <table class="bond-totals">
      <tr><td class="lbl">Sales</td><td class="num">${money(saleTotal)}</td></tr>
      ${payTotal > 0 ? `<tr><td class="lbl">Payments</td><td class="num">-${money(payTotal)}</td></tr>` : ''}
      <tr><td class="lbl">Payment Status</td><td class="num" style="font-weight:700;color:${payInfo.color}">${esc(payInfo.label)}</td></tr>
      <tr class="grand"><td>BALANCE</td><td class="num">${pesoBal(c.balance)}</td></tr>
    </table>
    <div class="bond-sign">
      <div class="line">Served by${s.cashierName ? ' — ' + esc(s.cashierName) : ''}</div>
      <div class="line">Received by (signature)</div>
    </div>
    <div class="bond-foot">${esc(s.receiptFooter || 'Please settle your balance. Thank you!')}<br>Printed ${esc(stamped)}</div>
  </div>`;
}
function clientStatementBondHtml(h) {
  const p = printPrefs();
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Statement ${esc((h && h.client && h.client.name) || '')}</title><style>${printPageRule(p.size, p.orientation)}body{margin:0;background:#fff}${clientStatementBondCss()}</style></head><body>${clientStatementBondBody(h)}</body></html>`;
}
async function previewClientStatement(paper) {
  // Every fresh preview starts on bond paper; only the page size and
  // orientation are remembered between opens.
  statementPaper = paper === 'thermal' ? 'thermal' : 'bond';
  const h = await loadDetailHistory();
  if (!h) return;
  const c = (h && h.client) || {};
  const setup = printPrefs();
  const wide = statementPaper === 'bond' && setup.orientation === 'landscape';
  const body = statementPaper === 'bond'
    ? `<div style="overflow-x:auto;-webkit-overflow-scrolling:touch">${clientStatementBondBody(h, { preview: true, orientation: setup.orientation })}</div>`
    : `<pre class="receipt-paper">${esc(statementLinesToText(clientStatementParts(h)))}</pre>`;
  document.getElementById('modal-root').innerHTML = `
    <div class="fixed inset-0 bg-black/70 z-[45] flex items-end sm:items-center justify-center fade-in" onclick="if(event.target===this)closeQuick()">
      <div class="w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl p-4 pb-6 slide-up glass-card" style="max-height:94vh;max-height:94dvh;overflow-y:auto${wide ? ';max-width:56rem' : ''}" onclick="event.stopPropagation()">
        <style>${clientStatementBondCss()}</style>
        <div class="grabber mb-3" style="margin-bottom:.9rem"></div>
        <h3 class="font-bold text-gray-100 text-sm mb-3 flex items-center gap-2"><span class="icon-tile bg-blue-500/15 text-blue-400">${icon('receipt', 15)}</span>${esc(c.name || '')} — statement</h3>
        ${printChoiceRow(T('receipt.paper'), [{ value: 'thermal', label: T('receipt.thermal') }, { value: 'bond', label: T('receipt.bond') }], statementPaper, 'setStatementPaper')}
        ${statementPaper === 'bond' ? printChoiceRow(T('receipt.bond_size'), PRINT_PAGE_SIZES.map(sz => ({ value: sz, label: sz })), setup.size, 'setStatementBondSize') : ''}
        ${statementPaper === 'bond' ? printChoiceRow(T('receipt.orientation'), [{ value: 'portrait', label: T('receipt.portrait') }, { value: 'landscape', label: T('receipt.landscape') }], setup.orientation, 'setStatementOrientation') : ''}
        ${statementPaper === 'bond' ? printStyleControlsHtml('setStatementStyle()') : ''}
        ${body}
        <div class="grid grid-cols-2 gap-2 mt-2">
          <button onclick="printClientStatement(${jsArg(statementPaper)})" class="btn btn-primary btn-sm">${icon('printer', 14)} ${T('txn.print')}</button>
          <button onclick="shareClientStatement()" class="btn btn-ghost btn-sm">${icon('upload', 14)} ${T('txn.share')}</button>
        </div>
        <button onclick="findPrinterForStatement()" class="btn btn-ghost w-full mt-2">${T('receipt.find_printer')}</button>
        <button onclick="openClientDetail(${jsArg(detailClientId)})" class="btn btn-ghost w-full mt-2"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>Back to client</button>
      </div>
    </div>`;
}
// Opens the OS printer selection/search for the statement currently previewed.
async function findPrinterForStatement() {
  const h = await loadDetailHistory();
  if (!h) return;
  const html = statementPaper === 'thermal'
    ? printLinesHtml(clientStatementParts(h), 'Statement')
    : clientStatementBondHtml(h);
  systemPrintHtml(html, 'Statement');
}
async function printClientStatement(paper) {
  const h = await loadDetailHistory();
  if (!h) return;
  if ((paper || 'bond') === 'bond') { systemPrintHtml(clientStatementBondHtml(h), 'Statement'); return; }
  const lines = clientStatementParts(h);
  toast(T('sale.sending_print'), 'info');
  try {
    await apiPostRaw('/api/print-thermal', { lines });
    feelOk();
    toast(T('sale.printed_ok'), 'ok');
  } catch (e) {
    // Fall back to the OS printer chooser so Print never dead-ends.
    systemPrintHtml(printLinesHtml(lines, 'Statement'), 'Statement');
  }
}
function renderPaymentEdit(id, amount, referenceNo, date) {
  document.getElementById('modal-root').innerHTML = `
    <div class="fixed inset-0 bg-black/70 z-[45] flex items-end sm:items-center justify-center fade-in" onclick="if(event.target===this)closeQuick()">
      <div class="w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl p-4 pb-6 slide-up glass-card" onclick="event.stopPropagation()">
        <div class="grabber mb-3" style="margin-bottom:.9rem"></div>
        <div class="flex items-center justify-between gap-2 mb-3"><h3 class="font-bold text-gray-100 text-sm flex items-center gap-2"><span class="icon-tile bg-green-500/15 text-green-400"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="1" y="4" width="22" height="16" rx="2" ry="2"/><line x1="1" y1="10" x2="23" y2="10"/></svg></span>${T('pay.edit_title')}</h3><button onclick="closeQuick()" aria-label="Close" class="w-9 h-9 rounded-xl btn-ghost flex items-center justify-center text-gray-400 shrink-0"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button></div>
        <label class="text-[11px] text-gray-500 block mb-1">${T('pay.date')}</label>
        <div class="flex gap-1.5 mb-3"><input id="pe-date" ${dateTypedAttrs()} value="${escAttr(validDateStr(date) || phoneToday())}" class="inp flex-1" />${datePickBtn('pe-date')}</div>
        <label class="text-[11px] text-gray-500 block mb-1">${T('pay.amount')}</label>
        <input id="pe-amount" type="number" min="0" step="0.01" value="${amount || ''}" class="inp mb-3" />
        <input id="pe-ref" type="text" maxlength="40" value="${escAttr(referenceNo || '')}" placeholder="Reference # (optional)" autocomplete="off" class="inp mb-3" />
        <button onclick="submitPaymentEdit(${jsArg(id)})" class="btn btn-primary btn-lg"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><polyline points="20 6 9 17 4 12"/></svg>${T('pay.save_edit')}</button>
      </div>
    </div>`;
}
async function submitPaymentEdit(id) {
  const amount = parseFloat((document.getElementById('pe-amount') || {}).value);
  if (!amount || amount <= 0) { toast(T('exp.need_amount'), 'err'); return; }
  const referenceNo = ((document.getElementById('pe-ref') || {}).value || '').trim().slice(0, 40);
  const date = validDateStr((document.getElementById('pe-date') || {}).value);
  if (!takeSubmitLock('payedit')) return;
  try {
    await apiPost('/api/payments/' + encodeURIComponent(id), { amount, referenceNo, date }, 'PUT');
    closeQuick();
    toast(T('pay.updated'), 'ok');
    await refreshAll();
    if (detailClientId) openClientDetail(detailClientId);
  } catch (e) { toast(T('pay.failed', { msg: e.message }), 'err'); }
  finally { releaseSubmitLock('payedit'); }
}
let payDelArmed = null;
async function deletePayment(id) {
  if (payDelArmed !== id) {
    payDelArmed = id;
    toast(T('pay.void_confirm'), 'info');
    setTimeout(() => { if (payDelArmed === id) payDelArmed = null; }, 5000);
    return;
  }
  payDelArmed = null;
  if (!takeSubmitLock('paydel')) return;
  try {
    await apiPost('/api/payments/' + encodeURIComponent(id), {}, 'DELETE');
    toast(T('pay.deleted'), 'ok');
    await refreshAll();
    if (detailClientId) openClientDetail(detailClientId);
  } catch (e) { toast(T('pay.failed', { msg: e.message }), 'err'); }
  finally { releaseSubmitLock('paydel'); }
}

