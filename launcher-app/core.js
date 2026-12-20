// VOXEL Launcher · lógica de la PC (sin Electron, para poder probarla con Node)
'use strict';
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const ORIGIN = process.env.VOXEL_ORIGIN || 'https://voxel.brandoncontrerasledezma954.workers.dev';
// Hosts desde los que el launcher acepta descargar archivos
const DOWNLOAD_HOSTS = (process.env.VOXEL_DL_HOSTS || 'cdn.modrinth.com').split(',');
const SAFE_NAME = /^[\w.+\-() \[\]]{1,120}\.(jar|zip)$/i;
const SAFE_ID = /^[A-Za-z0-9_-]{1,40}$/;

function mcDir() {
  if (process.env.VOXEL_MC_DIR) return process.env.VOXEL_MC_DIR;
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), '.minecraft');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'minecraft');
  return path.join(os.homedir(), '.minecraft');
}
function voxelDir() {
  if (process.env.VOXEL_DATA_DIR) return process.env.VOXEL_DATA_DIR;
  const base = process.platform === 'win32' ? (process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')) : os.homedir();
  return path.join(base, '.voxel');
}
function instanceDir(prof) {
  if (!prof || !SAFE_ID.test(String(prof.id || ''))) throw new Error('Perfil no válido.');
  return path.join(voxelDir(), 'instances', prof.id);
}
const VERSION_RE = /^\d+\.\d+(\.\d+)?$/;

function system() {
  return { ramMB: Math.round(os.totalmem() / 1048576), os: `${os.type()} ${os.release()}`, cpus: os.cpus().length, simulated: false };
}

async function getJson(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'VOXEL-Launcher/0.1 (beta)' } });
  if (!r.ok) throw new Error(`No se pudo leer ${new URL(url).host} (${r.status})`);
  return r.json();
}

// Instala Fabric o Quilt para el Minecraft Launcher oficial (igual que sus instaladores)
async function installLoader(prof) {
  if (!VERSION_RE.test(String(prof.version))) throw new Error('Versión no válida.');
  if (prof.loader === 'vanilla') return { versionId: prof.version };
  const fabric = prof.loader === 'fabric';
  if (!fabric && prof.loader !== 'quilt') throw new Error(`${prof.loader} aún no se instala solo en la beta.`);
  const meta = fabric ? 'https://meta.fabricmc.net/v2' : 'https://meta.quiltmc.org/v3';
  const loaders = await getJson(`${meta}/versions/loader/${prof.version}`);
  if (!loaders.length) throw new Error(`${fabric ? 'Fabric' : 'Quilt'} no está disponible para ${prof.version}.`);
  const pick = loaders.find((l) => l.loader.stable !== false) || loaders[0];
  const json = await getJson(`${meta}/versions/loader/${prof.version}/${pick.loader.version}/profile/json`);
  if (!json.id || !/^[\w.\-+]+$/.test(json.id)) throw new Error('Respuesta inesperada del cargador.');
  const dir = path.join(mcDir(), 'versions', json.id);
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(path.join(dir, json.id + '.json'), JSON.stringify(json, null, 2));
  return { versionId: json.id, loaderVersion: pick.loader.version };
}

const sha1 = (buf) => crypto.createHash('sha1').update(buf).digest('hex');
function checkUrl(u, extraHosts = []) {
  const url = new URL(u);
  if (url.protocol !== 'https:' && !(process.env.VOXEL_ALLOW_HTTP && url.protocol === 'http:')) throw new Error('Solo se aceptan descargas seguras.');
  if (![...DOWNLOAD_HOSTS, ...extraHosts].includes(url.host)) throw new Error('Origen de descarga no permitido: ' + url.host);
  return url;
}
const SUB = { mod: 'mods', shader: 'shaderpacks', resourcepack: 'resourcepacks' };

