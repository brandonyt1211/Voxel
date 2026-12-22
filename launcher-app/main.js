// VOXEL Launcher (beta) · proceso principal de Electron
'use strict';
const { app, BrowserWindow, ipcMain, shell, safeStorage, Menu, session } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const core = require('./core');
const { Tunnel } = require('./tunnel');
const servers = require('./server');
const tunnel = new Tunnel();
let autoUpdater = null;
try { ({ autoUpdater } = require('electron-updater')); } catch (_) {}

const ORIGIN = core.ORIGIN;
const START = ORIGIN + '/beta/?desktop=1';
// Páginas donde se puede navegar dentro de la ventana (VOXEL y los inicios de sesión)
const NAV_OK = [new URL(ORIGIN).host, 'login.live.com', 'login.microsoftonline.com', 'account.live.com', 'discord.com', 'accounts.google.com'];
let win;

// ---------- Ajustes y token (el token se guarda cifrado con el sistema) ----------
const setFile = () => path.join(app.getPath('userData'), 'settings.json');
function readSettings() { try { return JSON.parse(fs.readFileSync(setFile(), 'utf8')); } catch (_) { return { closeOnPlay: false, connect: true, launcherPath: '' }; } }
function writeSettings(s) { fs.mkdirSync(path.dirname(setFile()), { recursive: true }); fs.writeFileSync(setFile(), JSON.stringify(s, null, 2)); }
function getToken() {
  const s = readSettings(); if (!s.tokenEnc) return '';
  try { const b = Buffer.from(s.tokenEnc, 'base64'); return safeStorage.isEncryptionAvailable() && s.tokenEncrypted ? safeStorage.decryptString(b) : b.toString('utf8'); } catch (_) { return ''; }
}
function setToken(t) {
  const s = readSettings(), enc = safeStorage.isEncryptionAvailable();
  s.tokenEnc = (enc ? safeStorage.encryptString(String(t)) : Buffer.from(String(t))).toString('base64'); s.tokenEncrypted = enc; writeSettings(s);
}

// ---------- Cuenta de Minecraft (Microsoft) para abrir el juego directo ----------
// Se guarda cifrada con el sistema; nunca pasa a la página.
const game = require('./game');
const mcFile = () => path.join(app.getPath('userData'), 'mc-account.bin');
function readMc() { try { const b = fs.readFileSync(mcFile()); return JSON.parse(safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(b) : b.toString('utf8')); } catch (_) { return null; } }
function writeMc(a) {
  if (!a) { fs.rmSync(mcFile(), { force: true }); return; }
  const t = JSON.stringify(a); fs.mkdirSync(path.dirname(mcFile()), { recursive: true });
  fs.writeFileSync(mcFile(), safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(t) : Buffer.from(t));
}
const mcPub = (a) => (a ? { name: a.name, uuid: a.uuid, expires: a.expires } : null);
async function api(p, body) {
  const r = await fetch(ORIGIN + '/api' + p, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + getToken() }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || 'Error ' + r.status); e.status = r.status; throw e; }
  return j;
}
const MCERR = { 'sin-minecraft': 'Esa cuenta de Microsoft no tiene Minecraft Java.', 'sin-xbox': 'Tu cuenta de Microsoft aún no tiene perfil de Xbox: créalo en xbox.com.', menor: 'Las cuentas de menores deben estar en una familia de Microsoft.', pais: 'Xbox Live no está disponible en tu país.', 'app-no-aprobada': 'Mojang aún no habilita VOXEL para tu cuenta.' };
async function freshMc() {
  let a = readMc();
  if (!a) { const e = new Error('Inicia sesión con tu cuenta de Minecraft para jugar.'); e.needLogin = true; throw e; }
  if (Date.now() > a.expires - 3600000) {
    try { a = (await api('/mc/refresh', { refresh: a.refresh })).account; writeMc(a); }
    catch (e) { if (e.status === 401) { writeMc(null); const x = new Error(e.message); x.needLogin = true; throw x; } throw e; }
  }
  return a;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1240, height: 780, minWidth: 940, minHeight: 620, frame: false, backgroundColor: '#0B0E0D', show: false,
    title: 'VOXEL Launcher', icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false }
  });
  Menu.setApplicationMenu(null);
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => {
    let host = ''; try { host = new URL(url).host; } catch (_) {}
    if (url.startsWith('file:') || NAV_OK.includes(host)) return;
    e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url);
  });
  // Si la ventana termina en la página principal de la web (por ejemplo tras iniciar sesión), vuelve al launcher
  win.webContents.on('did-navigate', (_e, url) => {
    try { const u = new URL(url); if (u.origin === new URL(ORIGIN).origin && !u.pathname.startsWith('/beta') && !u.pathname.startsWith('/api')) win.loadURL(ORIGIN + '/beta/?desktop=1'); } catch (_) {}
  });
  win.webContents.on('did-fail-load', (_e, code, _d, url, isMain) => { if (isMain && code !== -3) win.loadFile(path.join(__dirname, 'offline.html')); });
  // siempre la interfaz más nueva: sin copia guardada de la página
  session.defaultSession.clearCache().catch(() => {}).finally(() => win.loadURL(START + '&t=' + Date.now(), { extraHeaders: 'pragma: no-cache\n' }));
}

