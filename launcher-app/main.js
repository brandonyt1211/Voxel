// VOXEL Launcher (beta) · proceso principal de Electron
'use strict';
const { app, BrowserWindow, ipcMain, shell, safeStorage, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const core = require('./core');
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

function createWindow() {
  win = new BrowserWindow({
    width: 1240, height: 780, minWidth: 940, minHeight: 620, frame: false, backgroundColor: '#0B0E0D', show: false,
    title: 'VOXEL Launcher', icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false }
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
  win.loadURL(START);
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
handle('vx:settings', () => { const s = readSettings(); return { closeOnPlay: !!s.closeOnPlay, connect: s.connect !== false, launcherPath: s.launcherPath || '' }; });
handle('vx:saveSettings', (_e, n) => { const s = readSettings(); for (const k of ['closeOnPlay', 'connect']) if (k in n) s[k] = !!n[k]; if ('launcherPath' in n) s.launcherPath = String(n.launcherPath || '').slice(0, 300); writeSettings(s); return true; });
handle('vx:installLoader', (e, prof) => core.installLoader(prof, (msg) => e.sender.send('vx:log', String(msg))));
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
handle('vx:installUpdate', () => { if (updateReady && autoUpdater) autoUpdater.quitAndInstall(true, true); return !!updateReady; });
function setupUpdates() {
  if (!autoUpdater || !app.isPackaged) return;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('update-downloaded', (info) => { updateReady = info.version; if (win) win.webContents.send('vx:update', info.version); });
  autoUpdater.on('error', () => {});
  const check = () => autoUpdater.checkForUpdates().catch(() => {});
  setTimeout(check, 5000); setInterval(check, 30 * 60 * 1000);
}

app.whenReady().then(() => { createWindow(); setupUpdates(); });
app.on('window-all-closed', () => app.quit());

