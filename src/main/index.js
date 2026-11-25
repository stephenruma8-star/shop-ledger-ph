const { app, BrowserWindow, ipcMain, dialog, Menu, Tray, nativeImage, shell } = require('electron');

// Shop networks often run a single flaky router DNS (ENOTFOUND bursts). Keep the
// system servers first, but add public fallbacks so one bad resolver can't wedge
// the updater, mailer, or SMS checks. Process-local only; no system settings touched.
try {
  const dns = require('dns');
  const current = dns.getServers().filter(s => s !== '127.0.0.1' && s !== '::1');
  const merged = [...current];
  for (const s of ['8.8.8.8', '1.1.1.1']) if (!merged.includes(s)) merged.push(s);
  if (merged.length > current.length) dns.setServers(merged);
} catch (e) { /* resolver left as-is */ }

// Single-instance lock â€” must run before anything else
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) { process.exit(0); }
const lockPath = require('path').join(require('os').tmpdir(), 'shop-ledger-ph.lock');
let lockFd = null;
try {
  lockFd = require('fs').openSync(lockPath, 'wx');
  require('fs').writeFileSync(lockFd, String(process.pid));
} catch (e) {
  // Lock file exists â€” check if the PID inside is still alive
  try {
    const oldPid = parseInt(require('fs').readFileSync(lockPath, 'utf8').trim(), 10);
    process.kill(oldPid, 0);
    process.exit(0); // PID still running
  } catch (e2) {
    // PID not running â€” stale lock, remove and retry
    try { require('fs').unlinkSync(lockPath); } catch(e3) {}
    try {
      lockFd = require('fs').openSync(lockPath, 'wx');
      require('fs').writeFileSync(lockFd, String(process.pid));
    } catch (e4) { process.exit(0); }
  }
}
process.on('exit', () => { if (lockFd !== null) { try { require('fs').closeSync(lockFd); } catch(e){} try { require('fs').unlinkSync(lockPath); } catch(e){} } });
process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));

let mainWindow, tray, udpBroadcast, wsServer;
app.on('second-instance', () => { if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.show(); mainWindow.focus(); } });

const _log = function(m) {
  try { require('fs').appendFileSync(require('path').join(require('os').tmpdir(),'slp-crash.log'), new Date().toISOString()+' '+m+'\n'); }catch(e){}
};
const logger = require('./logger.js');
const electronLog = require('electron-log/main');
try {
  electronLog.initialize({ spyRendererConsole: false });
  electronLog.transports.file.level = 'info';
  electronLog.transports.console.level = false;
  electronLog.catchErrors({ showDialog: false });
} catch (e) { logger.error('electron-log init failed: ' + e.message); }
try { logger.configure(app.getPath('userData')); } catch (e) {}
const origEmit = process.emit;
process.emit = function(ev, ...a) {
  if (ev === 'uncaughtException') {
    const msg = 'UNCAUGHT: '+(a[0]?.message||a[0])+'\n'+(a[0]?.stack||'');
    _log(msg);
    logger.error(msg);
    try { electronLog.error(msg); } catch (e) {}
    try { dialog.showErrorBox('Shop Ledger PH - Error', msg); } catch(e) {}
    return true;
  }
  return origEmit.apply(this, [ev, ...a]);
};
process.on('unhandledRejection', function(e) { const m = 'UNHANDLED REJECTION: '+(e?.message||e); _log(m); logger.error(m); try { electronLog.error(m); } catch (err) {} });
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const nodemailer = require('nodemailer');
const QRCode = require('qrcode');
const axios = require('axios');
const net = require('net');
const { startWsServer } = require('./wsServer.js');
const { createLanApiRouter } = require('./lanApi.js');
const { registerDbIpc, closeDb, init: sqliteInit, add: dbAddRow, put: dbPutRow, all: dbAllRows } = require('./db.js');
const { encryptData, decryptData } = require('./crypto.js');
const backupService = require('./backupService.js');
const updateDist = require('./updateDist.js');
const { getConfig } = require('./config.js');

let autoUpdater = null;
try { autoUpdater = require('electron-updater').autoUpdater; if (autoUpdater) autoUpdater.autoCheckUpdates = false; autoUpdater.autoDownload = false; } catch (e) { logger.error('autoUpdater not available: ' + e.message); }

let isQuitting = false;
const config = getConfig(app.getPath('userData'));
const LAN_PORT = config.LAN_PORT;
const UDP_PORT = config.UDP_PORT;
const WS_PORT = config.WS_PORT;
const APP_CONFIG_PATH = path.join(app.getPath('userData'), 'app-prefs.json');
function readAppPrefs() {
  try { return JSON.parse(fs.readFileSync(APP_CONFIG_PATH, 'utf8')); } catch (e) { return {}; }
}
const _savedToken = readAppPrefs().lanToken;
let _lanToken = _savedToken || crypto.randomBytes(24).toString('hex');
// Short-lived pairing codes (shipped as a loose module like the other main files;
// listed in electron.vite.config.mjs copyMainStatic).
const pairing = require('./pairing.js');
pairing.configure({ getToken: () => _lanToken, wsPort: WS_PORT });
pairing.restoreDevices(readAppPrefs().devices);
function saveDevices() {
  try { fs.writeFileSync(APP_CONFIG_PATH, JSON.stringify({ ...readAppPrefs(), devices: pairing.exportDevices() }, null, 2)); }
  catch (e) { logger.error('Failed to persist paired phones: ' + e.message); }
}
function mdnsHostname() {
  try {
    const h = String(os.hostname() || '').toLowerCase().replace(/[^a-z0-9-]/g, '').replace(/^-+|-+$/g, '');
    return h ? h + '.local' : null;
  } catch (e) { return null; }
}
if (!_savedToken) {
  try {
    const prefs = { ...readAppPrefs(), lanToken: _lanToken };
    fs.writeFileSync(APP_CONFIG_PATH, JSON.stringify(prefs, null, 2));
  } catch (e) { logger.error('Failed to persist LAN token: ' + e.message); }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1920, height: 1080, minWidth: 900, minHeight: 600,
    title: 'Shop Ledger PH',
    icon: path.join(__dirname, '../renderer/assets/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true
    }
  });
  if (process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL']);
  } else {
    mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  }
  mainWindow.webContents.session.setPermissionRequestHandler((webContents, permission, callback) => {
    if (permission === 'geolocation') { callback(true); }
    else { callback(false); }
  });
  mainWindow.setMenu(buildMenu());
  mainWindow.webContents.on('console-message', (details, levelArg, msgArg) => {
    const level = details && typeof details.level === 'string' ? details.level : levelArg;
    const message = details && typeof details.message === 'string' ? details.message : (msgArg || '');
    if (level === 'warning' || level === 'error' || level === 2 || level === 3) logger.warn('[renderer] ' + message);
    else logger.info('[renderer] ' + message);
  });
  mainWindow.on('close', (e) => {
    if (isQuitting) return;
    e.preventDefault();
    if (readAppPrefs().closeToTray) {
      mainWindow.hide();
      mainWindow.webContents.send('hidden-to-tray');
    } else {
      mainWindow.webContents.send('confirm-exit');
    }
  });
  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    setTimeout(() => checkForUpdates(true), 3000);
  });
}

