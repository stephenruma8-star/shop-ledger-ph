// ---------- STANDALONE BOOT ----------
// No pairing, no WebSocket, no update checks: open the local database and
// go. PIN lock still guards the front door. Concatenated last.
async function startStandalone() {
  try {
    await initStore(await makeCapacitorDriver());
  } catch (e) {
    try { diagPush('store-init', String((e && e.message) || e)); } catch (_) {}
    const ls = document.getElementById('loading-screen');
    if (ls) ls.classList.add('hidden');
    renderDbRecoveryOverlay(e);
    return;
  }
  // Daily interest accrues like the desktop, before the first paint so the
  // numbers are already fresh. Silent, once per day max.
  try { await apiPost('/api/interest/apply', {}); } catch (e) {}
  await loadAll();
  applyRoleGating();
  applyBrand();
  wirePrinter();
  checkStockNotify();
  maybeAutoUpdateCheck();
  const ls = document.getElementById('loading-screen');
  if (ls) ls.classList.add('hidden');
  showView('home');
  updateWhatsNewBadges();
  watchPinActivity(); armAutoLock();
  setupNativeBack();
  try {
    const b = document.getElementById('offline-banner');
    if (b) b.style.display = 'none';
  } catch (e) {}
}
function setupNativeBack() {
  try {
    const App = nativePlugin('App');
    if (!App || typeof App.addListener !== 'function') return;
    App.addListener('backButton', () => {
      try {
        const sc = document.getElementById('scan-overlay');
        if (sc && sc.style.display !== 'none') { stopBarcodeScan(); return; }
        if (document.getElementById('pin-lock')) return; // locked stays locked
        // Detail sheets live in #modal-root, ABOVE the nav sheet. Peel them
        // first so back never skips a modal and jumps straight home.
        const mr = document.getElementById('modal-root');
        if (mr && mr.firstChild) { closeQuick(); return; }
        if (navModalOpen) { closeNavModal(); return; }
        if (typeof App.minimizeApp === 'function') App.minimizeApp();
      } catch (e) {}
    });
  } catch (e) {}
}
// Thermal printer: first-party ShopPrinter bridge (Wi-Fi TCP or Bluetooth SPP).
function wirePrinter() {
  try {
    const P = nativePlugin('ShopPrinter');
    if (!P || (typeof P.send !== 'function' && typeof P.sendBluetooth !== 'function')) return;
    setPrinterFn(async (lines, host, port, settings) => {
      const s = settings || (typeof data !== 'undefined' && data.settings) || {};
      const mode = s.thermalMode || (s.thermalBtAddr && !host ? 'bt' : 'wifi');
      if (mode === 'bt') {
        const addr = s.thermalBtAddr || '';
        if (!addr) return { success: false, error: 'Pick a Bluetooth printer in Shop Settings first' };
        if (typeof P.sendBluetooth !== 'function') return { success: false, error: 'Bluetooth printing requires an updated APK build' };
        try {
          await P.sendBluetooth({ address: addr, data: escposBytes(lines) });
          return { success: true };
        } catch (e) { return { success: false, error: (e && e.message) || 'Bluetooth print failed' }; }
      }
      if (!host) return { success: false, error: 'Set the Thermal Printer IP or pick a Bluetooth printer in Settings first' };
      try {
        await P.send({ host, port: parseInt(port, 10) || 9100, data: escposBytes(lines) });
        return { success: true };
      } catch (e) { return { success: false, error: (e && e.message) || 'Print failed' }; }
    });
  } catch (e) {}
}
function renderDbRecoveryOverlay(err) {
  try { if (typeof window !== 'undefined') window.__slpBootOk = true; } catch (e) {}
  try { const old = document.getElementById('db-recovery-overlay'); if (old) old.remove(); } catch (e) {}
  const msg = String((err && err.message) || err || 'Unknown error');
  document.body.insertAdjacentHTML('beforeend', `
    <div id="db-recovery-overlay" class="fixed inset-0 z-[70] flex items-center justify-center p-4" style="background:rgba(2,6,23,.96)">
      <div class="glass-card rounded-2xl p-5 w-full max-w-sm fade-in">
        <div class="flex items-center gap-2 text-amber-400 mb-2">${icon('alert', 20)}<h2 class="text-base font-bold text-gray-100">Ledger could not unlock</h2></div>
        <p class="text-xs text-gray-300 leading-relaxed mb-2">Your existing database was <strong>not deleted</strong>. Try reopening it, or restore from a saved Shop Ledger backup (.json).</p>
        <p class="text-[11px] font-mono text-red-300 bg-red-500/10 border border-red-500/20 rounded-xl p-2 mb-3 break-words">${esc(msg)}</p>
        <button onclick="retryDbOpen()" class="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold mb-3">Retry opening ledger</button>
        <div class="border-t border-white/10 pt-3">
          <p class="text-[11px] font-semibold uppercase tracking-wider text-gray-400 mb-1.5">Restore from backup file</p>
          <input id="rec-file" type="file" accept=".json,application/json" class="text-[11px] text-gray-300 mb-2 w-full" />
          <input id="rec-pass" type="password" autocomplete="off" placeholder="Backup password (if encrypted)" class="inp mb-2" />
          <p id="rec-err" class="hidden text-xs text-red-400 mb-2"></p>
          <button onclick="recoverDbFromBackupFile()" class="w-full py-2.5 rounded-xl bg-amber-600/20 border border-amber-500/40 text-amber-300 text-sm font-semibold">Replace damaged DB & Restore</button>
        </div>
      </div>
    </div>`);
}
async function retryDbOpen() {
  const ov = document.getElementById('db-recovery-overlay');
  if (ov) ov.remove();
  await startStandalone();
}
// pin.js calls startApp() after a boot-time unlock: same entry point.
function startApp() { return startStandalone(); }
// First run: no PIN means no gate at all, so setup is mandatory before the
// ledger opens. There is no reset path (no server to revoke against) — the
// screen says so, and backups are the way back.
async function renderFirstRunPin() {
  // A visible lock screen is a live app, not a failed boot.
  try { if (typeof window !== 'undefined') window.__slpBootOk = true; } catch (e) {}
  try { const ls = document.getElementById('loading-screen'); if (ls) ls.classList.add('hidden'); } catch (e) {}
  document.body.insertAdjacentHTML('beforeend', `
    <div id="pin-lock" class="fixed inset-0 z-[60] flex items-center justify-center" style="background:linear-gradient(135deg,#0f172a,#1e3a5f 55%,#1d4ed8);padding:1rem">
      <div class="glass-card rounded-2xl p-6 w-full max-w-xs text-center fade-in">
        <div class="text-lg font-bold text-gray-100 mb-1">${T('lock.setup_title')}</div>
        <p class="text-xs text-gray-400 mb-3">${T('lock.setup_sub')}</p>
        <input id="pin-setup-new" inputmode="numeric" autocomplete="off" maxlength="8" placeholder="${T('set.pin_new_ph')}" class="w-full text-center text-2xl font-mono font-bold tracking-[0.3em] px-3 py-2.5 rounded-xl bg-white/5 border border-white/10 text-gray-100 outline-none focus:border-blue-500 mb-2" />
        <input id="pin-setup-confirm" inputmode="numeric" autocomplete="off" maxlength="8" placeholder="${T('set.pin_confirm_ph')}" class="w-full text-center text-2xl font-mono font-bold tracking-[0.3em] px-3 py-2.5 rounded-xl bg-white/5 border border-white/10 text-gray-100 outline-none focus:border-blue-500 mb-2" />
        <p id="pin-setup-error" class="hidden text-xs text-red-400 mb-2"></p>
        <button onclick="saveFirstRunPin()" class="w-full py-3 rounded-xl bg-blue-600 text-white font-semibold hover:bg-blue-500">${T('lock.setup_btn')}</button>
        <p class="text-[11px] text-amber-400/90 mt-3">${T('lock.setup_noreset')}</p>
      </div>
    </div>`);
}
async function saveFirstRunPin() {
  const errEl = document.getElementById('pin-setup-error');
  const fail = (msg) => { if (errEl) { errEl.textContent = msg; errEl.classList.remove('hidden'); } feelErr(); };
  const a = ((document.getElementById('pin-setup-new') || {}).value || '').replace(/\D/g, '');
  const b = ((document.getElementById('pin-setup-confirm') || {}).value || '').replace(/\D/g, '');
  if (a.length < 4) { fail(T('pin.need4')); return; }
  if (a !== b) { fail(T('pin.mismatch')); return; }
  const h = typeof hashPin === 'function' ? await hashPin(a) : await sha256hex('slp-pin:' + a);
  if (!h) { fail(T('pin.save_fail')); return; }
  try { localStorage.setItem('slpPinHash', h); localStorage.setItem('slpStandaloneRole', 'owner'); } catch (e) { fail(T('pin.save_fail')); return; }
  pinSessionSet(true);
  try { const ov = document.getElementById('pin-lock'); if (ov) ov.remove(); } catch (e) {}
  feelOk();
  toast(T('pin.on'), 'ok');
  await startStandalone();
}
(async () => {
  // Preview harness (browser screenshots): the preview boot runs instead.
  if (typeof window !== 'undefined' && window.__SLP_PREVIEW__) return;
  try {
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations().catch(() => []);
      regs.forEach(r => { try { r.unregister(); } catch (e) {} });
    }
  } catch (e) {}
  applyDisplayPrefs();
  applyStaticLang();
  setupPullRefresh();
  setupDiagHook();
  if (!pinHashGet()) { renderFirstRunPin(); return; }
  if (pinHashGet() && !pinSessionOk()) { renderPinLock(true); return; }
  await startStandalone();
})();