// Descarga mods, shaders y texturas a la carpeta del perfil, verificando cada archivo
async function downloadFiles(prof, files, progress = () => {}) {
  const inst = instanceDir(prof);
  const managedFile = path.join(inst, '.voxel-managed.json');
  let managed = {};
  try { managed = JSON.parse(await fsp.readFile(managedFile, 'utf8')); } catch (_) {}
  const keep = { mods: new Set(), shaderpacks: new Set(), resourcepacks: new Set() };
  const total = files.reduce((a, f) => a + (Number(f.size) || 1), 0) || 1;
  let done = 0;
  for (const f of files) {
    const sub = SUB[f.kind]; if (!sub) throw new Error('Tipo de archivo no válido.');
    if (!SAFE_NAME.test(f.filename)) throw new Error('Nombre de archivo no válido: ' + f.filename);
    checkUrl(f.url);
    const dir = path.join(inst, sub); await fsp.mkdir(dir, { recursive: true });
    const dest = path.join(dir, f.filename);
    keep[sub].add(f.filename);
    let ok = false;
    try { ok = sha1(await fsp.readFile(dest)) === f.sha1; } catch (_) {}
    if (!ok) {
      const r = await fetch(f.url, { headers: { 'User-Agent': 'VOXEL-Launcher/0.1 (beta)' } });
      if (!r.ok) throw new Error(`No se pudo descargar ${f.filename} (${r.status})`);
      const buf = Buffer.from(await r.arrayBuffer());
      if (f.sha1 && sha1(buf) !== f.sha1) throw new Error(`${f.filename} llegó dañado. Inténtalo de nuevo.`);
      await fsp.writeFile(dest + '.part', buf); await fsp.rename(dest + '.part', dest);
    }
    done += Number(f.size) || 1;
    progress(done / total, f.filename);
  }
  // Quita solo los archivos que VOXEL puso antes y ya no están en el perfil (los tuyos no se tocan)
  for (const sub of Object.keys(keep)) for (const name of managed[sub] || []) {
    if (!keep[sub].has(name) && name !== managed.connect && SAFE_NAME.test(name)) await fsp.rm(path.join(inst, sub, name), { force: true });
  }
  const out = {}; for (const sub of Object.keys(keep)) out[sub] = [...keep[sub]];
  await fsp.mkdir(inst, { recursive: true });
  await fsp.writeFile(managedFile, JSON.stringify({ ...out, connect: managed.connect || '' }, null, 2));
  return { ok: true, dir: inst };
}

// Instala VOXEL Connect y lo deja vinculado a la cuenta (el mod lee config/voxel-connect.json)
async function writeConnect(prof, token, jarUrl) {
  const inst = instanceDir(prof);
  const url = new URL(jarUrl);
  if (url.origin !== new URL(ORIGIN).origin || !url.pathname.startsWith('/downloads/')) throw new Error('Descarga de VOXEL Connect no permitida.');
  const name = path.basename(url.pathname);
  if (!SAFE_NAME.test(name)) throw new Error('Nombre no válido.');
  const r = await fetch(url, { headers: { 'User-Agent': 'VOXEL-Launcher/0.1 (beta)' } });
  if (!r.ok) throw new Error('No se pudo descargar VOXEL Connect.');
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf[0] !== 0x50 || buf[1] !== 0x4b) throw new Error('VOXEL Connect llegó dañado.');
  await fsp.mkdir(path.join(inst, 'mods'), { recursive: true });
  await fsp.writeFile(path.join(inst, 'mods', name), buf);
  const cfgDir = path.join(inst, 'config'); await fsp.mkdir(cfgDir, { recursive: true });
  const cfgPath = path.join(cfgDir, 'voxel-connect.json');
  let cfg = {}; try { cfg = JSON.parse(await fsp.readFile(cfgPath, 'utf8')); } catch (_) {}
  cfg = Object.assign({ name: '', notifyInvites: true, showStatus: true }, cfg, { token: String(token || '') });
  await fsp.writeFile(cfgPath, JSON.stringify(cfg, null, 2));
  // recordar que este jar lo maneja VOXEL
  const mf = path.join(inst, '.voxel-managed.json'); let m = {}; try { m = JSON.parse(await fsp.readFile(mf, 'utf8')); } catch (_) {}
  m.connect = name; await fsp.writeFile(mf, JSON.stringify(m, null, 2));
  return { ok: true };
}

