// ---------- SETTINGS ----------
async function renderSettings() {
  const v = document.getElementById('view');
  if (!data.settings || !Object.keys(data.settings).length) { v.innerHTML = skeleton(T('common.loading')); await loadAll(); }
  const s = data.settings || {};
  v.innerHTML = `
    <h2 class="card-title text-base mb-3 fade-in"><span class="icon-tile bg-gray-500/15 text-gray-300"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg></span>${T('view.settings.title')}</h2>
    <section class="glass-card rounded-2xl p-4 mb-3 fade-in">
      <div class="flex items-center gap-3">
        <div class="w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 text-white shadow-lg" style="background:linear-gradient(135deg,#2563eb,#1d4ed8)"><svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/></svg></div>
        <div class="min-w-0">
          <div class="font-bold text-gray-100 truncate">${esc(s.shopName || T('set.default_shop'))}</div>
          <div class="text-[11px] text-gray-500 truncate">${esc(s.shopAddress || T('set.default_addr'))}</div>
        </div>
      </div>
      <div class="grid grid-cols-1 gap-2 mt-3 text-sm">
        <div class="row py-1.5"><span class="text-gray-500 w-20 shrink-0">${T('set.shop_contact')}</span><span class="text-gray-200 truncate">${esc(s.shopContact || '—')}</span></div>
        <div class="row py-1.5"><span class="text-gray-500 w-20 shrink-0">${T('set.shop_currency')}</span><span class="text-gray-200">${esc(s.currency || '₱')} ${T('set.currency_ph')}</span></div>
      </div>
      ${phoneRole() === 'cashier' ? ((typeof IS_STANDALONE !== 'undefined' && IS_STANDALONE) ? `<button onclick="lockPhoneNow('Enter Owner PIN to switch')" class="btn btn-ghost btn-sm w-full mt-3">Switch to Owner (PIN)</button>` : '') : `<button onclick="renderShopEdit()" class="btn btn-ghost btn-sm w-full mt-3"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><path d="M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z"/></svg>${T('set.edit_shop')}</button>`}
    </section>
    <section class="glass-card rounded-2xl p-4 mb-3 fade-in">
      <h3 class="card-title mb-1 flex items-center gap-2"><span class="icon-tile bg-blue-500/15 text-blue-400"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg></span>${T('set.install_title')}</h3>
      <p id="install-hint" class="text-[11px] text-gray-500 mb-2">${T('set.install_hint')}</p>
      <button id="install-app-btn" onclick="installApp()" class="hidden w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-500 items-center justify-center gap-2"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>${T('set.install_btn')}</button>
    </section>
    <section class="glass-card rounded-2xl p-4 mb-3 fade-in">
      <h3 class="card-title mb-1 flex items-center gap-2"><span class="icon-tile bg-amber-500/15 text-amber-400"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg></span>${T('set.pin_title')}</h3>
      <p class="text-[11px] text-gray-500 mb-2">${T('set.pin_desc')}</p>
      <div id="pin-row"></div>
      <div id="bio-row"></div>
    </section>
    <section class="glass-card rounded-2xl p-4 mb-3 fade-in">
      <h3 class="card-title mb-1 flex items-center gap-2"><span class="icon-tile bg-indigo-500/15 text-indigo-400"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.2" y1="4.2" x2="5.6" y2="5.6"/><line x1="18.4" y1="18.4" x2="19.8" y2="19.8"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.2" y1="19.8" x2="5.6" y2="18.4"/><line x1="18.4" y1="5.6" x2="19.8" y2="4.2"/></svg></span>${T('set.display_title')}</h3>
      <p class="text-[11px] text-gray-500 mb-2">${T('set.display_desc')}</p>
      <div id="display-row"></div>
    </section>
    <section class="glass-card rounded-2xl p-4 mb-3 fade-in">
      <h3 class="card-title mb-1 flex items-center gap-2"><span class="icon-tile bg-sky-500/15 text-sky-400"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg></span>Weather location</h3>
      <p class="text-[11px] text-gray-500 mb-2">City for the home-screen weather.</p>
      <div id="weather-row"></div>
    </section>
    <div class="grid grid-cols-2 gap-2 mb-3 fade-in">
      ${phoneRole() === 'cashier' ? '' : `<button onclick="showView('audit')" class="btn btn-ghost"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>${T('set.audit_btn')}</button>`}
      <button onclick="showView('help')" class="btn btn-ghost"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>${T('set.help_btn')}</button>
    </div>
    <section class="glass-card rounded-2xl p-4 mb-3 fade-in">
      <h3 class="card-title mb-1 flex items-center gap-2"><span class="icon-tile bg-green-500/15 text-green-400"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg></span>${T('set.updates_title')}</h3>
      <div id="update-row"></div>
    </section>
    <section class="glass-card rounded-2xl p-4 mb-3 fade-in">
      <h3 class="card-title mb-1 flex items-center gap-2"><span class="icon-tile bg-amber-500/15 text-amber-400"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg></span>${T('wn.title')}<span id="wn-settings-badge" class="hidden ml-auto text-[9px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded bg-green-500/15 text-green-400">${T('wn.badge')}</span></h3>
      <p class="text-[11px] text-gray-500 mb-2">${T('wn.settings_desc')}</p>
      <button onclick="openWhatsNew()" class="btn btn-ghost w-full"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>${T('wn.open')}</button>
    </section>
    <section class="glass-card rounded-2xl p-4 mb-3 fade-in">
      <h3 class="card-title mb-1 flex items-center gap-2"><span class="icon-tile bg-purple-500/15 text-purple-400"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg></span>${T('diag.title')}</h3>
      <div id="diag-row"></div>
    </section>
    ${(typeof IS_STANDALONE !== 'undefined' && IS_STANDALONE) ? `<section class="glass-card rounded-2xl p-4 mb-3 fade-in">
      <h3 class="card-title mb-1 flex items-center gap-2"><span class="icon-tile bg-cyan-500/15 text-cyan-400"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/></svg></span>Backup</h3>
      <div id="backup-row"></div>
    </section>` : ''}
    <p class="text-center text-[11px] text-gray-500 fade-in">${T('set.store_note')}</p>`;
  updateInstallRow();
  updatePinRow();
  updateDisplayRow();
  updateUpdateRow();
  updateBioRow();
  updateDiagRow();
  if (typeof updateBackupRow === 'function') updateBackupRow();
  updateWeatherRow();
  updateWhatsNewBadges();
}
function renderShopEdit() {
  const s = data.settings || {};
  document.getElementById('modal-root').innerHTML = `
    <div class="fixed inset-0 bg-black/70 z-[45] flex items-end sm:items-center justify-center fade-in" onclick="if(event.target===this)closeQuick()">
      <div class="w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl p-4 pb-6 slide-up glass-card" style="max-height:94vh;max-height:94dvh;overflow-y:auto" onclick="event.stopPropagation()">
        <div class="grabber mb-3" style="margin-bottom:.9rem"></div>
        <div class="flex items-center justify-between gap-2 mb-3"><h3 class="font-bold text-gray-100 text-sm">${T('set.edit_shop')}</h3><button onclick="closeQuick()" aria-label="Close" class="w-9 h-9 rounded-xl btn-ghost flex items-center justify-center text-gray-400 shrink-0"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button></div>
        <div class="space-y-3">
          <div>
            <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">${T('set.shop_name')}</label>
            <input id="se-name" type="text" maxlength="80" value="${escAttr(s.shopName || '')}" class="inp" />
          </div>
          <div>
            <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">${T('set.shop_address')}</label>
            <input id="se-address" type="text" maxlength="200" value="${escAttr(s.shopAddress || '')}" class="inp" />
          </div>
          <div>
            <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">${T('set.shop_contact')}</label>
            <input id="se-contact" type="text" maxlength="40" value="${escAttr(s.shopContact || '')}" class="inp" />
          </div>
          <div>
            <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">${T('set.shop_receipt_footer')}</label>
            <input id="se-footer" type="text" maxlength="200" value="${escAttr(s.receiptFooter || '')}" class="inp" />
          </div>
          <div>
            <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">Receipt header (printed above shop name)</label>
            <input id="se-headertext" type="text" maxlength="200" value="${escAttr(s.receiptHeaderText || '')}" class="inp" />
          </div>
          <div>
            <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">${esc(T('set.cashier_name'))}</label>
            <input id="se-cashier" type="text" maxlength="60" placeholder="e.g. Maria (printed on receipts)" value="${escAttr(s.cashierName || '')}" class="inp" />
          </div>
          ${(typeof IS_STANDALONE !== 'undefined' && IS_STANDALONE) ? `
          <div class="grid grid-cols-2 gap-2.5">
            <div>
              <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">VAT % (0 = off)</label>
              <input id="se-vat" type="number" min="0" max="100" step="0.01" value="${escAttr(s.vatRate ?? 0)}" class="inp" />
            </div>
            <div>
              <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">Loyalty points per ₱1</label>
              <input id="se-ppp" type="number" min="0" step="0.01" value="${escAttr(s.pointsPerPeso ?? 1)}" class="inp" />
            </div>
          </div>
          <div>
            <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">${esc(T('set.printer_mode'))}</label>
            <select id="se-pmode" onchange="toggleShopPrinterMode(this.value)" class="inp">
              <option value="wifi" ${(s.thermalMode || 'wifi') !== 'bt' ? 'selected' : ''}>Wi-Fi / LAN (TCP 9100)</option>
              <option value="bt" ${s.thermalMode === 'bt' ? 'selected' : ''}>Bluetooth Thermal Printer</option>
            </select>
          </div>
          <div id="se-wifi-box" class="grid grid-cols-3 gap-2 ${s.thermalMode === 'bt' ? 'hidden' : ''}">
            <div class="col-span-2">
              <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">Printer IP (Wi-Fi)</label>
              <input id="se-thermal" type="text" maxlength="40" placeholder="192.168.1.50" value="${escAttr(s.thermalHost || '')}" class="inp" />
            </div>
            <div>
              <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">Port</label>
              <input id="se-thermalport" type="number" min="1" max="65535" value="${escAttr(s.thermalPort || '9100')}" class="inp" />
            </div>
          </div>
          <div id="se-bt-box" class="${s.thermalMode === 'bt' ? '' : 'hidden'}">
            <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">Bluetooth Printer</label>
            <div class="text-xs text-gray-300 mb-2" id="se-bt-chosen">${s.thermalBtAddr ? esc((s.thermalBtName || 'Printer') + ' (' + s.thermalBtAddr + ')') : 'None selected'}</div>
            <input id="se-bt-addr" type="hidden" value="${escAttr(s.thermalBtAddr || '')}" />
            <input id="se-bt-name" type="hidden" value="${escAttr(s.thermalBtName || '')}" />
            <button type="button" onclick="scanBtPrinters()" class="btn btn-ghost btn-sm w-full mb-2">${esc(T('set.scan_bt'))}</button>
            <div id="se-bt-list" class="space-y-1.5"></div>
          </div>` : ''}
          <button onclick="submitShopEdit()" class="btn btn-primary btn-lg"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><polyline points="20 6 9 17 4 12"/></svg>${T('set.save_shop')}</button>
          <button onclick="printTestReceipt()" class="btn btn-ghost btn-lg">${icon('printer', 14)} Test print</button>
        </div>
      </div>
    </div>`;
}
function toggleShopPrinterMode(mode) {
  const wb = document.getElementById('se-wifi-box');
  const bb = document.getElementById('se-bt-box');
  if (wb) wb.classList.toggle('hidden', mode === 'bt');
  if (bb) bb.classList.toggle('hidden', mode !== 'bt');
}
async function scanBtPrinters() {
  const listEl = document.getElementById('se-bt-list');
  const P = nativePlugin('ShopPrinter');
  if (!P || typeof P.listBluetoothPrinters !== 'function') {
    toast('Pair Bluetooth printer requires the Android APK', 'err');
    return;
  }
  if (listEl) listEl.innerHTML = '<div class="text-xs text-gray-400">Scanning paired Bluetooth devices…</div>';
  try {
    const r = await P.listBluetoothPrinters();
    const printers = (r && Array.isArray(r.printers)) ? r.printers : [];
    if (!printers.length) {
      if (listEl) listEl.innerHTML = '<div class="text-xs text-amber-400">No paired Bluetooth printers found. Pair your printer in Android Bluetooth Settings first.</div>';
      return;
    }
    if (listEl) listEl.innerHTML = printers.map(p => `<button type="button" onclick="pickBtPrinter(${jsArg(p.address)}, ${jsArg(p.name || p.address)})" class="w-full text-left px-3 py-2 rounded-xl bg-white/5 border border-white/10 hover:border-blue-400 text-xs text-gray-200 flex justify-between"><span>${esc(p.name || 'Printer')}</span><span class="text-gray-400 font-mono">${esc(p.address)}</span></button>`).join('');
  } catch (e) {
    if (listEl) listEl.innerHTML = `<div class="text-xs text-red-400">${esc((e && e.message) || 'Bluetooth scan failed')}</div>`;
  }
}
function pickBtPrinter(addr, name) {
  const aEl = document.getElementById('se-bt-addr');
  const nEl = document.getElementById('se-bt-name');
  const cEl = document.getElementById('se-bt-chosen');
  if (aEl) aEl.value = addr || '';
  if (nEl) nEl.value = name || '';
  if (cEl) cEl.textContent = (name || 'Printer') + ' (' + (addr || '') + ')';
  toast('Selected ' + (name || addr), 'ok');
}
async function submitShopEdit() {
  const vals = {
    shopName: ((document.getElementById('se-name') || {}).value || '').trim(),
    shopAddress: ((document.getElementById('se-address') || {}).value || '').trim(),
    shopContact: ((document.getElementById('se-contact') || {}).value || '').trim(),
    receiptFooter: ((document.getElementById('se-footer') || {}).value || '').trim(),
    receiptHeaderText: ((document.getElementById('se-headertext') || {}).value || '').trim().slice(0, 500),
    cashierName: ((document.getElementById('se-cashier') || {}).value || '').trim().slice(0, 60)
  };
  if (typeof IS_STANDALONE !== 'undefined' && IS_STANDALONE) {
    const pm = document.getElementById('se-pmode');
    if (pm) vals.thermalMode = pm.value === 'bt' ? 'bt' : 'wifi';
    const th = document.getElementById('se-thermal');
    if (th) vals.thermalHost = (th.value || '').trim().slice(0, 40);
    const tp = document.getElementById('se-thermalport');
    if (tp) vals.thermalPort = String(Math.min(65535, Math.max(1, parseInt(tp.value) || 9100)));
    const bta = document.getElementById('se-bt-addr');
    if (bta) vals.thermalBtAddr = (bta.value || '').trim().slice(0, 40);
    const btn = document.getElementById('se-bt-name');
    if (btn) vals.thermalBtName = (btn.value || '').trim().slice(0, 80);
    const vr = document.getElementById('se-vat');
    if (vr) vals.vatRate = String(Math.min(100, Math.max(0, parseFloat(vr.value) || 0)));
    const pp = document.getElementById('se-ppp');
    if (pp) vals.pointsPerPeso = String(Math.max(0, parseFloat(pp.value) || 0));
  }
  if (!vals.shopName) { toast(T('set.need_name'), 'err'); return; }
  if (!takeSubmitLock('shopedit')) return;
  try {
    for (const k of Object.keys(vals)) {
      await apiPost('/api/settings', { key: k, value: vals[k] }, 'PUT');
    }
    closeQuick();
    toast(T('set.shop_saved'), 'ok');
    await refreshAll();
  } catch (e) { toast(T('set.save_failed', { msg: e.message }), 'err'); }
  finally { releaseSubmitLock('shopedit'); }
}
// Print a short test receipt to the configured thermal printer, so the printer
// can be verified without doing a real sale. On a paired phone this uses the
// desktop's printer; on the standalone app it uses the phone's own printer.
async function printTestReceipt() {
  const s = data.settings || {};
  const modeLabel = s.thermalMode === 'bt'
    ? ('BT: ' + (s.thermalBtName || s.thermalBtAddr || 'Unset'))
    : ((s.thermalHost || '(desktop default)') + ':' + (s.thermalPort || '9100'));
  const lines = [
    { t: 'center', bold: true, size: 'double', text: s.shopName || 'Shop Ledger PH' },
    { t: 'center', text: 'TEST PRINT' },
    { t: 'divider' },
    { text: 'Date: ' + phoneToday() },
    { text: 'Printer: ' + modeLabel },
    ...(s.cashierName ? [{ text: 'Cashier: ' + s.cashierName }] : []),
    { t: 'divider' },
    { t: 'center', text: 'If you can read this, printing works.' },
    { t: 'spacer' },
    { t: 'spacer' }
  ];
  toast(T('sale.sending_print'), 'info');
  try {
    await apiPostRaw('/api/print-thermal', { lines });
    feelOk();
    toast(T('sale.printed_ok'), 'ok');
  } catch (e) {
    // Fall back to the OS printer chooser so this button never just errors.
    systemPrintHtml(printLinesHtml(lines, 'Test print'), 'Test print');
  }
}

