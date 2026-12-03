// ---------- CAPACITOR SQLITE DRIVER & KEYSTORE SECRETS ----------
// Driver for @capacitor-community/sqlite via the raw bridge (no bundler).
// Stores database passphrases and sensitive secrets in Android Keystore
// (via ShopPrinter AES-GCM bridge) when native, falling back to localStorage
// in web/smoke test environments.

async function slpKeystoreGet(key) {
  try {
    const P = nativePlugin('ShopPrinter');
    if (P && typeof P.getSecret === 'function') {
      const r = await P.getSecret({ key });
      return { native: true, found: !!(r && r.found), value: (r && r.value) || null };
    }
  } catch (e) {
    return { native: true, error: (e && e.message) || String(e), found: false, value: null };
  }
  return { native: false, found: false, value: null };
}

async function slpKeystoreSet(key, value) {
  try {
    const P = nativePlugin('ShopPrinter');
    if (P && typeof P.setSecret === 'function') {
      await P.setSecret({ key, value: String(value || '') });
      return true;
    }
  } catch (e) {
    return false;
  }
  return false;
}

async function slpKeystoreRemove(key) {
  try {
    const P = nativePlugin('ShopPrinter');
    if (P && typeof P.removeSecret === 'function') {
      await P.removeSecret({ key });
      return true;
    }
  } catch (e) {}
  return false;
}

async function slpReadDbPassphrase() {
  const KEY_NAME = 'slpDbPassphrase';
  const ks = await slpKeystoreGet(KEY_NAME);
  if (ks.error) {
    return { value: null, source: 'keystore-error', error: ks.error };
  }
  if (ks.found && ks.value) {
    try { localStorage.removeItem(KEY_NAME); } catch (e) {}
    try { localStorage.setItem('slpDbEncrypted', '1'); } catch (e) {}
    return { value: ks.value, source: 'keystore' };
  }
  let legacy = null;
  try { legacy = localStorage.getItem(KEY_NAME) || null; } catch (e) {}
  if (legacy) {
    if (ks.native && await slpKeystoreSet(KEY_NAME, legacy)) {
      const verify = await slpKeystoreGet(KEY_NAME);
      if (verify.found && verify.value === legacy) {
        try { localStorage.removeItem(KEY_NAME); } catch (e) {}
      }
    }
    try { localStorage.setItem('slpDbEncrypted', '1'); } catch (e) {}
    return { value: legacy, source: ks.native ? 'keystore' : 'local' };
  }
  return { value: null, source: 'none' };
}

async function slpSaveDbPassphrase(pass) {
  const KEY_NAME = 'slpDbPassphrase';
  const savedNative = await slpKeystoreSet(KEY_NAME, pass);
  if (savedNative) {
    try { localStorage.removeItem(KEY_NAME); } catch (e) {}
  } else {
    try { localStorage.setItem(KEY_NAME, pass); } catch (e) {}
  }
  try { localStorage.setItem('slpDbEncrypted', '1'); } catch (e) {}
}

async function makeCapacitorDriver() {
  const S = nativePlugin('CapacitorSQLite');
  if (!S || typeof S.createConnection !== 'function') throw new Error('SQLite plugin missing');
  const DBN = 'shopledger.db';
  const newPass = () => {
    try {
      const a = new Uint8Array(32);
      window.crypto.getRandomValues(a);
      let s = '';
      for (let i = 0; i < a.length; i++) s += ('0' + a[i].toString(16)).slice(-2);
      return s;
    } catch (e) { return 'k' + Date.now() + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2); }
  };
  const keyInfo = await slpReadDbPassphrase();
  if (keyInfo.source === 'keystore-error') {
    const err = new Error('Keystore unlock failed: ' + keyInfo.error);
    err.code = 'DB_KEY_FAILED';
    throw err;
  }
  const storedPass = keyInfo.value;
  const openPlain = async () => {
    await S.createConnection({ database: DBN, version: 1, encrypted: false, mode: 'no-encryption', readonly: false });
    await S.open({ database: DBN, readonly: false });
  };
  const openEnc = async (p) => {
    await S.createConnection({ database: DBN, version: 1, encrypted: true, mode: 'secret', readonly: false });
    if (typeof S.setEncryptionSecret === 'function') await S.setEncryptionSecret({ database: DBN, passphrase: p });
    await S.open({ database: DBN, readonly: false });
  };
  // Only used when creating a brand-new database that failed during initial setup.
  const resetBrandNewToPlain = async () => {
    try { await S.closeConnection({ database: DBN, readonly: false }); } catch (e) {}
    try { await S.deleteDatabase({ database: DBN }); } catch (e) {}
    await openPlain();
  };
  if (storedPass) {
    // NEVER wipe or reset an existing encrypted database on failure!
    // Surface an explicit recovery error so backups can still restore data.
    try {
      await openEnc(storedPass);
    } catch (e) {
      try { await S.closeConnection({ database: DBN, readonly: false }); } catch (e2) {}
      const err = new Error('Could not open encrypted ledger: ' + ((e && e.message) || e));
      err.code = 'DB_KEY_FAILED';
      throw err;
    }
  } else {
    let exists = true;
    try { const r = await S.isDatabase({ database: DBN }); exists = !!(r && r.result); } catch (e) { exists = true; }
    if (!exists) {
      const p = newPass();
      try {
        await openEnc(p);
        await slpSaveDbPassphrase(p);
      } catch (e) {
        await resetBrandNewToPlain();
      }
    } else {
      await openPlain();
    }
  }
  const norm = (p) => (p || []).map(v => (v === undefined ? null : v));
  const txKind = (sql) => {
    const s = String(sql || '').trim().replace(/;+\s*$/, '').toUpperCase();
    if (s === 'BEGIN' || s === 'BEGIN TRANSACTION') return 'begin';
    if (s === 'COMMIT' || s === 'END' || s === 'END TRANSACTION') return 'commit';
    if (s === 'ROLLBACK' || s === 'ROLLBACK TRANSACTION') return 'rollback';
    return '';
  };
  return {
    exec(sql) {
      const k = txKind(sql);
      if (k === 'begin') return S.beginTransaction({ database: DBN }).then(() => ({}));
      if (k === 'commit') return S.commitTransaction({ database: DBN }).then(() => ({}));
      if (k === 'rollback') return S.rollbackTransaction({ database: DBN }).then(() => ({}));
      return S.execute({ database: DBN, statements: sql, transaction: false, readonly: false, isSQL92: true }).then(() => ({}));
    },
    run(sql, params) {
      return S.run({ database: DBN, statement: sql, values: norm(params), transaction: false, readonly: false }).then(r => ({
        lastID: (r && r.changes && r.changes.lastId) || 0,
        changes: (r && r.changes && r.changes.changes) || 0
      }));
    },
    get(sql, params) {
      return S.query({ database: DBN, statement: sql, values: norm(params) }).then(r => ((r && r.values) || [])[0]);
    },
    all(sql, params) {
      return S.query({ database: DBN, statement: sql, values: norm(params) }).then(r => ((r && r.values) || []));
    },
    beginTransaction() { return S.beginTransaction({ database: DBN }).then(() => ({})); },
    commitTransaction() { return S.commitTransaction({ database: DBN }).then(() => ({})); },
    rollbackTransaction() { return S.rollbackTransaction({ database: DBN }).then(() => ({})); }
  };
}