function createTray() {
  try {
    const iconPath = path.join(__dirname, '../renderer/assets/icon.png');
    const trayIcon = fs.existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
    if (trayIcon.isEmpty()) return;
    tray = new Tray(trayIcon);
  tray.setToolTip('Shop Ledger PH');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Show App', click: () => mainWindow?.show() },
    { label: 'Backup', click: () => { if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.show(); mainWindow.webContents.send('shortcut', 'file-backup'); } }},
    { label: 'Email Backup', click: () => { if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.show(); mainWindow.webContents.send('shortcut', 'email-backup'); }}},
    { type: 'separator' },
    { label: `LAN: ${getLocalIP()}:${LAN_PORT}`, enabled: false },
    { label: 'Quit', click: () => { isQuitting = true; app.quit(); }}
  ]));
  tray.on('double-click', () => mainWindow?.show());
  } catch (e) { logger.error('Tray error: ' + e.message); }
}

function getLocalIP() {
  const candidates = [];
  for (const name of Object.keys(os.networkInterfaces())) {
    for (const iface of os.networkInterfaces()[name]) {
      if (iface.family !== 'IPv4' || iface.internal) continue;
      const [x, y] = iface.address.split('.').map(Number);
      if (x === 169 && y === 254) continue;
      if (x === 100 && y >= 64 && y <= 127) continue;
      candidates.push(iface.address);
    }
  }
  return candidates[0] || '127.0.0.1';
}

function getTailscaleIP() {
  for (const name of Object.keys(os.networkInterfaces())) {
    for (const iface of os.networkInterfaces()[name]) {
      if (iface.family !== 'IPv4' || iface.internal) continue;
      const [x, y] = iface.address.split('.').map(Number);
      if (x === 100 && y >= 64 && y <= 127) return iface.address;
    }
  }
  return null;
}

function ensureFirewallRules() {
  if (!app.isPackaged) return;
  const cp = require('child_process');
  for (const [name, port] of [['Shop Ledger PH LAN 3456', String(LAN_PORT)], ['Shop Ledger PH WS 3458', String(WS_PORT)]]) {
    let exists = false;
    try {
      const out = cp.execFileSync('netsh', ['advfirewall', 'firewall', 'show', 'rule', `name=${name}`], { encoding: 'utf8', timeout: 10000 });
      exists = out.includes(name);
    } catch (e) {}
    if (exists) continue;
    try {
      cp.execFileSync('netsh', ['advfirewall', 'firewall', 'add', 'rule', `name=${name}`, 'dir=in', 'action=allow', 'protocol=TCP', `localport=${port}`, 'profile=any'], { encoding: 'utf8', timeout: 10000, stdio: 'ignore' });
      logger.info('Firewall rule added: ' + name);
    } catch (e) { logger.error('Firewall rule add failed: ' + e.message); }
  }
}

// Resilient downloads: a user-initiated download killed by flaky connectivity is
// retried with backoff instead of failing outright. Only download-phase errors
// retry; update-check errors surface immediately. Attempts are reported through
// the existing update-progress channel with a retrying flag.
const DL_MAX_ATTEMPTS = 3;
const DL_RETRY_MS = [5000, 15000, 30000];
let _dlState = { active: false, attempts: 0 };
function sendDlProgress(extra) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('update-progress', Object.assign({
    percent: 0, bytesPerSecond: 0, transferred: 0, total: 0
  }, extra || {}));
}
function tryDownload() {
  _dlState.attempts++;
  try { autoUpdater.downloadUpdate(); }
  catch (err) { onDownloadError(err); }
}
function onDownloadError(err) {
  const msg = (err && err.message) || err;
  logger.error('Download error (attempt ' + _dlState.attempts + '): ' + msg);
  if (_dlState.active && isUpdateNetError(err) && _dlState.attempts < DL_MAX_ATTEMPTS) {
    const wait = DL_RETRY_MS[_dlState.attempts - 1] || 30000;
    logger.info('Download retry ' + (_dlState.attempts + 1) + '/' + DL_MAX_ATTEMPTS + ' in ' + (wait / 1000) + 's');
    sendDlProgress({ retrying: true, attempt: _dlState.attempts + 1, maxAttempts: DL_MAX_ATTEMPTS });
    setTimeout(() => { if (_dlState.active) tryDownload(); }, wait);
    return;
  }
  _dlState.active = false;
  mainWindow?.isDestroyed() || mainWindow?.webContents.send('update-error', isUpdateNetError(err) ? NET_MSG : ('Download failed: ' + (msg || 'unknown error')));
}
function setupAutoUpdater() {
  ipcMain.handle('download-update', () => {
    if (!autoUpdater) {
      mainWindow?.isDestroyed() || mainWindow?.webContents.send('update-error', 'Auto-updater not available');
      return { success: false, error: 'Auto-updater not available' };
    }
    if (_dlState.active) return { success: false, error: 'Download already in progress' };
    _dlState = { active: true, attempts: 0 };
    tryDownload();
    return { success: true };
  });
  ipcMain.handle('install-update', () => { if (autoUpdater) { isQuitting = true; autoUpdater.quitAndInstall(); } });
  ipcMain.handle('install-lan-update', async (event, { host, port, version }) => {
    try {
      if (!autoUpdater || !app.isPackaged) return { success: false, error: 'Auto-update is only available in the installed app.' };
      if (!host) return { success: false, error: 'No host given' };
      const axios = require('axios');
      const base = `http://${host}:${port || LAN_PORT}/update-dist`;
      const { data } = await axios.get(base + '/lan-latest.yml', { timeout: 15000, responseType: 'text' });
      const m = String(data || '').match(/^version:\s*(.+)$/m);
      const remote = m ? m[1].trim().replace(/^'|'$/g, '') : null;
      if (!remote) return { success: false, error: 'Bad update metadata from host' };
      if (version && remote !== String(version)) return { success: false, error: 'Host version changed, try again' };
      if (updateDist.cmpVersions(remote, app.getVersion()) <= 0) return { success: false, error: 'Already up to date' };
      autoUpdater.setFeedURL({ provider: 'generic', url: base });
      _feedIsLan = true;
      checkForUpdates(false);
      return { success: true, version: remote };
    } catch (err) {
      setGithubFeed();
      return { success: false, error: err.message };
    }
  });
  ipcMain.handle('check-update', () => {
    if (!autoUpdater || !app.isPackaged) {
      return { success: false, error: 'Auto-update is only available in the installed app. Run the new installer instead.' };
    }
    checkForUpdates(false);
    return { success: true };
  });
  if (!autoUpdater || !app.isPackaged) return;
  autoUpdater.autoDownload = false;
  autoUpdater.on('update-available', (info) => {
    mainWindow?.isDestroyed() || mainWindow?.webContents.send('update-available', info);
  });
  autoUpdater.on('update-not-available', () => {
    if (_feedIsLan) setGithubFeed();
    mainWindow?.isDestroyed() || mainWindow?.webContents.send('update-not-available');
  });
  autoUpdater.on('update-downloaded', (info) => {
    _dlState.active = false;
    if (_feedIsLan) setGithubFeed();
    publishStagedUpdate(info);
    mainWindow?.isDestroyed() || mainWindow?.webContents.send('update-downloaded', info);
  });
  autoUpdater.on('download-progress', (p) => {
    if (mainWindow?.isDestroyed()) return;
    mainWindow.webContents.send('update-progress', {
      percent: Math.min(100, Math.max(0, Number(p && p.percent) || 0)),
      bytesPerSecond: (p && p.bytesPerSecond) || 0,
      transferred: (p && p.transferred) || 0,
      total: (p && p.total) || 0
    });
  });
  autoUpdater.on('error', (err) => {
    if (_dlState.active) { onDownloadError(err); return; }
    if (_feedIsLan) setGithubFeed();
    const msg = (err && err.message) || err;
    logger.error('Auto-update error: ' + msg);
    mainWindow?.isDestroyed() || mainWindow?.webContents.send('update-error', isUpdateNetError(err) ? NET_MSG : (msg || 'Update check failed'));
  });
}