// Solo la página de VOXEL puede usar las funciones de la PC
function fromVoxel(e) {
  try { const u = new URL(e.senderFrame.url); return u.origin === new URL(ORIGIN).origin || u.protocol === 'file:'; } catch (_) { return false; }
}
function handle(name, fn) {
  ipcMain.handle(name, async (e, ...args) => {
    if (!fromVoxel(e)) throw new Error('No permitido.');
    return fn(e, ...args);
  });
}

handle('vx:system', () => core.system());
handle('vx:settings', () => { const s = readSettings(); return { closeOnPlay: !!s.closeOnPlay, connect: s.connect !== false, launcherPath: s.launcherPath || '', launchMode: s.launchMode === 'official' ? 'official' : 'direct' }; });
handle('vx:saveSettings', (_e, n) => { const s = readSettings(); for (const k of ['closeOnPlay', 'connect']) if (k in n) s[k] = !!n[k]; if (n.launchMode === 'direct' || n.launchMode === 'official') s.launchMode = n.launchMode; if ('launcherPath' in n) s.launcherPath = String(n.launcherPath || '').slice(0, 300); writeSettings(s); return true; });
handle('vx:installLoader', (e, prof) => core.installLoader(prof, (msg) => e.sender.send('vx:log', String(msg))));
handle('vx:packInfo', (e, pack) => core.packInfo(pack));
handle('vx:applyPack', (e, prof, pack, cfFiles) => core.applyPack(prof, pack, cfFiles, (x, name) => e.sender.send('vx:progress', x, name)));
handle('vx:downloadFiles', (e, prof, files) => core.downloadFiles(prof, files, (x, name) => e.sender.send('vx:progress', x, name)));
handle('vx:writeConnect', (_e, prof, token, url) => core.writeConnect(prof, token === 'device' ? getToken() : token, url));
handle('vx:writeOptions', (_e, prof, o) => core.writeOptions(prof, o));
handle('vx:readKeys', (_e, prof) => core.readKeys(prof));
handle('vx:writeEasy', (_e, prof, e) => core.writeEasy(prof, e));
handle('vx:applyModConfigs', (_e, prof, w) => core.applyModConfigs(prof, w));
handle('vx:writeLauncherProfile', (_e, prof, v) => core.writeLauncherProfile(prof, v));
handle('vx:connectToken', () => getToken() ? 'device' : '');
handle('vx:setConnectToken', (_e, t) => { if (typeof t === 'string' && /^[a-f0-9]{64}$/i.test(t)) setToken(t); return true; });
handle('vx:openFolder', async (_e, prof) => { const d = core.instanceDir(prof); fs.mkdirSync(d, { recursive: true }); await shell.openPath(d); return true; });
handle('vx:win', (_e, a) => { if (a === 'wmin') win.minimize(); else if (a === 'wmax') win.isMaximized() ? win.unmaximize() : win.maximize(); else if (a === 'wclose') win.close(); return true; });
// ---------- Túnel para jugar con amigos ----------
const toUi = (...a) => { if (win && !win.isDestroyed()) win.webContents.send('vx:tun', ...a); };
tunnel.on('open', (id) => toUi('open', id));
tunnel.on('data', (id, buf) => toUi('data', id, buf));
tunnel.on('close', (id) => toUi('close', id));
tunnel.on('incoming', (key, id) => toUi('incoming', key, id));
tunnel.on('lan', (w) => toUi('lan', w));
handle('vx:tunConnect', (_e, id, port) => tunnel.connect(String(id), Number(port)));
handle('vx:tunListen', (_e, key, motd) => tunnel.listen(String(key), String(motd || 'Mundo de un amigo')));
handle('vx:tunUnlisten', (_e, key) => tunnel.unlisten(String(key)));
handle('vx:tunWatchLan', () => tunnel.watchLan());
const onFast = (name, fn) => ipcMain.on(name, (e, ...a) => { if (fromVoxel(e)) { try { fn(...a); } catch (_) {} } });
onFast('vx:tunWrite', (id, data) => tunnel.write(String(id), data));
onFast('vx:tunPause', (id) => tunnel.pause(String(id)));
onFast('vx:tunResume', (id) => tunnel.resume(String(id)));
onFast('vx:tunClose', (id) => tunnel.close(String(id)));

