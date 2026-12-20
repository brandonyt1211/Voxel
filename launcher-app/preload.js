// Puente seguro entre la interfaz de VOXEL y la PC
const { contextBridge, ipcRenderer } = require('electron');
const inv = (n, ...a) => ipcRenderer.invoke('vx:' + n, ...a);
// La interfaz solo envía datos simples: se copian para no pasar objetos raros
const plain = (o) => JSON.parse(JSON.stringify(o ?? null));
contextBridge.exposeInMainWorld('voxelDesktop', {
  desktop: true,
  version: 'beta 0.1.0',
  system: () => inv('system'),
  settings: () => inv('settings'),
  saveSettings: (s) => inv('saveSettings', plain(s)),
  installLoader: (p) => inv('installLoader', plain(p)),
  downloadFiles: async (p, files, progress) => {
    const fn = (_e, x, name) => { try { progress(x, name); } catch (_) {} };
    ipcRenderer.on('vx:progress', fn);
    try { return await inv('downloadFiles', plain(p), plain(files)); } finally { ipcRenderer.removeListener('vx:progress', fn); }
  },
  writeConnect: (p, token, url) => inv('writeConnect', plain(p), token, url),
  writeOptions: (p, o) => inv('writeOptions', plain(p), plain(o)),
  writeEasy: (p, e) => inv('writeEasy', plain(p), plain(e)),
  writeLauncherProfile: (p, v) => inv('writeLauncherProfile', plain(p), v),
  openLauncher: (p) => inv('openLauncher', plain(p)),
  openFolder: (p) => inv('openFolder', plain(p)),
  win: (a) => inv('win', a),
  connectToken: () => inv('connectToken'),
  setConnectToken: (t) => inv('setConnectToken', t)
});