// LAN update distribution: publish this PC's freshly downloaded update so peer
// PCs pull it over the shop network instead of GitHub. Staged paths come from
// electron-updater internals (guarded: absent API just means nothing to share).
function publishStagedUpdate(info) {
  try {
    const h = autoUpdater && autoUpdater.downloadedUpdateHelper;
    const staged = [];
    for (const p of [h && h.file, h && h.packageFile]) {
      if (typeof p === 'string' && p && !staged.includes(p)) {
        try { if (fs.existsSync(p)) staged.push(p); } catch (e) {}
      }
    }
    if (!staged.length) { logger.info('update-dist: no staged files to publish'); return; }
    for (const p of [...staged]) {
      try { if (fs.existsSync(p + '.blockmap')) staged.push(p + '.blockmap'); } catch (e) {}
    }
    const crypto = require('crypto');
    const version = (info && info.version) || app.getVersion();
    const known = {};
    for (const f of (info && Array.isArray(info.files)) ? info.files : []) {
      if (f && (f.url || f.path)) known[f.url || f.path] = f;
    }
    const files = staged.map(p => {
      const name = path.basename(p);
      const k = known[name] || {};
      let sha512 = k.sha512 || '';
      let size = k.size || 0;
      if (!sha512) {
        try { sha512 = crypto.createHash('sha512').update(fs.readFileSync(p)).digest('base64'); } catch (e) {}
      }
      if (!size) {
        try { size = fs.statSync(p).size; } catch (e) {}
      }
      return { url: name, sha512, size };
    });
    const first = files[0] || {};
    const r = updateDist.publishDist(app.getPath('userData'), version,
      staged.map(p => ({ src: p, name: path.basename(p) })),
      {
        version,
        files,
        path: (info && info.path) || first.url || '',
        sha512: (info && info.sha512) || first.sha512 || '',
        releaseDate: (info && info.releaseDate) || new Date().toISOString()
      }, logger);
    logger.info('update-dist publish: ' + (r.ok ? r.files.join(',') : r.error));
  } catch (e) { logger.error('update-dist publish failed: ' + e.message); }
}

// Peer-side LAN install: point the updater at a host PC's dist dir, check, and
// let the normal download/install flow take over. Feed always restored after.
let _feedIsLan = false;
function setGithubFeed() {
  try { autoUpdater.setFeedURL({ provider: 'github', owner: 'stephenruma8-star', repo: 'shop-ledger-ph' }); }
  catch (e) { logger.error('feed restore failed: ' + e.message); }
  _feedIsLan = false;
}

// Connectivity failures (DNS, timeouts, no route) get plain language instead of
// socket internals, and never alarm the user from the automatic boot-time check.
const NET_MSG = 'No internet connection — check your connection and try again.';
function isUpdateNetError(err) {
  return /ENOTFOUND|ETIMEDOUT|ENETUNREACH|EAI_AGAIN|ECONNRESET|ERR_NAME_NOT_RESOLVED|ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|ENETDOWN|EHOSTUNREACH/i.test(String((err && err.message) || err || ''));
}

function checkForUpdates(silentNet = false) {
  if (!autoUpdater) {
    mainWindow?.isDestroyed() || mainWindow?.webContents.send('update-error', 'Auto-updater not available');
    return;
  }
  if (!app.isPackaged) {
    mainWindow?.isDestroyed() || mainWindow?.webContents.send('update-not-available');
    return;
  }
  const CHECK_RETRIES = 3;
  const CHECK_WAIT_MS = [4000, 12000, 30000];
  // Let electron-updater talk to GitHub directly. It reads the releases Atom feed
  // and the /releases/latest redirect, which are NOT subject to the API's
  // unauthenticated rate limit. (A manual api.github.com pre-check used to gate
  // this; on a 403 rate-limit response it skipped the real check and reported
  // "You are up to date" even when a newer version existed.)
  // DNS blips on shop networks often clear within seconds: retry network failures
  // a few times before admitting defeat. Non-network outcomes settle immediately.
  function attemptCheck(n) {
    autoUpdater.checkForUpdates().catch((err) => {
      logger.error('Auto-update check failed (attempt ' + n + '): ' + err.message);
      if (isUpdateNetError(err) && n < CHECK_RETRIES) {
        setTimeout(() => attemptCheck(n + 1), CHECK_WAIT_MS[n - 1] || 30000);
        return;
      }
      if (silentNet && isUpdateNetError(err)) return;
      mainWindow?.isDestroyed() || mainWindow?.webContents.send('update-error', isUpdateNetError(err) ? NET_MSG : 'Update check failed: ' + err.message);
    });
  }
  attemptCheck(1);
}