// ---------- Modo servidor ----------
const toSrv = (...a) => { if (win && !win.isDestroyed()) win.webContents.send('vx:srv', ...a); };
servers.bus.on('line', (id, l) => toSrv('line', id, l));
servers.bus.on('state', (id, st, code) => toSrv('state', id, st, code));
servers.bus.on('players', (id, p) => toSrv('players', id, p));
handle('vx:srvList', () => servers.list());
handle('vx:srvCreate', (_e, c) => servers.create(c));
handle('vx:srvUpdate', (_e, id, c) => servers.update(String(id), c));
handle('vx:srvRemove', (_e, id) => servers.remove(String(id)));
handle('vx:srvInstall', (e, id) => servers.install(String(id), (m) => e.sender.send('vx:srv', 'log', String(id), String(m))));
handle('vx:srvStart', (e, id) => servers.start(String(id), (m) => e.sender.send('vx:srv', 'log', String(id), String(m))));
handle('vx:srvStop', (_e, id) => servers.stop(String(id)));
handle('vx:srvCommand', (_e, id, t) => servers.command(String(id), t));
handle('vx:srvStatus', (_e, id) => servers.status(String(id)));
handle('vx:srvAddons', (e, id, files) => servers.downloadAddons(String(id), files, (x, n) => e.sender.send('vx:srv', 'progress', String(id), x, n)));
handle('vx:srvFolder', async (_e, id) => { const d = servers.dirOf(String(id)); fs.mkdirSync(d, { recursive: true }); await shell.openPath(d); return true; });
app.on('before-quit', () => { tunnel.stopAll(); servers.stopAll(); });

