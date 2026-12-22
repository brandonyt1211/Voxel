// Puente seguro entre la interfaz de VOXEL y la PC
const { contextBridge, ipcRenderer } = require('electron');
const inv = (n, ...a) => ipcRenderer.invoke('vx:' + n, ...a);
// La interfaz solo envía datos simples: se copian para no pasar objetos raros
const plain = (o) => JSON.parse(JSON.stringify(o ?? null));
contextBridge.exposeInMainWorld('voxelDesktop', {
  desktop: true,
  version: ipcRenderer.sendSync('vx:versionSync'),
  updateState: () => inv('updateState'),
  onUpdate: (cb) => ipcRenderer.on('vx:update', (_e, v) => { try { cb(v); } catch (_) {} }),
  installUpdate: () => inv('installUpdate'),
  onUpdateError: (cb) => ipcRenderer.on('vx:updErr', (_e, m) => { try { cb(m); } catch (_) {} }),
  system: () => inv('system'),
  settings: () => inv('settings'),
  saveSettings: (s) => inv('saveSettings', plain(s)),
  forge: true,
  installLoader: async (p, log) => {
    const fn = (_e, m) => { try { log && log(m); } catch (_) {} };
    ipcRenderer.on('vx:log', fn);
    try { return await inv('installLoader', plain(p)); } finally { ipcRenderer.removeListener('vx:log', fn); }
  },
  downloadFiles: async (p, files, progress) => {
    const fn = (_e, x, name) => { try { progress(x, name); } catch (_) {} };
    ipcRenderer.on('vx:progress', fn);
    try { return await inv('downloadFiles', plain(p), plain(files)); } finally { ipcRenderer.removeListener('vx:progress', fn); }
  },
  packInfo: (pack) => inv('packInfo', plain(pack)),
  applyPack: async (p, pack, cfFiles, progress) => {
    const fn = (_e, x, name) => { try { progress(x, name); } catch (_) {} };
    ipcRenderer.on('vx:progress', fn);
    try { return await inv('applyPack', plain(p), plain(pack), plain(cfFiles)); } finally { ipcRenderer.removeListener('vx:progress', fn); }
  },
  writeConnect: (p, token, url) => inv('writeConnect', plain(p), token, url),
  writeOptions: (p, o) => inv('writeOptions', plain(p), plain(o)),
  readKeys: (p) => inv('readKeys', plain(p)),
  writeEasy: (p, e) => inv('writeEasy', plain(p), plain(e)),
  applyModConfigs: (p, w) => inv('applyModConfigs', plain(p), plain(w)),
  writeLauncherProfile: (p, v) => inv('writeLauncherProfile', plain(p), v),
  openLauncher: (p) => inv('openLauncher', plain(p)),
  directLaunch: true,
  mcAccount: () => inv('mcAccount'),
  mcLogin: () => inv('mcLogin'),
  mcLogout: () => inv('mcLogout'),
  launchGame: async (p, versionId, opts, progress) => {
    const fn = (_e, x, m) => { try { progress(x, m); } catch (_) {} };
    ipcRenderer.on('vx:progress', fn);
    try { return await inv('launchGame', plain(p), versionId, plain(opts || {})); } finally { ipcRenderer.removeListener('vx:progress', fn); }
  },
  onGameExit: (cb) => ipcRenderer.on('vx:gameExit', (_e, id, code) => { try { cb(id, code); } catch (_) {} }),
  openFolder: (p) => inv('openFolder', plain(p)),
  win: (a) => inv('win', a),
  // túnel para jugar con amigos
  tunnel: true,
  tun: {
    connect: (id, port) => inv('tunConnect', String(id), Number(port)),
    listen: (key, motd) => inv('tunListen', String(key), String(motd || '')),
    unlisten: (key) => inv('tunUnlisten', String(key)),
    watchLan: () => inv('tunWatchLan'),
    write: (id, data) => ipcRenderer.send('vx:tunWrite', String(id), data),
    pause: (id) => ipcRenderer.send('vx:tunPause', String(id)),
    resume: (id) => ipcRenderer.send('vx:tunResume', String(id)),
    close: (id) => ipcRenderer.send('vx:tunClose', String(id)),
    on: (cb) => ipcRenderer.on('vx:tun', (_e, ...a) => { try { cb(...a); } catch (_) {} })
  },
  // modo servidor
  srv: {
    list: () => inv('srvList'), create: (c) => inv('srvCreate', plain(c)), update: (id, c) => inv('srvUpdate', String(id), plain(c)), remove: (id) => inv('srvRemove', String(id)),
    install: (id) => inv('srvInstall', String(id)), start: (id) => inv('srvStart', String(id)), stop: (id) => inv('srvStop', String(id)),
    command: (id, t) => inv('srvCommand', String(id), String(t)), status: (id) => inv('srvStatus', String(id)),
    addons: (id, files) => inv('srvAddons', String(id), plain(files)), folder: (id) => inv('srvFolder', String(id)),
    on: (cb) => ipcRenderer.on('vx:srv', (_e, ...a) => { try { cb(...a); } catch (_) {} })
  },
  connectToken: () => inv('connectToken'),
  setConnectToken: (t) => inv('setConnectToken', t)
});