let bonjourSvc = null;
function startMdns() {
  try {
    if (bonjourSvc) return;
    const { Bonjour } = require('bonjour-service');
    bonjourSvc = new Bonjour();
    bonjourSvc.publish({ name: 'Shop Ledger PH', type: 'http', port: LAN_PORT, txt: { app: 'shop-ledger-ph', v: app.getVersion() } });
    logger.info('mDNS published: Shop Ledger PH._http._tcp on port ' + LAN_PORT);
  } catch (e) { logger.error('mDNS publish failed: ' + e.message); }
}
function stopMdns() {
  try { if (bonjourSvc && typeof bonjourSvc.unpublishAll === 'function') bonjourSvc.unpublishAll(); } catch (e) {}
  try { if (bonjourSvc && typeof bonjourSvc.destroy === 'function') bonjourSvc.destroy(); } catch (e) {}
  bonjourSvc = null;
}

function startLANServer() {
  const expressApp = express();
  expressApp.use(cors());
  expressApp.use(express.json({ limit: '16mb' }));
  expressApp.use((req, res, next) => {
    if (
      req.path === '/api/health' ||
      req.path === '/api/pair' ||
      req.path === '/api/claim' ||
      req.path.startsWith('/update-dist/') ||
      req.path === '/' ||
      req.path === '/manifest.webmanifest' ||
      req.path === '/mobile-sw.js' ||
      req.path.startsWith('/assets/')
    ) return next();
    const authHeader = req.headers.authorization;
    const token = req.headers['x-auth-token']
      || (authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null)
      || req.query.token;
    // Master house token (PC-to-PC sync, legacy links) or a per-device phone token.
    if (pairing.verifyToken(token).ok) return next();
    res.status(401).json({ error: 'Unauthorized' });
  });

  // Static phone shell with validator caching: phones revalidate with
  // If-None-Match and get 304s instead of re-downloading on every visit.
  function serveStatic(res, req, filePath, contentType) {
    try {
      const st = fs.statSync(filePath);
      const etag = '"' + st.size.toString(36) + '-' + Math.floor(st.mtimeMs / 1000).toString(36) + '"';
      res.set('ETag', etag);
      res.set('Cache-Control', 'public, max-age=60');
      if (req.headers['if-none-match'] === etag) return res.status(304).end();
      res.type(contentType).send(fs.readFileSync(filePath));
    } catch (e) { res.status(404).end(); }
  }

  expressApp.get('/', (req, res) => {
    serveStatic(res, req, path.join(__dirname, '../renderer/mobile.html'), 'html');
  });

  expressApp.get('/manifest.webmanifest', (req, res) => {
    serveStatic(res, req, path.join(__dirname, '../renderer/manifest.webmanifest'), 'application/manifest+json');
  });

  expressApp.get('/mobile-sw.js', (req, res) => {
    serveStatic(res, req, path.join(__dirname, '../renderer/mobile-sw.js'), 'application/javascript');
  });

  expressApp.get('/assets/:file', (req, res) => {
    const name = path.basename(req.params.file);
    if (!/^[a-zA-Z0-9._-]+$/.test(name)) return res.status(400).end();
    const p = path.join(__dirname, '../renderer/assets', name);
    if (!fs.existsSync(p)) return res.status(404).end();
    res.set('Cache-Control', 'public, max-age=3600');
    res.type(name.endsWith('.png') ? 'image/png' : name.endsWith('.css') ? 'text/css' : 'application/octet-stream').send(fs.readFileSync(p));
  });

  expressApp.use(createLanApiRouter({
    db: require('./db.js'),
    userDataPath: () => app.getPath('userData'),
    rendererReady: () => !!(mainWindow && !mainWindow.isDestroyed()),
    getRendererDump: () => mainWindow.webContents.executeJavaScript('window.__app.getDBDump()'),
    rendererExec: (js) => mainWindow.webContents.executeJavaScript(js),
    setSetting: (key, value) => setSetting(key, value),
    backupService,
    logger,
    notify: (info) => notifyDataChanged(info),
    getUpdateDistFile: (name) => updateDist.resolveDistFile(app.getPath('userData'), name),
    lanToken: _lanToken,
    maxRatePerMin: config.MAX_RATE_PER_MIN,
    redeemPairCode: (code, name) => pairing.redeemPairCode(code, name),
    redeemClaim: (claim, name) => pairing.redeemClaim(claim, name),
    verifyToken: (t) => pairing.verifyToken(t),
    printThermal: ({ host, port, lines }) => sendThermalLines(host, port, lines),
    sendRemindersNow: async () => {
      const out = await mainWindow.webContents.executeJavaScript('(async()=>{try{return JSON.stringify(await sendOverdueReminders());}catch(e){return JSON.stringify({sent:0,failed:0,total:0,error:e.message});}})()');
      try { return JSON.parse(out); } catch (e) { return { sent: 0, failed: 0, total: 0 }; }
    },
    onDevicesChanged: () => saveDevices(),
    wsPort: WS_PORT
  }));

  expressApp.get('/api/health', (req, res) => res.json({ status: 'ok' }));

  const https = require('https');
  const sslCertPath = path.join(app.getPath('userData'), 'ssl', 'cert.pem');
  const sslKeyPath = path.join(app.getPath('userData'), 'ssl', 'key.pem');
  let lanServer;
  let protocol = 'http';
  
  if (config.ENABLE_HTTPS && fs.existsSync(sslCertPath) && fs.existsSync(sslKeyPath)) {
    const options = { key: fs.readFileSync(sslKeyPath), cert: fs.readFileSync(sslCertPath) };
    lanServer = https.createServer(options, expressApp);
    protocol = 'https';
    logger.info('LAN server using HTTPS');
  } else {
    lanServer = require('http').createServer(expressApp);
    logger.info('LAN server using HTTP (no SSL certs found)');
  }
  
  try {
    lanServer.listen(LAN_PORT, '0.0.0.0', () => {
      const url = `${protocol}://${getLocalIP()}:${LAN_PORT}`;
      logger.info('LAN server at ' + url);
      startMdns();
    });
  } catch (e) { logger.error('LAN server error: ' + e.message); }
}