handle('vx:mcAccount', () => mcPub(readMc()));
handle('vx:mcLogout', () => { writeMc(null); return true; });
handle('vx:mcLogin', async () => {
  if (!getToken()) throw new Error('Entra a VOXEL primero.');
  const { ticket, url } = await api('/mc/ticket', {});
  const w = new BrowserWindow({ width: 520, height: 720, parent: win, modal: true, autoHideMenuBar: true, backgroundColor: '#0B0E0D', title: 'Iniciar sesión con Microsoft',
    webPreferences: { partition: 'mcauth-' + Date.now(), contextIsolation: true, sandbox: true, nodeIntegration: false } });
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.loadURL(url);
  return await new Promise((resolve, reject) => {
    let finished = false;
    const end = (fn, delay) => { finished = true; clearInterval(poll); setTimeout(() => { if (!w.isDestroyed()) w.close(); }, delay); fn(); };
    const poll = setInterval(async () => {
      try {
        const r = await api('/mc/ticket/' + ticket);
        if (r.status === 'done') end(() => { writeMc(r.account); resolve(mcPub(r.account)); }, 1200);
        else if (r.status === 'error' || r.status === 'expired') end(() => reject(new Error((r.error ? (MCERR[String(r.error).split('|')[0]] || 'No se pudo iniciar sesión con Microsoft.') + (String(r.error).includes('|') ? ' (Mojang: ' + String(r.error).split('|')[1] + ')' : '') : '') || (r.status === 'expired' ? 'Se acabó el tiempo. Vuelve a intentarlo.' : 'No se pudo iniciar sesión con Microsoft.'))), 5000);
      } catch (_) {}
    }, 1500);
    w.on('closed', () => setTimeout(() => { if (!finished) { clearInterval(poll); reject(new Error('Cerraste la ventana de Microsoft.')); } }, 2500));
  });
});
// Abrir Minecraft directo con la cuenta de Microsoft
handle('vx:launchGame', async (e, prof, versionId, opts = {}) => {
  let a;
  try { a = await freshMc(); } catch (x) { if (x.needLogin) throw new Error('NEED_LOGIN: ' + x.message); throw x; }
  const s = readSettings();
  const r = await game.launch(prof, String(versionId), a, {
    appVersion: app.getVersion(), server: opts.server,
    onExit: (code) => { if (win && !win.isDestroyed()) { win.webContents.send('vx:gameExit', String(prof.id), code); if (s.closeOnPlay) { win.restore(); win.show(); } } }
  }, (x, m) => e.sender.send('vx:progress', x, m));
  if (s.closeOnPlay && win) win.minimize();
  return { ok: true, log: r.log };
});
handle('vx:openLauncher', async () => {
  const s = readSettings();
  if (process.platform === 'win32') {
    const exe = core.launcherCandidates(s.launcherPath).find((p) => { try { return fs.statSync(p).isFile(); } catch (_) { return false; } });
    if (exe) spawn(exe, [], { detached: true, stdio: 'ignore' }).unref();
    // Minecraft Launcher de la Microsoft Store / app de Xbox
    else spawn('explorer.exe', ['shell:AppsFolder\\Microsoft.4297127D64EC6_8wekyb3d8bbwe!Minecraft'], { detached: true, stdio: 'ignore' }).unref();
  } else if (process.platform === 'darwin') spawn('open', ['-a', 'Minecraft'], { detached: true, stdio: 'ignore' }).unref();
  else spawn('minecraft-launcher', [], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
  if (s.closeOnPlay) setTimeout(() => win.minimize(), 1500);
  return { ok: true };
});

// ---------- Actualización automática (GitHub Releases) ----------
let updateReady = '';
ipcMain.on('vx:versionSync', (e) => { e.returnValue = app.getVersion(); });
handle('vx:updateState', () => updateReady);
let updateFile = '';
const updLog = (m) => { try { fs.appendFileSync(path.join(core.voxelDir(), 'update.log'), new Date().toISOString() + ' ' + m + '\n'); } catch (_) {} };
// Instalar la actualización: cierra todo antes (si algo queda abierto, el instalador no puede reemplazar la app)
handle('vx:installUpdate', () => {
  if (!updateReady || !autoUpdater) return false;
  updLog('instalar ' + updateReady + ' desde ' + (updateFile || '?'));
  try { tunnel.stopAll(); } catch (_) {}
  try { servers.stopAll(); } catch (_) {}
  setTimeout(() => {
    app.removeAllListeners('window-all-closed');
    for (const w of BrowserWindow.getAllWindows()) { try { w.removeAllListeners('close'); w.destroy(); } catch (_) {} }
    try { autoUpdater.quitAndInstall(false, true); } catch (e) { updLog('quitAndInstall falló: ' + e.message); }
    // plan B: si la app sigue abierta, abre el instalador descargado a mano
    setTimeout(() => {
      updLog('plan B');
      if (updateFile && fs.existsSync(updateFile)) { try { spawn(updateFile, ['--updated', '--force-run'], { detached: true, stdio: 'ignore' }).unref(); } catch (e) { updLog('plan B falló: ' + e.message); } }
      app.exit(0);
    }, 6000);
  }, 400);
  return true;
});
handle('vx:updateError', () => lastUpdErr);
let lastUpdErr = '';
function setupUpdates() {
  if (!autoUpdater || !app.isPackaged) return;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('update-downloaded', (info) => { updateReady = info.version; updateFile = info.downloadedFile || ''; updLog('descargada ' + info.version); if (win) win.webContents.send('vx:update', info.version); });
  autoUpdater.on('error', (e) => { lastUpdErr = String(e && e.message || e).slice(0, 300); updLog('error: ' + lastUpdErr); if (win) win.webContents.send('vx:updErr', lastUpdErr); });
  const check = () => autoUpdater.checkForUpdates().catch(() => {});
  setTimeout(check, 5000); setInterval(check, 30 * 60 * 1000);
}

app.whenReady().then(() => { createWindow(); setupUpdates(); });
app.on('window-all-closed', () => app.quit());

