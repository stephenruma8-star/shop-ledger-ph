// ---------- INVENTORY ----------
let invFilter = 'all';
let invCatFilter = 'all';
let invShown = 40;
let invSearch = '';
function invCategories() {
  const seen = new Set();
  for (const i of (data.inventory || [])) {
    const c = String(i.category || '').trim();
    if (c) seen.add(c);
  }
  return Array.from(seen).sort((a, b) => a.localeCompare(b));
}
async function renderInventory() {
  const v = document.getElementById('view');
  invFilter = 'all';
  invCatFilter = 'all';
  invShown = 40;
  invSearch = '';
  const low = data.inventory.filter(i => (i.stock || 0) <= (i.lowStock ?? 5)).length;
  const todayStr = phoneToday();
  const expiring = (data.inventory || []).filter(i => {
    if (!i.expiryDate) return false;
    const d = Math.ceil((new Date(i.expiryDate + 'T00:00:00') - new Date(todayStr + 'T00:00:00')) / 86400000);
    return d <= 30;
  });
  const cats = invCategories();
  v.innerHTML = `
    <div class="flex items-center justify-between gap-2 mb-3 fade-in">
      <h2 class="card-title text-base"><span class="icon-tile bg-blue-500/15 text-blue-400"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="16.5" y1="9.4" x2="7.5" y2="4.21"/><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/></svg></span>${T('view.inventory.title')} <span class="text-sm text-gray-500 font-normal">(${T('inv.count', { n: data.inventory.length })})</span></h2>
      ${phoneRole() === 'cashier' ? '' : `<button onclick="renderItemForm(null)" class="btn btn-primary btn-sm shrink-0"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>${T('inv.add')}</button>`}
    </div>
    <div class="mb-2 fade-in"><span class="chip ${low > 0 ? 'chip-amber' : 'chip-green'}">${low > 0 ? T('inv.low_n', { n: low }) : T('inv.all_ok')}</span></div>
    <div class="flex gap-1.5 mb-2 fade-in">
      <button onclick="showExpiringInv()" class="btn btn-ghost btn-sm flex-1">${icon('hourglass', 14)} ${T('inv.expiring')} (${expiring.length})</button>
      <button onclick="showReorderInv()" class="btn btn-ghost btn-sm flex-1">${icon('refresh', 14)} ${T('inv.reorder')} (${low})</button>
      <button onclick="showAllInv()" class="btn btn-ghost btn-sm">${T('inv.show_all')}</button>
    </div>
    ${cats.length ? `<div class="flex gap-1.5 mb-2.5 overflow-x-auto fade-in" style="scrollbar-width:none">
      <button onclick="setInvCategory('all')" data-icat="all" class="shrink-0 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-blue-600 text-white">All</button>
      ${cats.map(c => `<button onclick="setInvCategory(${jsArg(c)})" data-icat="${escAttr(c)}" class="shrink-0 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-white/5 text-gray-300 border border-white/10">${esc(c)}</button>`).join('')}
    </div>` : ''}
    <div id="inv-filter-note" class="hidden text-[11px] text-gray-500 mb-2"></div>
    <div id="inv-valuation" class="mb-3"></div>
    ${phoneRole() === 'cashier' ? '' : `<div class="grid grid-cols-2 gap-2 mb-3">
      <button onclick="showView('stocktake')" class="btn btn-ghost"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>${T('st.start')}</button>
      <button onclick="importInventoryCsv()" class="btn btn-ghost">${icon('upload', 14)} Import CSV</button>
    </div>`}
    <div class="relative mb-3 fade-in">
      <svg class="absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#64748b" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
      <input id="inv-search" type="text" placeholder="${esc(T('cat.search_ph'))}" oninput="filterInventory(this.value)" class="inp pl-10" />
    </div>
    <div class="grid gap-2.5 fade-in" id="inv-grid">${invListHTML(data.inventory)}</div>`;
  loadValuation();
}
function setInvCategory(cat) {
  invCatFilter = cat || 'all';
  document.querySelectorAll('[data-icat]').forEach(btn => {
    const active = btn.getAttribute('data-icat') === invCatFilter;
    btn.className = 'shrink-0 px-2.5 py-1 rounded-full text-[11px] font-semibold ' + (active ? 'bg-blue-600 text-white' : 'bg-white/5 text-gray-300 border border-white/10');
  });
  invShown = 40;
  const g = document.getElementById('inv-grid');
  const items = invFilterItems().filter(i => ((i.name || '') + ' ' + (i.sku || '') + ' ' + (i.barcode || '')).toLowerCase().includes(invSearch));
  if (g) g.innerHTML = invListHTML(items);
}
function invListHTML(items) {
  const soon = Date.now() + 30 * 86400000;
  const shown = items.slice(0, invShown);
  const more = items.length - shown.length;
  return shown.map(i => {
    const stock = i.stock || 0;
    const exp = i.expiryDate ? new Date(i.expiryDate + 'T00:00:00').getTime() : null;
    const expSoon = exp && !isNaN(exp) && exp < soon;
    return `
    <div class="glass-card rounded-2xl p-3 row card-hover">
      <span class="w-12 h-12 rounded-xl overflow-hidden bg-gray-800 border border-white/10 flex items-center justify-center shrink-0">${itemImage(i) ? '<img src="' + itemImage(i) + '" alt="" class="w-full h-full object-cover" loading="lazy" />' : '<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#475569" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><line x1="16.5" y1="9.4" x2="7.5" y2="4.21"/><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/></svg>'}</span>
      <div class="flex-1 min-w-0">
        <div class="font-semibold text-sm text-gray-200 truncate">${esc(i.name)}</div>
        <div class="text-[11px] text-gray-500">${peso(i.price)} ${T('sale.each')}${i.category ? ' · ' + esc(i.category) : ''}${expSoon ? ' · <span class="text-amber-400 font-semibold">' + icon('hourglass', 12) + ' ' + esc(i.expiryDate) + '</span>' : ''}</div>
        <div class="text-xs font-bold mt-0.5 ${stock <= 0 ? 'text-red-400' : stock <= (i.lowStock ?? 5) ? 'text-amber-400' : 'text-green-400'}">${stock <= 0 ? T('inv.oos') : T('inv.left', { n: stock })}</div>
      </div>
      <button onclick="openQuick(${i.id})" class="btn btn-sm ${stock <= 0 ? 'btn-ghost text-gray-500 cursor-not-allowed' : 'btn-primary'}"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"/></svg>${T('home.sell')}</button>
      <button onclick="photoForItem(${jsArg(i.id)})" title="${esc(T('photo.take'))}" class="btn btn-ghost btn-sm px-2">${icon('camera', 14)}</button>
      ${phoneRole() === 'cashier' ? '' : `<button onclick="renderItemForm(${jsArg(i.id)})" title="${esc(T('inv.edit'))}" class="btn btn-ghost btn-sm px-2">${icon('edit', 14)}</button>`}
    </div>`;
  }).join('') + (more > 0 ? `<button onclick="invMore()" class="btn btn-ghost w-full mt-1">${T('inv.show_more', { n: more })}</button>` : '');
}
function invMore() {
  invShown += 40;
  const g = document.getElementById('inv-grid');
  const items = invFilterItems().filter(i => ((i.name || '') + ' ' + (i.sku || '') + ' ' + (i.barcode || '')).toLowerCase().includes(invSearch));
  if (g) g.innerHTML = invListHTML(items);
  loadValuation();
}
function invExpiringItems() {
  const todayStr = phoneToday();
  return (data.inventory || [])
    .filter(i => i.expiryDate)
    .map(i => ({ ...i, _days: Math.ceil((new Date(i.expiryDate + 'T00:00:00') - new Date(todayStr + 'T00:00:00')) / 86400000) }))
    .filter(i => i._days <= 30)
    .sort((a, b) => a._days - b._days);
}
function invReorderItems() {
  return (data.inventory || [])
    .filter(i => (i.stock || 0) <= (i.lowStock ?? 5))
    .sort((a, b) => ((a.stock || 0) / Math.max(1, a.lowStock ?? 5)) - ((b.stock || 0) / Math.max(1, b.lowStock ?? 5)));
}
function invFilterItems() {
  let list = data.inventory || [];
  if (invFilter === 'expiring') list = invExpiringItems();
  else if (invFilter === 'reorder') list = invReorderItems();
  if (invCatFilter !== 'all') list = list.filter(i => String(i.category || '').trim() === invCatFilter);
  return list;
}
function paintInvFilter(items, note, emptyText) {
  invShown = 40;
  const g = document.getElementById('inv-grid');
  const n = document.getElementById('inv-filter-note');
  if (g) g.innerHTML = items.length ? invListHTML(items) : `<div class="text-center text-gray-500 py-10 fade-in"><p class="text-sm">${esc(emptyText)}</p></div>`;
  if (n) {
    n.textContent = note || '';
    n.classList.toggle('hidden', !note);
  }
}
function showExpiringInv() {
  invFilter = 'expiring';
  const items = invExpiringItems().filter(i => invCatFilter === 'all' || String(i.category || '').trim() === invCatFilter);
  paintInvFilter(items, T('inv.expiring_note', { n: items.length }), T('inv.none_expiring'));
}
function showReorderInv() {
  invFilter = 'reorder';
  const items = invReorderItems().filter(i => invCatFilter === 'all' || String(i.category || '').trim() === invCatFilter);
  paintInvFilter(items, T('inv.reorder_note', { n: items.length }), T('inv.none_reorder'));
}
function showAllInv() {
  invFilter = 'all';
  paintInvFilter(invFilterItems(), '', '');
}
function filterInventory(q) {
  q = (q || '').toLowerCase();
  invSearch = q;
  invShown = 40;
  const g = document.getElementById('inv-grid');
  const items = invFilterItems().filter(i => ((i.name || '') + ' ' + (i.sku || '') + ' ' + (i.barcode || '')).toLowerCase().includes(q));
  if (g) g.innerHTML = invListHTML(items);
  loadValuation();
}
function _invParseCsvLine(line) {
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
    else if (c === ',' && !q) { out.push(cur.trim()); cur = ''; }
    else cur += c;
  }
  out.push(cur.trim());
  return out;
}
function importInventoryCsv() {
  if (phoneRole() === 'cashier') return toast(T('nav.owner_only'), 'err');
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = '.csv,text/csv';
  inp.onchange = async () => {
    const file = inp.files && inp.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const lines = text.split(/\r?\n/).filter(l => l.trim() !== '');
      if (!lines.length) { toast('Empty CSV file', 'err'); return; }
      const first = _invParseCsvLine(lines[0]).map(h => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
      const hasHeader = first.some(h => h === 'name' || h === 'item' || h === 'product');
      if (hasHeader && lines.length < 2) { toast('Empty CSV file', 'err'); return; }
      const col = (nameList, fallback) => {
        if (!hasHeader) return fallback;
        const idx = first.findIndex(h => nameList.includes(h));
        return idx >= 0 ? idx : -1;
      };
      const iName = col(['name', 'item', 'product'], 0);
      const iSku = col(['sku', 'code'], 1);
      const iBar = col(['barcode', 'ean', 'upc'], 2);
      const iCat = col(['category', 'cat'], 3);
      const iSell = col(['sellprice', 'price', 'sellingprice'], 4);
      const iCost = col(['costprice', 'cost', 'unitcost'], 5);
      const iStock = col(['stock', 'qty', 'quantity'], 6);
      const iMin = col(['lowstock', 'minstock', 'min'], 7);
      const iUnit = col(['unit', 'uom'], 8);
      const iExp = col(['expirydate', 'expiry'], 9);
      const rows = (hasHeader ? lines.slice(1) : lines).map(l => {
        const p = _invParseCsvLine(l);
        const get = (idx) => idx >= 0 ? (p[idx] || '') : '';
        return {
          name: get(iName), sku: get(iSku), barcode: get(iBar), category: get(iCat),
          sellPrice: parseFloat(get(iSell)) || 0, costPrice: parseFloat(get(iCost)) || 0,
          stock: parseInt(get(iStock), 10) || 0,
          lowStock: get(iMin) !== '' ? (parseInt(get(iMin), 10) || 0) : 5,
          unit: get(iUnit) || 'pcs', expiryDate: get(iExp)
        };
      });
      const r = await apiPostRaw('/api/inventory/import', { items: rows });
      feelSale();
      toast('Imported ' + (r.added || 0) + ' items' + ((r.skipped || 0) ? ' (' + r.skipped + ' skipped)' : ''), 'ok');
      await refreshAll();
    } catch (e) { feelErr(); toast('Import failed: ' + e.message, 'err'); }
  };
  inp.click();
}
async function loadValuation() {
  const box = document.getElementById('inv-valuation');
  if (!box) return;
  if (phoneRole() === 'cashier') { box.innerHTML = ''; return; }
  try {
    const v = await apiGet('/api/inventory/valuation');
    if (!v) return;
    box.innerHTML = `
    <div class="grid grid-cols-3 gap-2 fade-in">
      <div class="stat-card rounded-2xl p-2.5 text-center">
        <div class="text-[11px] text-gray-500">${T('inv.val_cost')}</div>
        <div class="text-sm font-bold text-blue-400 num">${peso(v.costValue)}</div>
      </div>
      <div class="stat-card rounded-2xl p-2.5 text-center">
        <div class="text-[11px] text-gray-500">${T('inv.val_retail')}</div>
        <div class="text-sm font-bold text-green-400 num">${peso(v.retailValue)}</div>
      </div>
      <div class="stat-card rounded-2xl p-2.5 text-center">
        <div class="text-[11px] text-gray-500">${T('inv.stock')}</div>
        <div class="text-sm font-bold text-gray-200 num">${T('inv.val_units', { n: v.units || 0 })}</div>
      </div>
    </div>`;
  } catch (e) {}
}
function variantRowHTML(vv) {
  vv = vv || {};
  return `<div class="iv-row grid grid-cols-12 gap-1.5 items-center">
    <input type="text" maxlength="40" value="${escAttr(vv.name || '')}" placeholder="Size/Name" class="inp col-span-4 iv-name" />
    <input type="number" min="0" value="${vv.stock ?? ''}" placeholder="Qty" class="inp col-span-2 iv-stock" />
    <input type="number" min="0" step="0.01" value="${vv.price > 0 ? vv.price : ''}" placeholder="₱ opt" class="inp col-span-3 iv-price" />
    <input type="text" maxlength="40" value="${escAttr(vv.barcode || '')}" placeholder="Code" class="inp col-span-2 iv-barcode" />
    <button type="button" onclick="removeVariantRow(this)" aria-label="Remove variant" class="col-span-1 text-red-400 text-center font-bold py-2">&times;</button>
  </div>`;
}
function removeVariantRow(btn) {
  try {
    const row = btn && btn.parentNode;
    if (row && row.parentNode) row.parentNode.removeChild(row);
  } catch (e) {}
}
function addVariantRow() {
  const box = document.getElementById('if-vars');
  if (!box) return;
  if (box.querySelectorAll('.iv-row').length >= 50) return toast('Max 50 variants per item', 'err');
  box.insertAdjacentHTML('beforeend', variantRowHTML({}));
}
function renderItemForm(id, prefillBarcode) {
  if (phoneRole() === 'cashier') return toast(T('nav.owner_only'), 'err');
  const it = id ? (data.inventory || []).find(i => String(i.id) === String(id)) : null;
  const vs = (it && it.variants) || [];
  document.getElementById('modal-root').innerHTML = `
    <div class="fixed inset-0 bg-black/70 z-[45] flex items-end sm:items-center justify-center fade-in" onclick="if(event.target===this)closeQuick()">
      <div class="w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl p-4 pb-6 slide-up glass-card" style="max-height:94vh;max-height:94dvh;overflow-y:auto" onclick="event.stopPropagation()">
        <div class="grabber mb-3" style="margin-bottom:.9rem"></div>
        <div class="flex items-center justify-between gap-2 mb-3"><h3 class="font-bold text-gray-100 text-sm flex items-center gap-2"><span class="icon-tile bg-blue-500/15 text-blue-400"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="16.5" y1="9.4" x2="7.5" y2="4.21"/><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/></svg></span>${id ? T('inv.edit') : T('inv.add')}</h3><button onclick="closeQuick()" aria-label="Close" class="w-9 h-9 rounded-xl btn-ghost flex items-center justify-center text-gray-400 shrink-0"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button></div>
        <div class="space-y-3">
          <div>
            <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">${T('inv.name')}</label>
            <input id="if-name" type="text" maxlength="80" value="${escAttr(it?.name || '')}" class="inp" />
          </div>
          <div class="grid grid-cols-2 gap-2.5">
            <div>
              <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">${T('inv.sku')}</label>
              <input id="if-sku" type="text" maxlength="40" value="${escAttr(it?.sku || '')}" class="inp" />
            </div>
            <div>
              <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">${T('inv.barcode')}</label>
              <input id="if-barcode" type="text" maxlength="40" value="${escAttr(it?.barcode || prefillBarcode || '')}" class="inp" />
            </div>
            <div>
              <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">${T('inv.sell')}</label>
              <input id="if-sell" type="number" min="0" step="0.01" value="${it?.sellPrice ?? it?.price ?? ''}" class="inp" />
            </div>
            <div>
              <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">${T('inv.cost')}</label>
              <input id="if-cost" type="number" min="0" step="0.01" value="${it?.costPrice ?? ''}" class="inp" />
            </div>
            <div>
              <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">${T('inv.stock')}</label>
              <input id="if-stock" type="number" min="0" step="1" value="${it?.stock ?? ''}" class="inp" />
            </div>
            <div>
              <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">${T('inv.min')}</label>
              <input id="if-min" type="number" min="0" step="1" value="${it?.lowStock ?? it?.minStock ?? 5}" class="inp" />
            </div>
            <div>
              <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">${T('inv.category')}</label>
              <input id="if-category" type="text" maxlength="40" value="${escAttr(it?.category || '')}" class="inp" />
            </div>
            <div>
              <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">${T('inv.unit')}</label>
              <input id="if-unit" type="text" maxlength="12" value="${escAttr(it?.unit || 'pcs')}" class="inp" />
            </div>
          </div>
          <div>
            <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">${T('inv.expiry')}</label>
            <div class="flex gap-1.5"><input id="if-expiry" ${dateTypedAttrs()} value="${escAttr(it?.expiryDate || '')}" class="inp flex-1" />${datePickBtn('if-expiry')}</div>
          </div>
          <div>
            <div class="flex items-center justify-between mb-1.5">
              <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500">${T('inv.variants')}</label>
              <button type="button" onclick="addVariantRow()" class="text-[11px] font-semibold text-blue-400">+ Add variant</button>
            </div>
            <div id="if-vars" class="space-y-2">
              ${(vs.length ? vs : [{ name: '', stock: '' }]).map(vv => variantRowHTML(vv)).join('')}
            </div>
          </div>
          <button onclick="submitItemForm(${id ? jsArg(id) : 'null'})" class="btn btn-primary btn-lg"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><polyline points="20 6 9 17 4 12"/></svg>${T('inv.save')}</button>
          ${(typeof IS_STANDALONE !== 'undefined' && IS_STANDALONE && id) ? `<button id="item-del-btn" onclick="deleteItemForm(${jsArg(id)})" class="btn btn-sm w-full" style="background:rgba(239,68,68,.1);border:1px solid rgba(239,68,68,.35);color:#f87171">${icon('trash', 14)} Delete item</button>` : ''}
        </div>
      </div>
    </div>`;
}
async function submitItemForm(id) {
  if (phoneRole() === 'cashier') return toast(T('nav.owner_only'), 'err');
  const val = (x) => ((document.getElementById(x) || {}).value || '');
  const name = val('if-name').trim();
  if (!name) { toast(T('inv.need_name'), 'err'); return; }
  if (!takeSubmitLock('item')) return;
  const nameEls = [...document.querySelectorAll('#if-vars .iv-name')];
  const stockEls = [...document.querySelectorAll('#if-vars .iv-stock')];
  const priceEls = [...document.querySelectorAll('#if-vars .iv-price')];
  const barEls = [...document.querySelectorAll('#if-vars .iv-barcode')];
  const variants = nameEls.map((el, i) => {
    const vName = (el.value || '').trim();
    const stock = Math.max(0, parseInt((stockEls[i] || {}).value) || 0);
    const vp = parseFloat((priceEls[i] || {}).value);
    const barcode = ((barEls[i] || {}).value || '').trim().slice(0, 40);
    const out = { name: vName, stock };
    if (isFinite(vp) && vp > 0) out.price = Math.round(vp * 100) / 100;
    if (barcode) out.barcode = barcode;
    return out;
  }).filter(v => v.name).slice(0, 50);
  const body = {
    name, sku: val('if-sku').trim(), barcode: val('if-barcode').trim(),
    category: val('if-category').trim(),
    sellPrice: parseFloat(val('if-sell')) || 0, costPrice: parseFloat(val('if-cost')) || 0,
    stock: parseInt(val('if-stock')) || 0,
    minStock: (m => isNaN(m) ? 5 : Math.max(0, m))(parseInt(val('if-min'))), lowStock: (m => isNaN(m) ? 5 : Math.max(0, m))(parseInt(val('if-min'))),
    unit: val('if-unit').trim() || 'pcs', variants, expiryDate: validDateStr(val('if-expiry'))
  };
  try {
    if (id) await apiPost('/api/inventory/' + encodeURIComponent(id), body, 'PUT');
    else await apiPost('/api/inventory', body);
    closeQuick();
    toast(id ? T('inv.updated') : T('inv.added'), 'ok');
    await refreshAll();
  } catch (e) { toast(T('inv.failed', { msg: e.message }), 'err'); }
  finally { releaseSubmitLock('item'); }
}
// Standalone-only: delete an item with no sales history.
let itemDeleteArmed = null;
async function deleteItemForm(id) {
  if (itemDeleteArmed !== id) {
    itemDeleteArmed = id;
    const btn = document.getElementById('item-del-btn');
    if (btn) btn.textContent = 'Tap again to delete this item';
    setTimeout(() => { if (itemDeleteArmed === id) { itemDeleteArmed = null; const b = document.getElementById('item-del-btn'); if (b) b.innerHTML = icon('trash', 14) + ' Delete item'; } }, 5000);
    return;
  }
  itemDeleteArmed = null;
  if (!takeSubmitLock('itemdel')) return;
  try {
    await apiPost('/api/inventory/' + encodeURIComponent(id), {}, 'DELETE');
    closeQuick();
    feelOk();
    toast('Item deleted', 'ok');
    await refreshAll();
  } catch (e) { feelErr(); toast(e.message, 'err'); }
  finally { releaseSubmitLock('itemdel'); }
}
// ---------- product photos ----------
function photoForItem(id) {
  let inp = null;
  try {
    inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'image/*';
    try { inp.setAttribute('capture', 'environment'); } catch (e) {}
  } catch (e) { toast(T('photo.badtype'), 'err'); return; }
  inp.onchange = () => {
    try {
      const f = inp.files && inp.files[0];
      if (!f) return;
      const rd = new FileReader();
      rd.onload = () => downscalePhoto(String((rd.result) || ''), id);
      rd.onerror = () => toast(T('photo.failed', { msg: 'read error' }), 'err');
      rd.readAsDataURL(f);
    } catch (e) { toast(T('photo.failed', { msg: e.message }), 'err'); }
  };
  try { inp.click(); } catch (e) {}
}
function loadPhotoBitmap(dataUrl) {
  return new Promise((res, rej) => {
    const done = { ok: res, err: rej };
    try {
      if (typeof window !== 'undefined' && typeof window.createImageBitmap === 'function' && typeof fetch === 'function') {
        fetch(dataUrl).then(r => r.blob()).then(b => window.createImageBitmap(b)).then(res, rej);
        return;
      }
      const ImgCtor = (typeof window !== 'undefined' && window.Image) || (typeof Image === 'function' ? Image : null);
      if (!ImgCtor) { done.err(new Error('decode')); return; }
      const img = new ImgCtor();
      img.onload = () => done.ok(img);
      img.onerror = () => done.err(new Error('decode'));
      img.src = dataUrl;
    } catch (e) { done.err(e); }
  });
}
async function downscalePhoto(dataUrl, id) {
  const m = /^data:(image\/(png|jpe?g|webp|gif));base64,/.exec(dataUrl || '');
  if (!m) { feelErr(); toast(T('photo.badtype'), 'err'); return; }
  let out = dataUrl;
  const bmp = await loadPhotoBitmap(dataUrl).catch(() => null);
  if (bmp && bmp.width && bmp.height) {
    try {
      const scale = Math.min(1, 800 / Math.max(bmp.width, bmp.height));
      const cv = document.createElement('canvas');
      cv.width = Math.max(1, Math.round(bmp.width * scale));
      cv.height = Math.max(1, Math.round(bmp.height * scale));
      cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
      out = cv.toDataURL('image/jpeg', 0.72);
    } catch (e) {}
  }
  if (out.length > 650000) { feelErr(); toast(T('photo.toobig'), 'err'); return; }
  try {
    const r = await apiPost('/api/inventory/' + encodeURIComponent(id) + '/photo', { image: out });
    if (r && r.queued) { toast(T('photo.queued'), 'info'); return; }
    feelOk();
    toast(T('photo.saved'), 'ok');
    await refreshAll();
  } catch (e) { feelErr(); toast(T('photo.failed', { msg: e.message }), 'err'); }
}