function startUDPBroadcast() {
  try {
    const dgram = require('dgram');
    udpBroadcast = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    udpBroadcast.on('message', (msg, rinfo) => {
      try {
        const pkt = JSON.parse(msg.toString());
        if (pkt.type === 'update-signal' && mainWindow && !mainWindow.isDestroyed()) {
          if (isSelfAddress(rinfo.address)) return;
          const sender = pkt.hostName || rinfo.address;
          mainWindow.webContents.send('lan-update-signal', { from: sender, version: pkt.version || '?', host: rinfo.address, hasDist: !!pkt.hasDist, distVersion: pkt.distVersion || null, distPort: pkt.distPort || null });
        }
      } catch (e) {}
    });
    udpBroadcast.bind(UDP_PORT, () => {
      udpBroadcast.setBroadcast(true);
    });
  } catch (e) { logger.error('UDP broadcast error: ' + e.message); }
}

function isSelfAddress(addr) {
  try {
    if (!addr) return false;
    if (addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1') return true;
    const fams = os.networkInterfaces();
    for (const name of Object.keys(fams)) {
      for (const iface of fams[name]) {
        if (iface.address === addr || addr === '::ffff:' + iface.address) return true;
      }
    }
  } catch (e) {}
  return false;
}

function broadcastUpdateSignal() {
  if (!udpBroadcast) return;
  try {
    let dist = null;
    try {
      const di = updateDist.distInfo(app.getPath('userData'));
      if (di.available) dist = { version: di.version, port: LAN_PORT };
    } catch (e) {}
    const msg = JSON.stringify({
      type: 'update-signal',
      version: app.getVersion(),
      hostName: os.hostname(),
      hasDist: !!dist,
      distVersion: dist ? dist.version : null,
      distPort: dist ? dist.port : null
    });
    udpBroadcast.send(msg, 0, msg.length, UDP_PORT, '255.255.255.255');
  } catch (e) { logger.error('broadcast error: ' + e.message); }
}

function notifyDataChanged(info) {
  if (wsServer) {
    try { wsServer.broadcast({ type: 'update', source: info?.source || 'app', kind: info?.kind || 'data' }); }
    catch (e) { logger.error('WS broadcast error: ' + e.message); }
    try { wsServer.sendNotification('data-changed', info || {}); }
    catch (e) { logger.error('WS notification error: ' + e.message); }
  }
  try {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('lan-data-refresh', info || {});
  } catch (e) {}
}

async function settingsFromDb() {
  const rows = await dbAllRows('settings') || [];
  const m = {};
  rows.forEach(r => { m[r.key] = r.value; });
  return m;
}

async function sqliteReady() {
  try {
    const s = await sqliteInit(app.getPath('userData'));
    return !!(s && s.ok);
  } catch (e) { return false; }
}

async function setSetting(key, value) {
  if (await sqliteReady()) {
    const rows = await dbAllRows('settings') || [];
    const existing = rows.find(r => r.key === key);
    if (existing) await dbPutRow('settings', { ...existing, value });
    else await dbAddRow('settings', { key, value });
    notifyDataChanged({ source: 'api', kind: 'settings' });
    return { success: true };
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    await mainWindow.webContents.executeJavaScript(`(async () => {
      const rows = await dbAll('settings');
      const ex = rows.find(r => r.key === ${JSON.stringify(key)});
      if (ex) { ex.value = ${JSON.stringify(value)}; await dbPut('settings', ex); }
      else { await dbAdd('settings', { key: ${JSON.stringify(key)}, value: ${JSON.stringify(value)} }); }
      return true;
    })()`);
    notifyDataChanged({ source: 'api', kind: 'settings' });
    return { success: true };
  }
  return { success: false, error: 'No storage available' };
}

async function serviceSettings() {
  if (await sqliteReady()) return settingsFromDb();
  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      const dump = await mainWindow.webContents.executeJavaScript('window.__app.getDBDump()');
      const m = {};
      (dump.settings || []).forEach(x => { m[x.key] = x.value; });
      return m;
    } catch (e) { return {}; }
  }
  return {};
}

function configureBackupService() {
  const userDataPath = app.getPath('userData');
  backupService.configure({
    userDataPath,
    backupsDir: path.join(userDataPath, 'backups'),
    getSettings: () => serviceSettings(),
    setSetting: (key, value) => setSetting(key, value),
    getRendererDump: () => mainWindow.webContents.executeJavaScript('window.__app.getDBDump()'),
    notify: (info) => notifyDataChanged(info),
    logger
  });
}

let cloudBackupTimer = null;

async function runCloudBackupCheck() {
  try {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const m = await serviceSettings();
    if (m.cloudBackupEnabled !== 'true') return;
    if (!m.cloudBackupFolder || !m.cloudBackupPassword) return;
    const todayStr = new Date().toISOString().split('T')[0];
    const last = m.lastCloudBackup || '';
    if (last === todayStr) return;
    const interval = m.cloudBackupInterval || 'daily';
    let due = false;
    if (interval === 'daily') due = true;
    else if (interval === 'weekly') due = Math.floor((new Date(todayStr) - new Date(last || '2000-01-01')) / 86400000) >= 7;
    else {
      const d = new Date(last || '2000-01-01');
      due = d.getMonth() !== new Date().getMonth() || d.getFullYear() !== new Date().getFullYear();
    }
    if (!due) return;
    await mainWindow.webContents.executeJavaScript('runCloudBackup()');
  } catch (e) { logger.error('cloud backup plan check failed: ' + e.message); }
}

ipcMain.handle('signal-lan-update', () => {
  broadcastUpdateSignal();
  notifyDataChanged({ source: 'app', kind: 'signal' });
  return { success: true };
});

ipcMain.handle('save-encrypted-backup', async (event, { data, password, filename }) => {
  try {
    const result = await dialog.showSaveDialog(mainWindow, {
      defaultPath: filename || `backup-encrypted-${Date.now()}.enc`,
      filters: [{ name: 'Encrypted Backup', extensions: ['enc'] }]
    });
    if (result.canceled) return { success: false };
    const encrypted = encryptData(JSON.stringify(data), password);
    fs.writeFileSync(result.filePath, JSON.stringify(encrypted));
    return { success: true, path: result.filePath };
  } catch (err) { return { success: false, error: err.message }; }
});

