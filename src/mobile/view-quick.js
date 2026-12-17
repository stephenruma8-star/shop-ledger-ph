// ---------- QUICK SALE ----------
let qSelVariant = null;
function quickUnitPrice(item, vName) {
  if (!item) return 0;
  const vs = Array.isArray(item.variants) ? item.variants : [];
  const vn = vName || (vs.length ? vs[0].name : null);
  const v = vn ? vs.find(x => x.name === vn) : null;
  if (v && Number(v.price) > 0) return Number(v.price);
  return Number(item.price || 0);
}
function openQuick(id, idx) {
  const item = itemById(id);
  if (!item) { toast(T('quick.not_found'), 'err'); return; }
  const stock = item.stock || 0;
  if (stock <= 0) { toast(T('home.out'), 'err'); return; }
  const vs = Array.isArray(item.variants) ? item.variants : [];
  const existing = cart.find(c => c.invId === id);
  qSelVariant = (existing && existing.variantName) || (vs.length ? vs[0].name : null);
  qStepQty = existing ? existing.qty : 1;
  qStepQtyName = (existing && existing.qtyName) || defaultQtyNameFor(item);
  const unit = quickUnitPrice(item, qSelVariant);
  document.getElementById('modal-root').innerHTML = `
    <div class="fixed inset-0 bg-black/70 z-[45] flex items-end sm:items-center justify-center fade-in" onclick="if(event.target===this)closeQuick()">
      <div class="w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl p-4 pb-6 slide-up" style="background:rgba(15,23,42,.97);border:1px solid rgba(255,255,255,.09);border-bottom:none;box-shadow:0 -12px 40px rgba(0,0,0,.5);max-height:94vh;max-height:94dvh;overflow-y:auto" onclick="event.stopPropagation()">
        <div class="grabber mb-3" style="margin-bottom:.9rem"></div>
        <div class="flex items-center justify-between mb-4">
          <div class="flex items-center gap-1.5">
            <span class="icon-tile bg-blue-500/15 text-blue-400"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg></span>
            <h3 class="font-bold text-gray-100 text-sm">${T('quick.title')}</h3>
          </div>
          <button onclick="closeQuick()" class="w-9 h-9 rounded-xl btn-ghost flex items-center justify-center text-gray-400"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
        </div>
        <div class="flex gap-3 items-center">
          <div class="w-16 h-16 rounded-xl overflow-hidden bg-gray-800 flex items-center justify-center shrink-0 border border-white/10">${itemImage(item) ? '<img src="' + itemImage(item) + '" alt="" class="w-full h-full object-cover" />' : '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#475569" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><line x1="16.5" y1="9.4" x2="7.5" y2="4.21"/><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/></svg>'}</div>
          <div class="flex-1 min-w-0">
            <div class="font-bold text-gray-100 truncate">${esc(item.name)}</div>
            <div id="q-price" class="text-green-400 font-bold text-lg num">${peso(unit)}</div>
            <div class="text-[11px] ${stock <= (item.lowStock || 5) ? 'text-amber-400' : 'text-gray-500'}">${T('cat.in_stock', { n: stock })}</div>
          </div>
        </div>
        ${vs.length ? `<div class="mt-3">
          <div class="text-[10px] font-semibold uppercase tracking-wider text-gray-500 mb-1.5">Variant</div>
          <div class="flex flex-wrap gap-1.5" id="q-variants">
            ${vs.map(v => `<button type="button" onclick="pickQuickVariant(${jsArg(id)}, ${jsArg(v.name)})" data-vn="${escAttr(v.name)}" class="px-2.5 py-1.5 rounded-xl text-xs font-semibold ${qSelVariant === v.name ? 'bg-blue-600 text-white' : 'bg-white/5 border border-white/10 text-gray-300'}">${esc(v.name)}${Number(v.price) > 0 ? ' · ' + peso(v.price) : ''} (${v.stock ?? 0})</button>`).join('')}
          </div>
        </div>` : ''}
        <div class="flex items-center justify-between mt-5">
          <div class="flex items-center gap-1">
            <button onclick="quickStep(-1, ${id})" class="w-11 h-11 rounded-xl text-xl font-bold text-gray-100" style="background:rgba(30,41,59,.6);border:1px solid rgba(255,255,255,.09)">−</button>
            <span id="q-qty" class="w-10 text-center text-xl font-bold text-gray-100 num">${qStepQty}</span>
            <button onclick="quickStep(1, ${id})" class="w-11 h-11 rounded-xl text-xl font-bold text-gray-100" style="background:rgba(30,41,59,.6);border:1px solid rgba(255,255,255,.09)">+</button>
          </div>
          <div class="text-right">
            <div class="text-[11px] text-gray-500">${T('quick.subtotal')}</div>
            <div class="text-xl font-bold text-green-400 num" id="q-sub">${peso(unit * qStepQty)}</div>
          </div>
        </div>
        <div class="mt-3">
          <label class="text-[10px] font-semibold uppercase tracking-wider text-gray-500 block mb-1">${T('manual.qty')}</label>
          <input id="q-qty-name" type="text" maxlength="40" value="${escAttr(qStepQtyName)}" placeholder="${escAttr(T('manual.qty_ph'))}" oninput="quickQtyNameInput(this.value, ${id})" class="inp" style="height:2.4rem;font-size:.85rem" />
        </div>
        <div class="grid grid-cols-2 gap-2 mt-5">
          <button onclick="quickAdd(${id})" class="btn btn-primary btn-lg"><svg xmlns="http://www.w3.org/2000/svg" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"/></svg>${T('quick.add')}</button>
          <button onclick="quickSell(${id})" class="btn btn-success btn-lg"><svg xmlns="http://www.w3.org/2000/svg" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>${T('quick.sell_now')}</button>
        </div>
      </div>
    </div>`;
}
function pickQuickVariant(id, name) {
  const item = itemById(id);
  if (!item) return;
  qSelVariant = name;
  const unit = quickUnitPrice(item, qSelVariant);
  const pEl = document.getElementById('q-price'); if (pEl) pEl.textContent = peso(unit);
  const sEl = document.getElementById('q-sub'); if (sEl) sEl.textContent = peso(unit * (qStepQty || 1));
  document.querySelectorAll('#q-variants button').forEach(btn => {
    const active = btn.getAttribute('data-vn') === name;
    btn.className = 'px-2.5 py-1.5 rounded-xl text-xs font-semibold ' + (active ? 'bg-blue-600 text-white' : 'bg-white/5 border border-white/10 text-gray-300');
  });
}
function quickQtyNameInput(val, id) {
  const item = itemById(id);
  const max = Math.max(1, (item && item.stock) || 0);
  const pq = parseQtyNameInput(val);
  qStepQty = Math.min(pq.qty, max);
  qStepQtyName = String(val == null ? '' : val).slice(0, 40);
  const unit = quickUnitPrice(item, qSelVariant);
  const q = document.getElementById('q-qty'); if (q) q.textContent = qStepQty;
  const s = document.getElementById('q-sub'); if (s) s.textContent = peso(unit * qStepQty);
}
function quickStep(delta, id) {
  const item = itemById(id);
  if (!item) return;
  const max = item.stock || 0;
  qStepQty = Math.max(1, Math.min(Math.round(((qStepQty || 1) + delta) * 1000) / 1000, Math.max(1, max)));
  qStepQtyName = stepQtyNameText(qStepQtyName, qStepQty);
  const unit = quickUnitPrice(item, qSelVariant);
  const q = document.getElementById('q-qty'); if (q) q.textContent = qStepQty;
  const qn = document.getElementById('q-qty-name'); if (qn) qn.value = qStepQtyName;
  const s = document.getElementById('q-sub'); if (s) s.textContent = peso(unit * qStepQty);
}
function closeQuick() { document.getElementById('modal-root').innerHTML = ''; qStepQty = 1; qStepQtyName = '1'; qSelVariant = null; }
function quickAdd(id) {
  const item = itemById(id);
  if (!item) return;
  if ((item.stock || 0) <= 0) { feelErr(); toast(T('sale.oos_item', { name: item.name }), 'err'); return; }
  if (cartAtStockCap(item.id)) { cartStockToast(item); return; }
  const qEl = document.getElementById('q-qty-name');
  const rawName = (qEl && qEl.value && String(qEl.value).trim()) ? qEl.value : (qStepQtyName || defaultQtyNameFor(item));
  const pq = parseQtyNameInput(rawName);
  const remaining = cartStockCap(item.id) - cartQtyOf(item.id);
  const qty = Math.max(0.001, Math.min(qStepQty || pq.qty || 1, remaining));
  const qName = pq.qtyName || defaultQtyNameFor(item);
  const vs = Array.isArray(item.variants) ? item.variants : [];
  const vn = qSelVariant || (vs.length ? vs[0].name : null);
  const unit = quickUnitPrice(item, vn);
  const existing = cart.find(c => c.invId === id && (c.variantName || null) === (vn || null));
  if (existing) {
    existing.qty = Math.round((existing.qty + qty) * 1000) / 1000;
    existing.qtyName = stepQtyNameText(existing.qtyName || qName, existing.qty);
  } else {
    cartAdd({ invId: id, name: item.name, qty, qtyName: qName, price: unit, variantName: vn });
  }
  closeQuick();
  updateCartUI();
  toast(T('quick.added_cart', { name: item.name + (vn ? ' (' + vn + ')' : ''), qty: existing ? existing.qty : qName }), 'ok');
}
async function quickSell(id) {
  const item = itemById(id);
  if (!item) return;
  const stock = item.stock || 0;
  if (stock <= 0) return toast(T('home.out'), 'err');
  const qEl = document.getElementById('q-qty-name');
  const rawName = (qEl && qEl.value && String(qEl.value).trim()) ? qEl.value : (qStepQtyName || defaultQtyNameFor(item));
  const pq = parseQtyNameInput(rawName);
  const qty = Math.max(0.001, Math.min(qStepQty || pq.qty || 1, stock));
  const qName = pq.qtyName || defaultQtyNameFor(item);
  if (!takeSubmitLock('quick')) return;
  try {
    const vs = (item.variants || []);
    const vn = qSelVariant || (vs.length ? vs[0].name : null);
    const unit = quickUnitPrice(item, vn);
    const r = await apiPost('/api/sales', {
      clientId: null, items: [{ name: qName, qtyName: qName, description: item.name, qty,
        unitCost: unit, intRate: 0, invId: id,
        variantName: vn }],
      paymentMethod: 'Cash', discount: 0
    });
    closeQuick();
    if (r.queued) toast(T('sale.queued'), 'ok');
    else { feelSale(); toast(T('sale.saved_ok', { inv: r.invoiceNo }), 'ok'); }
    await refreshAll();
  } catch (e) { feelErr(); toast(T('sale.fail_generic', { msg: e.message }), 'err'); }
  finally { releaseSubmitLock('quick'); }
}