// options.txt de Minecraft: cambia solo las claves que VOXEL maneja y conserva el resto
async function writeOptions(prof, o = {}) {
  const inst = instanceDir(prof); await fsp.mkdir(inst, { recursive: true });
  const file = path.join(inst, 'options.txt');
  let lines = []; try { lines = (await fsp.readFile(file, 'utf8')).split(/\r?\n/).filter(Boolean); } catch (_) {}
  const num = (v, a, z, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(z, Math.max(a, Math.round(n))) : d; };
  const fov = num(o.fov, 30, 110, 70);
  const want = {
    renderDistance: num(o.renderDistance, 2, 32, 12),
    fov: ((fov - 70) / 40).toFixed(2),
    guiScale: num(o.guiScale, 0, 4, 0),
    maxFps: num(o.maxFps, 30, 260, 120),
    lang: ['es_es', 'es_mx', 'es_cl', 'en_us', 'pt_br'].includes(o.lang) ? o.lang : 'es_es',
    enableVsync: o.vsync ? 'true' : 'false',
    graphicsMode: o.graphics === 'fast' ? '0' : '1'
  };
  const seen = new Set();
  lines = lines.map((l) => { const k = l.split(':')[0]; if (k in want) { seen.add(k); return `${k}:${want[k]}`; } return l; });
  for (const k of Object.keys(want)) if (!seen.has(k)) lines.push(`${k}:${want[k]}`);
  await fsp.writeFile(file, lines.join('\n') + '\n');
  return { ok: true };
}

// Guarda la configuración fácil elegida en el launcher (config/voxel-easy.json)
async function writeEasy(prof, easy) {
  const inst = instanceDir(prof), dir = path.join(inst, 'config'); await fsp.mkdir(dir, { recursive: true });
  const txt = JSON.stringify(easy || {}, null, 2);
  if (txt.length > 20000) throw new Error('Configuración demasiado grande.');
  await fsp.writeFile(path.join(dir, 'voxel-easy.json'), txt);
  return { ok: true };
}

// Crea o actualiza el perfil «VOXEL · …» en el Minecraft Launcher oficial
async function writeLauncherProfile(prof, versionId) {
  if (!/^[\w.\-+]+$/.test(String(versionId))) throw new Error('Versión no válida.');
  const inst = instanceDir(prof); await fsp.mkdir(inst, { recursive: true });
  const dir = mcDir(); await fsp.mkdir(dir, { recursive: true });
  const ram = Math.min(32768, Math.max(1024, Number(prof.ram) || 4096));
  const now = new Date().toISOString();
  const names = ['launcher_profiles.json', 'launcher_profiles_microsoft_store.json'];
  const existing = names.filter((n) => fs.existsSync(path.join(dir, n)));
  const targets = existing.length ? existing : [names[0]];
  for (const n of targets) {
    const f = path.join(dir, n);
    let data = { profiles: {}, settings: {}, version: 3 };
    try { data = JSON.parse(await fsp.readFile(f, 'utf8')); } catch (_) {}
    data.profiles = data.profiles || {};
    const key = 'voxel-' + prof.id;
    data.profiles[key] = Object.assign({}, data.profiles[key], {
      name: ('VOXEL · ' + String(prof.name || 'Perfil')).slice(0, 60),
      type: 'custom', icon: 'Grass', created: (data.profiles[key] && data.profiles[key].created) || now, lastUsed: now,
      lastVersionId: versionId, gameDir: inst,
      javaArgs: `-Xmx${ram}M -Xms${Math.min(ram, 2048)}M -XX:+UseG1GC -XX:+ParallelRefProcEnabled -XX:MaxGCPauseMillis=200 -XX:+UnlockExperimentalVMOptions -XX:+DisableExplicitGC -XX:G1NewSizePercent=30 -XX:G1MaxNewSizePercent=40 -XX:G1HeapRegionSize=8M`
    });
    // copia de seguridad antes de tocar el archivo del launcher oficial
    try { await fsp.copyFile(f, f + '.voxel-backup'); } catch (_) {}
    await fsp.writeFile(f, JSON.stringify(data, null, 2));
  }
  return { ok: true, files: targets };
}

// Dónde puede estar el Minecraft Launcher en Windows
function launcherCandidates(custom) {
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', pf = process.env.ProgramFiles || 'C:\\Program Files';
  return [custom, path.join(pf86, 'Minecraft Launcher', 'MinecraftLauncher.exe'), path.join(pf, 'Minecraft Launcher', 'MinecraftLauncher.exe'),
    'C:\\XboxGames\\Minecraft Launcher\\Content\\Minecraft.exe', path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Minecraft Launcher', 'MinecraftLauncher.exe')].filter(Boolean);
}

module.exports = { ORIGIN, mcDir, voxelDir, instanceDir, system, installLoader, downloadFiles, writeConnect, writeOptions, writeEasy, writeLauncherProfile, launcherCandidates, SAFE_NAME };