ipcMain.handle('load-encrypted-backup', async () => {
  try {
    const result = await dialog.showOpenDialog(mainWindow, {
      filters: [{ name: 'Encrypted Backup', extensions: ['enc'] }]
    });
    if (result.canceled) return { success: false };
    const content = fs.readFileSync(result.filePaths[0], 'utf8');
    return { success: true, data: JSON.parse(content) };
  } catch (err) { return { success: false, error: err.message }; }
});

ipcMain.handle('send-sms', async (event, { apiKey, number, message }) => {
  try {
    const response = await axios.post('https://semaphore.co/api/v4/messages', {
      apikey: apiKey, number: number, message: message
    });
    return { success: true, data: response.data };
  } catch (err) {
    return { success: false, error: err.response?.data?.error || err.message };
  }
});

ipcMain.handle('send-email-backup', async (event, { smtp, to, data, filename }) => {
  try {
    const transporter = nodemailer.createTransport({
      host: smtp.host, port: parseInt(smtp.port) || 587,
      auth: { user: smtp.user, pass: smtp.pass },
      disableFileAccess: true, disableUrlAccess: true
    });
    await transporter.sendMail({
      from: `"${smtp.fromName || 'Shop Ledger PH'}" <${smtp.user}>`,
      to, subject: `Shop Ledger PH Backup - ${new Date().toLocaleDateString()}`,
      text: 'Attached is your backup.',
      attachments: [{ filename: filename || `backup-${Date.now()}.json`, content: JSON.stringify(data, null, 2) }]
    });
    return { success: true };
  } catch (err) { return { success: false, error: err.message }; }
});

