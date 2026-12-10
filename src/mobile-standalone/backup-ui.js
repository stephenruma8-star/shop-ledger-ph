// ---------- STANDALONE BACKUP UI ----------
// Full-ledger export/import for the independent phone app. Export writes a
// JSON file into Documents (shareable to Drive); import reads a picked file.
// Password is optional on export; import of an encrypted file needs it.
// Standalone bundle only.
let backupImportArmed = false;
let dbEncryptArmed = false;
function _dbIsEncrypted() {
  try {
    return localStorage.getItem('slpDbEncrypted') === '1' || !!localStorage.getItem('slpDbPassphrase');
  } catch (e) { return false; }
}
async function _readAutoBackupPass() {
  try {
    if (typeof slpKeystoreGet === 'function') {
      const ks = await slpKeystoreGet('slpAutoBackupPass');
      if (ks && ks.found && ks.value) return ks.value;
    }
    return localStorage.getItem('slpAutoBackupPass') || '';
  } catch (e) { return ''; }
}
async function _saveAutoBackupPass(pw) {
  try {
    if (!pw) {
      if (typeof slpKeystoreRemove === 'function') await slpKeystoreRemove('slpAutoBackupPass');
      localStorage.removeItem('slpAutoBackupPass');
      localStorage.removeItem('slpAutoBackupProtected');
      return;
    }
    if (typeof slpKeystoreSet === 'function' && await slpKeystoreSet('slpAutoBackupPass', pw)) {
      localStorage.removeItem('slpAutoBackupPass');
    } else {
      localStorage.setItem('slpAutoBackupPass', pw);
    }
    localStorage.setItem('slpAutoBackupProtected', '1');
  } catch (e) {}
}
async function buildSafetyBackupEnvelope(backup, autoTag, explicitPass) {
  const pw = explicitPass || await _readAutoBackupPass();
  if (pw) {
    const env = await backupEncrypt(JSON.stringify(backup), pw);
    return Object.assign(env, { auto: autoTag || 'safety' });
  }
  return { app: 'shop-ledger-standalone-backup', v: 1, enc: 'none', auto: autoTag || 'safety', data: backup };
}
function _newDbPass() {
  try {
    const a = new Uint8Array(32);
    window.crypto.getRandomValues(a);
    let s = '';
    for (let i = 0; i < a.length; i++) s += ('0' + a[i].toString(16)).slice(-2);
    return s;
  } catch (e) { return 'k' + Date.now() + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2); }
}
function _countRows(backup) {
  const out = {};
  const tables = (backup && backup.tables) || {};
  for (const k of Object.keys(tables).sort()) out[k] = Array.isArray(tables[k]) ? tables[k].length : 0;
  return out;
}
function updateBackupRow() {
  const box = document.getElementById('backup-row');
  if (!box) return;
  let last = '', autoEnc = false;
  try {
    last = localStorage.getItem('slpLastBackup') || '';
    autoEnc = localStorage.getItem('slpAutoBackupProtected') === '1';
  } catch (e) {}
  const enc = _dbIsEncrypted();
  box.innerHTML = `
    <p class="text-[11px] text-gray-500 mb-2">Full ledger copy — the only way back after losing this phone.${last ? ' Last: ' + esc(String(last).slice(0, 16).replace('T', ' ')) : ''}</p>
    <input id="bk-pass" type="password" inputmode="numeric" autocomplete="off" maxlength="32" placeholder="Backup password (optional but safer)" class="inp mb-2" />
    <label class="flex items-center gap-2 text-[11px] text-gray-400 mb-2 cursor-pointer">
      <input id="bk-remember-safety" type="checkbox" ${autoEnc ? 'checked' : ''} class="switch" />
      <span>Protect automatic pre-update safety backups with this password</span>
    </label>
    <button onclick="exportBackup()" class="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-500 mb-3">${icon('download', 14)} Export backup</button>
    <div class="border-t border-white/10 pt-3">
      <p class="text-[11px] text-gray-500 mb-2">Restore replaces EVERYTHING on this phone. Pick a backup file first.</p>
      <input id="bk-file" type="file" accept=".json,application/json" class="text-[11px] text-gray-400 mb-2 w-full" />
      <input id="bk-pass2" type="password" inputmode="numeric" autocomplete="off" maxlength="32" placeholder="Backup password (if set)" class="inp mb-2" />
      <button onclick="importBackup()" class="w-full py-2.5 rounded-xl bg-white/5 border border-white/10 text-gray-200 text-sm font-semibold">${icon('upload', 14)} Restore from file</button>
    </div>
    <div class="border-t border-white/10 pt-3 mt-3">
      ${enc
        ? `<p class="text-[11px] text-green-400 flex items-center gap-1.5">${icon('lock', 13)} This ledger is encrypted in device Keystore.</p>`
        : `<p class="text-[11px] text-gray-500 mb-2">Encrypt the ledger stored on this phone (recommended if the phone could be lost). Enter a backup password above to also encrypt the safety copy.</p>
           <button onclick="encryptStandaloneDb()" class="w-full py-2.5 rounded-xl bg-white/5 border border-white/10 text-gray-200 text-sm font-semibold">${icon('lock', 14)} Encrypt this ledger</button>`}
    </div>`;
}
// Owner-only, explicit, fail-safe: back up, recreate the database encrypted,
// re-import, verify row counts, and roll back to plaintext on ANY failure.
async function encryptStandaloneDb() {
  if (phoneRole() === 'cashier') { toast(T('nav.owner_only'), 'err'); return; }
  const S = nativePlugin('CapacitorSQLite');
  if (!S || typeof S.createConnection !== 'function') { toast('Encryption needs the installed app (not the browser)', 'err'); return; }
  if (_dbIsEncrypted()) { toast('Already encrypted', 'info'); return; }
  if (!dbEncryptArmed) {
    dbEncryptArmed = true;
    toast('Tap again to encrypt the ledger (a safety backup is saved first)', 'info');
    setTimeout(() => { dbEncryptArmed = false; }, 6000);
    return;
  }
  dbEncryptArmed = false;
  if (!takeSubmitLock('dbenc')) return;
  const DBN = 'shopledger.db';
  let backup = null;
  try {
    const exp = await apiGet('/api/backup/export');
    backup = exp && exp.backup;
    if (!backup) throw new Error('could not read the ledger');
    // Best-effort safety copy alongside the user's backups (encrypted when a
    // backup password was provided or saved in device Keystore).
    try {
      const F = nativePlugin('Filesystem');
      const pw = ((document.getElementById('bk-pass') || {}).value || '');
      const env = await buildSafetyBackupEnvelope(backup, 'pre-encrypt', pw);
      if (F && typeof F.writeFile === 'function') {
        await F.writeFile({ path: 'ShopLedger/backups/pre-encrypt-' + Date.now() + '.json', data: JSON.stringify(env), directory: 'DOCUMENTS', encoding: 'utf8', recursive: true });
      }
    } catch (e) {}
    const key = _newDbPass();
    try { await S.closeConnection({ database: DBN, readonly: false }); } catch (e) {}
    await S.deleteDatabase({ database: DBN });
    await S.createConnection({ database: DBN, version: 1, encrypted: true, mode: 'secret', readonly: false });
    if (typeof S.setEncryptionSecret === 'function') await S.setEncryptionSecret({ database: DBN, passphrase: key });
    await S.open({ database: DBN, readonly: false });
    await initStore(_db());
    await apiPost('/api/backup/import', { backup });
    const after = await apiGet('/api/backup/export');
    if (JSON.stringify(_countRows(backup)) !== JSON.stringify(_countRows(after && after.backup))) {
      throw new Error('verification failed');
    }
    if (typeof slpSaveDbPassphrase === 'function') await slpSaveDbPassphrase(key);
    else { try { localStorage.setItem('slpDbPassphrase', key); localStorage.setItem('slpDbEncrypted', '1'); } catch (e) {} }
    feelOk();
    toast('Ledger encrypted', 'ok');
  } catch (e) {
    // Roll back to a working plaintext ledger.
    try {
      try { await S.closeConnection({ database: DBN, readonly: false }); } catch (e2) {}
      await S.deleteDatabase({ database: DBN });
      await S.createConnection({ database: DBN, version: 1, encrypted: false, mode: 'no-encryption', readonly: false });
      await S.open({ database: DBN, readonly: false });
      await initStore(_db());
      if (backup) await apiPost('/api/backup/import', { backup });
    } catch (e3) {}
    feelErr();
    toast('Encryption failed — the ledger was left unchanged', 'err');
  } finally { releaseSubmitLock('dbenc'); }
  updateBackupRow();
}
function _backupFileName() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return 'shop-ledger-backup-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + '.json';
}
async function exportBackup() {
  if (!takeSubmitLock('bkexp')) return;
  try {
    const pw = ((document.getElementById('bk-pass') || {}).value || '');
    const remEl = document.getElementById('bk-remember-safety');
    if (remEl && remEl.checked && pw) await _saveAutoBackupPass(pw);
    else if (remEl && !remEl.checked) await _saveAutoBackupPass('');
    const r = await apiGet('/api/backup/export');
    if (!r || !r.backup) throw new Error('empty backup');
    const envelope = pw ? await backupEncrypt(JSON.stringify(r.backup), pw)
      : { app: 'shop-ledger-standalone-backup', v: 1, enc: 'none', data: r.backup };
    const text = JSON.stringify(envelope);
    const name = _backupFileName();
    let uri = '';
    try {
      const F = nativePlugin('Filesystem');
      if (!F || typeof F.writeFile !== 'function') throw new Error('no fs');
      const w = await F.writeFile({ path: 'ShopLedger/backups/' + name, data: text, directory: 'DOCUMENTS', encoding: 'utf8', recursive: true });
      uri = (w && w.uri) || '';
    } catch (e) { toast('Could not save file: ' + (e && e.message), 'err'); return; }
    try { localStorage.setItem('slpLastBackup', new Date().toISOString()); } catch (e) {}
    updateBackupRow();
    feelOk();
    // Offer the share sheet (Drive, Bluetooth, messenger) with the file.
    try {
      const S = nativePlugin('Share');
      if (uri && S && typeof S.share === 'function') {
        await S.share({ title: 'Shop Ledger backup', text: 'Shop Ledger backup ' + name + (pw ? ' (password protected)' : ' (NOT password protected)'), files: [uri], dialogTitle: 'Save backup copy' });
        toast('Backup saved + shared', 'ok');
        return;
      }
    } catch (e) {}
    toast('Backup saved to Documents/ShopLedger/backups/' + name, 'ok');
  } catch (e) { feelErr(); toast('Export failed: ' + (e && e.message), 'err'); }
  finally { releaseSubmitLock('bkexp'); }
}
async function importBackup() {
  const inp = document.getElementById('bk-file');
  const file = inp && inp.files && inp.files[0];
  if (!file) { toast('Pick a backup file first', 'err'); return; }
  if ((file.size || 0) > 25 * 1024 * 1024) { toast('That file is too big to be a backup (max 25MB)', 'err'); return; }
  if (!backupImportArmed) {
    backupImportArmed = true;
    toast('Tap Restore again to REPLACE everything with this file', 'info');
    setTimeout(() => { backupImportArmed = false; }, 6000);
    return;
  }
  backupImportArmed = false;
  if (!takeSubmitLock('bkimp')) return;
  try {
    const text = await file.text();
    let obj;
    try { obj = JSON.parse(text); } catch (e) { throw new Error('Not a backup file'); }
    let inner;
    if (obj && obj.enc === 'none' && obj.data) inner = obj.data;
    else {
      const pw = ((document.getElementById('bk-pass2') || {}).value || '');
      inner = JSON.parse(await backupDecrypt(obj, pw));
    }
    const r = await apiPost('/api/backup/import', { backup: inner });
    const n = r && r.counts ? Object.values(r.counts).reduce((s, x) => s + (x || 0), 0) : 0;
    try { if (inp) inp.value = ''; } catch (e) {}
    feelSale();
    toast('Restored ' + n + ' records — verify your totals', 'ok');
    await refreshAll();
  } catch (e) { feelErr(); toast('Restore failed: ' + (e && e.message), 'err'); }
  finally { releaseSubmitLock('bkimp'); }
}
// Recovery restore when an encrypted ledger fails to unlock on boot: validates
// and decrypts the chosen backup BEFORE touching the existing database file.
async function recoverDbFromBackupFile() {
  const inp = document.getElementById('rec-file');
  const file = inp && inp.files && inp.files[0];
  const errEl = document.getElementById('rec-err');
  const fail = (msg) => {
    if (errEl) { errEl.textContent = msg; errEl.classList.remove('hidden'); }
    feelErr();
  };
  if (!file) { fail('Pick a backup .json file first'); return; }
  if ((file.size || 0) > 25 * 1024 * 1024) { fail('File is too big to be a backup (max 25MB)'); return; }
  if (!takeSubmitLock('dbrecov')) return;
  try {
    const text = await file.text();
    let obj;
    try { obj = JSON.parse(text); } catch (e) { throw new Error('Not a valid backup JSON file'); }
    let inner;
    if (obj && obj.enc === 'none' && obj.data) inner = obj.data;
    else if (obj && obj.enc) {
      const pw = ((document.getElementById('rec-pass') || {}).value || '');
      inner = JSON.parse(await backupDecrypt(obj, pw));
    } else if (obj && obj.app === 'shop-ledger-standalone' && obj.tables) {
      inner = obj;
    } else {
      throw new Error('Unrecognized backup format');
    }
    if (!inner || inner.app !== 'shop-ledger-standalone' || typeof inner.tables !== 'object') {
      throw new Error('Backup does not contain a Shop Ledger standalone database');
    }
    const S = nativePlugin('CapacitorSQLite');
    const DBN = 'shopledger.db';
    if (!S || typeof S.createConnection !== 'function') throw new Error('SQLite plugin missing');
    try { await S.closeConnection({ database: DBN, readonly: false }); } catch (e) {}
    await S.deleteDatabase({ database: DBN });
    const key = _newDbPass();
    let encrypted = false;
    try {
      await S.createConnection({ database: DBN, version: 1, encrypted: true, mode: 'secret', readonly: false });
      if (typeof S.setEncryptionSecret === 'function') await S.setEncryptionSecret({ database: DBN, passphrase: key });
      await S.open({ database: DBN, readonly: false });
      encrypted = true;
    } catch (e) {
      try { await S.closeConnection({ database: DBN, readonly: false }); } catch (e2) {}
      try { await S.deleteDatabase({ database: DBN }); } catch (e2) {}
      await S.createConnection({ database: DBN, version: 1, encrypted: false, mode: 'no-encryption', readonly: false });
      await S.open({ database: DBN, readonly: false });
    }
    if (encrypted && typeof slpSaveDbPassphrase === 'function') await slpSaveDbPassphrase(key);
    else { try { localStorage.removeItem('slpDbPassphrase'); localStorage.removeItem('slpDbEncrypted'); } catch (e) {} }
    try { await S.closeConnection({ database: DBN, readonly: false }); } catch (e) {}
    await initStore(await makeCapacitorDriver());
    await apiPost('/api/backup/import', { backup: inner });
    const ov = document.getElementById('db-recovery-overlay');
    if (ov) ov.remove();
    feelSale();
    toast('Ledger restored from backup', 'ok');
    await startStandalone();
  } catch (e) {
    fail((e && e.message) || 'Restore failed');
  } finally {
    releaseSubmitLock('dbrecov');
  }
}