ipcMain.handle('save-backup-file', async (event, { data, filename }) => {
  try {
    const result = await dialog.showSaveDialog(mainWindow, {
      defaultPath: filename || `backup-${new Date().toISOString().split('T')[0]}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }]
    });
    if (result.canceled) return { success: false };
    fs.writeFileSync(result.filePath, JSON.stringify(data, null, 2));
    return { success: true, path: result.filePath };
  } catch (err) { return { success: false, error: err.message }; }
});

ipcMain.handle('decrypt-backup-data', async (event, { encrypted, password }) => {
  try {
    const decrypted = decryptData(encrypted, password);
    return { success: true, data: JSON.parse(decrypted.toString('utf8')) };
  } catch (err) { return { success: false, error: err.message }; }
});

ipcMain.handle('get-local-backups', () => backupService.listBackups());

ipcMain.handle('create-local-backup', async (event, { password }) => {
  try {
    const entry = await backupService.createBackup(password, false);
    return { success: entry.status === 'ok', backup: entry };
  } catch (err) { return { success: false, error: err.message }; }
});

ipcMain.handle('retry-local-backup', async (event, { name, password }) => {
  try {
    const entry = await backupService.retryBackup(name, password);
    return { success: entry.status === 'ok', backup: entry };
  } catch (err) { return { success: false, error: err.message }; }
});

ipcMain.handle('restore-local-backup', async (event, { name, password, skipChecksum }) => {
  try {
    return await backupService.restoreBackup(name, password, skipChecksum);
  } catch (err) { return { success: false, error: err.message }; }
});

ipcMain.handle('import-json-backup', async (event, { password }) => {
  try {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Import JSON Backup',
      filters: [{ name: 'Backup Files', extensions: ['json', 'enc', 'bak'] }, { name: 'All Files', extensions: ['*'] }]
    });
    if (result.canceled || !result.filePaths.length) return { success: false, canceled: true };
    return await backupService.importJsonBackup({ filePath: result.filePaths[0], password: password || '' });
  } catch (err) { return { success: false, error: err.message }; }
});

ipcMain.handle('run-db-health', async (event, { action }) => {
  try {
    return backupService.dbHealth(action || 'status');
  } catch (err) { return { success: false, error: err.message }; }
});

ipcMain.handle('verify-local-backup', async (event, { name }) => {
  try {
    return backupService.verifyBackup(name);
  } catch (err) { return { success: false, error: err.message }; }
});

ipcMain.handle('sync-saved-sqlite-backups', async () => {
  try {
    return await backupService.syncSavedSqliteBackups();
  } catch (err) { return { success: false, error: err.message }; }
});

ipcMain.handle('logs-info', async () => {
  return logger.getLogInfo();
});

ipcMain.handle('open-logs-folder', async () => {
  try {
    const info = logger.getLogInfo();
    if (!info.enabled || !info.dir) return { success: false, error: 'logger not configured' };
    await shell.openPath(info.dir);
    return { success: true };
  } catch (err) { return { success: false, error: err.message }; }
});

ipcMain.on('log-renderer', (event, payload) => {
  try {
    const level = (payload && ['log', 'info', 'warn', 'error'].includes(payload.level)) ? payload.level : 'info';
    const message = payload && payload.message ? String(payload.message) : '';
    logger[level === 'log' ? 'info' : level]('[renderer-ipc] ' + message);
    electronLog[level === 'log' ? 'info' : level]('[renderer] ' + message);
  } catch (err) { logger.error('log-renderer handler error: ' + err.message); }
});

async function runPlannedJobs() {
  runCloudBackupCheck();
  try { await backupService.planLocalSnapshot(); } catch (e) { logger.error('local snapshot plan failed: ' + e.message); }
  try { await backupService.runRetention(); } catch (e) { logger.error('retention sweep failed: ' + e.message); }
}

ipcMain.handle('plan-cloud-backups', async () => {
  if (!cloudBackupTimer) {
    cloudBackupTimer = setInterval(() => runPlannedJobs(), 3600000);
  }
  runPlannedJobs();
  return { success: true };
});

ipcMain.handle('load-backup-file', async () => {
  try {
    const result = await dialog.showOpenDialog(mainWindow, {
      filters: [{ name: 'JSON', extensions: ['json'] }]
    });
    if (result.canceled) return { success: false };
    const content = fs.readFileSync(result.filePaths[0], 'utf8');
    return { success: true, data: JSON.parse(content) };
  } catch (err) { return { success: false, error: err.message }; }
});

ipcMain.handle('generate-mobile-qr', async () => {
  const protocol = (config.ENABLE_HTTPS && fs.existsSync(path.join(app.getPath('userData'), 'ssl', 'cert.pem')) && fs.existsSync(path.join(app.getPath('userData'), 'ssl', 'key.pem'))) ? 'https' : 'http';
  // Single-use claim: the phone exchanges it for its own device token, so the
  // shared house token never travels in QR links anymore.
  const { claim } = pairing.createClaim();
  const url = `${protocol}://${getLocalIP()}:${LAN_PORT}?ws=${WS_PORT}&claim=${claim}`;
  const mdns = mdnsHostname();
  const mdnsUrl = mdns ? `${protocol}://${mdns}:${LAN_PORT}?ws=${WS_PORT}&claim=${claim}` : null;
  const qr = await QRCode.toDataURL(url, { width: 300 });
  const tsIp = getTailscaleIP();
  let tailscale = null;
  if (tsIp) {
    const tsUrl = `${protocol}://${tsIp}:${LAN_PORT}?ws=${WS_PORT}&claim=${claim}`;
    tailscale = { url: tsUrl, qr: await QRCode.toDataURL(tsUrl, { width: 300 }) };
  }
  return { url, qr, wsPort: WS_PORT, tailscale, mdnsUrl };
});

ipcMain.handle('create-pair-code', () => pairing.createPairCode());
ipcMain.handle('list-devices', () => { try { return { success: true, devices: pairing.listDevices() }; } catch (e) { return { success: false, error: e.message }; } });
ipcMain.handle('revoke-device', (event, { id }) => {
  try {
    const ok = pairing.revokeDeviceToken(id);
    if (ok) saveDevices();
    return { success: ok };
  } catch (e) { return { success: false, error: e.message }; }
});
ipcMain.handle('set-device-role', (event, { id, role }) => {
  try {
    const ok = pairing.setDeviceRole(id, role);
    if (ok) saveDevices();
    return { success: ok };
  } catch (e) { return { success: false, error: e.message }; }
});
// Update rollback: which staged versions are retained on disk (current +
// previous) so a broken update can be reinstalled manually.
ipcMain.handle('get-update-dist-info', () => {
  try { return { success: true, info: updateDist.distInfo(app.getPath('userData')) }; }
  catch (e) { return { success: false, error: e.message }; }
});
ipcMain.handle('open-update-dist-folder', async () => {
  try { await shell.openPath(updateDist.distRoot(app.getPath('userData'))); return { success: true }; }
  catch (e) { return { success: false, error: e.message }; }
});

// Rotates the LAN access token and clears every paired phone: connected phones
// get disconnected and old codes/claims stop working.
ipcMain.handle('rotate-lan-token', async () => {
  _lanToken = crypto.randomBytes(24).toString('hex');
  pairing.invalidate();
  pairing.clearDeviceTokens();
  try { fs.writeFileSync(APP_CONFIG_PATH, JSON.stringify({ ...readAppPrefs(), lanToken: _lanToken, devices: [] }, null, 2)); } catch (e) { logger.error('Failed to save rotated token: ' + e.message); }
  logger.info('LAN access token rotated');
  return { success: true, token: _lanToken };
});

// Renderer restore path: validated import of an already-parsed JSON dump (no file dialog).
ipcMain.handle('import-json-dump', async (event, { dump }) => {
  try { return await backupService.importJsonDump(dump || null); }
  catch (e) { return { success: false, error: e.message }; }
});

ipcMain.handle('get-app-preferences', () => readAppPrefs());

ipcMain.handle('get-app-version', () => { try { return app.getVersion(); } catch (e) { return ''; } });

ipcMain.handle('set-app-preferences', async (event, prefs) => {
  const next = { ...readAppPrefs(), ...(prefs || {}) };
  try { fs.writeFileSync(APP_CONFIG_PATH, JSON.stringify(next, null, 2)); } catch (e) { logger.error('Failed to save app prefs: ' + e.message); }
  if (typeof next.launchAtStartup === 'boolean') {
    try {
      app.setLoginItemSettings({ openAtLogin: next.launchAtStartup, path: process.execPath });
    } catch (e) { logger.error('setLoginItemSettings failed: ' + e.message); }
  }
  return next;
});

ipcMain.handle('save-logo', async (event, { dataUrl }) => {
  try {
    const logoPath = path.join(app.getPath('userData'), 'logo.png');
    const base64Data = dataUrl.replace(/^data:image\/\w+;base64,/, '');
    fs.writeFileSync(logoPath, Buffer.from(base64Data, 'base64'));
    return { success: true, path: logoPath };
  } catch (err) { return { success: false, error: err.message }; }
});

ipcMain.handle('get-logo', async () => {
  const logoPath = path.join(app.getPath('userData'), 'logo.png');
  if (fs.existsSync(logoPath)) {
    const data = fs.readFileSync(logoPath);
    return 'data:image/png;base64,' + data.toString('base64');
  }
  return null;
});

ipcMain.handle('select-folder', async () => {
  try {
    const result = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory'] });
    if (result.canceled) return { success: false };
    return { success: true, path: result.filePaths[0] };
  } catch (err) { return { success: false, error: err.message }; }
});

ipcMain.handle('open-external', async (event, url) => {
  try {
    const parsed = new URL(String(url));
    if (!['http:', 'https:', 'mailto:'].includes(parsed.protocol)) return { success: false, error: 'Blocked protocol' };
    await require('electron').shell.openExternal(parsed.href);
    return { success: true };
  } catch (err) { return { success: false, error: err.message }; }
});
ipcMain.handle('rebuild-app', async () => {
  try {
    // Developer-only tool (Settings → Rebuild). A packaged install has no npm and no
    // source tree, and shelling out on a renderer's say-so would be a renderer→shell
    // escape hatch, so refuse there instead of failing confusingly.
    if (app.isPackaged) return { success: false, error: 'Rebuild is only available when running from source (npm run dev).' };
    const { execSync } = require('child_process');
    const result = execSync('npm run build:win', { cwd: app.getAppPath(), timeout: 300000, windowsHide: true });
    return { success: true, output: result.toString().trim() };
  } catch (err) {
    return { success: false, error: err.message };
  }
});
ipcMain.on('exit-confirmed', () => { isQuitting = true; app.quit(); });
ipcMain.handle('save-encrypted-backup-to-path', async (event, { data, password, filename, folder }) => {
  try {
    // basename() so a caller-supplied filename can never traverse out of `folder`.
    const filePath = path.join(folder, path.basename(String(filename || 'backup-encrypted-' + Date.now() + '.enc')));
    const encrypted = encryptData(JSON.stringify(data), password);
    fs.writeFileSync(filePath, JSON.stringify(encrypted));
    return { success: true, path: filePath };
  } catch (err) { return { success: false, error: err.message }; }
});
ipcMain.handle('print-receipt', async (event, { html, width }) => {
  try {
    const printWin = new BrowserWindow({
      width: width || 380, height: 600, show: false, frame: false, webPreferences: { offscreen: true }
    });
    await printWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    await new Promise(r => setTimeout(r, 500));
    printWin.webContents.print({ silent: true, printBackground: true, margins: { marginType: 'none' } }, (success) => {
      if (!success) logger.error('Print failed for receipt');
      setTimeout(() => { try { printWin.close(); } catch(e) {} }, 1000);
    });
    return { success: true };
  } catch (err) { return { success: false, error: err.message }; }
});

ipcMain.on('print-statement', (e, html) => {
  try {
    const printWin = new BrowserWindow({
      show: false, width: 800, height: 1100, webPreferences: { offscreen: true }
    });
    printWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    printWin.webContents.on('did-finish-load', () => {
      printWin.webContents.print({ silent: false, printBackground: true }, (success) => {
        if (!success) logger.error('Print statement failed');
        setTimeout(() => { try { printWin.close(); } catch(e) {} }, 1000);
      });
    });
  } catch (err) { logger.error('Print statement error: ' + err.message); }
});

function buildEscPos(lines) {
  const parts = [Buffer.from([0x1b, 0x40])];
  const align = (a) => Buffer.from([0x1b, 0x61, a]);
  const bold = (on) => Buffer.from([0x1b, 0x45, on ? 1 : 0]);
  const mode = (on) => Buffer.from([0x1d, 0x21, on ? 0x11 : 0x00]);
  for (const ln of lines) {
    if (typeof ln === 'string') { parts.push(Buffer.from(ln + '\n', 'utf8')); continue; }
    if (ln.t === 'spacer') { parts.push(Buffer.from('\n', 'utf8')); continue; }
    if (ln.t === 'divider') {
      parts.push(Buffer.concat([align(0), Buffer.from((ln.text || '--------------------------------').slice(0, 48) + '\n', 'utf8')]));
      continue;
    }
    const text = String(ln.text == null ? '' : ln.text);
    let p = align(ln.t === 'center' ? 1 : ln.t === 'right' ? 2 : 0);
    if (ln.bold) p = Buffer.concat([p, bold(true)]);
    if (ln.size === 'double') p = Buffer.concat([p, mode(true)]);
    p = Buffer.concat([p, Buffer.from(text + '\n', 'utf8')]);
    if (ln.bold) p = Buffer.concat([p, bold(false)]);
    if (ln.size === 'double') p = Buffer.concat([p, mode(false)]);
    parts.push(p);
  }
  parts.push(Buffer.from([0x0a, 0x0a, 0x1d, 0x56, 0x00]));
  return Buffer.concat(parts);
}

function sendThermalLines(host, port, lines) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host, port: parseInt(port, 10) || 9100 }, () => {
      sock.write(buildEscPos(lines || []), () => {
        sock.end();
        setTimeout(() => resolve({ success: true }), 300);
      });
    });
    sock.on('error', (err) => resolve({ success: false, error: err.message }));
    sock.setTimeout(10000, () => { sock.destroy(); resolve({ success: false, error: 'Timed out connecting to printer' }); });
  });
}
ipcMain.handle('print-thermal', async (event, { host, port, lines }) => sendThermalLines(host, port, lines));

function buildMenu() {
  return Menu.buildFromTemplate([
    { label: 'File', submenu: [
      { label: 'New Sale', accelerator: 'F2', click: () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('shortcut', 'new-sale'); } },
      { label: 'Record Payment', accelerator: 'F3', click: () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('shortcut', 'new-payment'); } },
      { type: 'separator' },
      { label: 'Backup', click: () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('shortcut', 'file-backup'); } },
      { label: 'Email Backup', click: () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('shortcut', 'email-backup'); } },
      { type: 'separator' },
      { role: 'quit' }
    ]},
    { label: 'View', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { role: 'togglefullscreen' }] }
  ]);
}

app.whenReady().then(() => {
  try {
    registerDbIpc(ipcMain);
    configureBackupService();
    setupAutoUpdater();
    createWindow();
    createTray();
    ensureFirewallRules();
    startLANServer();
    startUDPBroadcast();
    runPlannedJobs();
    wsServer = startWsServer({
      port: WS_PORT,
      token: _lanToken,
      verify: (t) => pairing.verifyToken(t).ok,
      onMessage: (msg) => {
        if (msg.type === 'update') notifyDataChanged({ source: 'mobile', kind: 'data' });
      }
    });
  } catch (e) { logger.error('Startup error: ' + (e && e.message || e)); }
  logger.info('app ready - version ' + app.getVersion());
}).catch(e => { logger.error('whenReady failed: ' + (e && e.message || e)); });
app.on('before-quit', () => {
  isQuitting = true;
  // Page-level encryption needs no re-lock at quit: closing the connection leaves
  // the file ciphertext. WAL recovery on next boot makes an abrupt exit safe, so
  // the async maintenance calls are intentionally skipped here (they run every
  // 5 minutes via scheduleMaintenance instead).
  try { closeDb(); } catch (e) { logger.error('quit close failed: ' + e.message); }
  stopMdns();
  logger.info('app quitting');
});
app.on('window-all-closed', () => {
  stopMdns();
  if (udpBroadcast) try { udpBroadcast.close(); } catch(e) {}
  if (wsServer) try { wsServer.close(); } catch(e) {}
  if (process.platform !== 'darwin') app.quit();
});

app.on('render-process-gone', (event, webContents, details) => {
  const msg = 'Render process gone: ' + (details && details.reason || 'unknown') + (details && details.exitCode != null ? ' (exit ' + details.exitCode + ')' : '');
  logger.error(msg);
  try { electronLog.error(msg, details || {}); } catch (e) {}
});

app.on('child-process-gone', (event, details) => {
  const msg = 'Child process gone: ' + (details && details.type || 'unknown') + ' ' + (details && details.reason || '') + (details && details.exitCode != null ? ' (exit ' + details.exitCode + ')' : '');
  logger.error(msg);
  try { electronLog.error(msg, details || {}); } catch (e) {}
});

app.on('web-contents-created', (event, contents) => {
  contents.on('preload-error', (e, preloadPath, error) => {
    const msg = 'Preload error at ' + preloadPath + ': ' + (error && error.message || error);
    logger.error(msg);
    try { electronLog.error(msg); } catch (err) {}
  });
});
