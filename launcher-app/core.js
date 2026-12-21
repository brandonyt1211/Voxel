// VOXEL Launcher · lógica de la PC (sin Electron, para poder probarla con Node)
'use strict';
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');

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
async function installLoader(prof, log = () => {}) {
  if (!VERSION_RE.test(String(prof.version))) throw new Error('Versión no válida.');
  if (prof.loader === 'vanilla') return { versionId: prof.version };
  if (prof.loader === 'forge' || prof.loader === 'neoforge') return installForgeLike(prof, log);
  const fabric = prof.loader === 'fabric';
  if (!fabric && prof.loader !== 'quilt') throw new Error(`${prof.loader} no se puede instalar.`);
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

// ---------- Java portátil (Temurin) para los instaladores de Forge y NeoForge ----------
const javaMajorFor = (mc) => { const [, b] = String(mc).split('.').map(Number); return b >= 17 ? 21 : 8; };
async function ensureJava(major, log = () => {}) {
  if (process.env.VOXEL_JAVA) return process.env.VOXEL_JAVA;
  const dir = path.join(voxelDir(), 'java', String(major)), exe = process.platform === 'win32' ? 'java.exe' : 'java';
  const marker = path.join(dir, 'java-path.txt');
  try { const j = (await fsp.readFile(marker, 'utf8')).trim(); if (fs.existsSync(j)) return j; } catch (_) {}
  const osName = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'mac' : 'linux';
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x64';
  log(`Descargando Java ${major} (solo la primera vez)…`);
  const meta = await getJson(`https://api.adoptium.net/v3/assets/latest/${major}/hotspot?architecture=${arch}&image_type=jre&os=${osName}&vendor=eclipse`);
  const pkg = meta && meta[0] && meta[0].binary && meta[0].binary.package;
  if (!pkg || !/^https:\/\/github\.com\/adoptium\//.test(pkg.link)) throw new Error('No se encontró Java para tu PC.');
  const r = await fetch(pkg.link, { headers: { 'User-Agent': 'VOXEL-Launcher' } });
  if (!r.ok) throw new Error('No se pudo descargar Java (' + r.status + ').');
  const buf = Buffer.from(await r.arrayBuffer());
  if (pkg.checksum && crypto.createHash('sha256').update(buf).digest('hex') !== pkg.checksum) throw new Error('Java llegó dañado. Inténtalo de nuevo.');
  await fsp.rm(dir, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true });
  const file = path.join(dir, pkg.name.replace(/[^\w.\-]/g, '_')); await fsp.writeFile(file, buf);
  log('Preparando Java…');
  await run('tar', ['-xf', file, '-C', dir]); // Windows 10+ trae tar, que también abre .zip
  await fsp.rm(file, { force: true });
  const found = findFile(dir, exe, 4);
  if (!found) throw new Error('Java no quedó bien instalado.');
  await fsp.writeFile(marker, found);
  return found;
}
function findFile(dir, name, depth) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p2 = path.join(dir, e.name);
    if (e.isFile() && e.name === name && path.basename(path.dirname(p2)) === 'bin') return p2;
    if (e.isDirectory() && depth > 0) { const f = findFile(p2, name, depth - 1); if (f) return f; }
  }
  return null;
}
function run(cmd, args, onLine = () => {}, opts = {}) {
  return new Promise((resolve, reject) => {
    const c = spawn(cmd, args, { windowsHide: true, ...opts });
    let tail = [], buf = '';
    const eat = (d) => { buf += d.toString(); const lines = buf.split(/\r?\n/); buf = lines.pop(); for (const l of lines) { tail.push(l); if (tail.length > 30) tail.shift(); onLine(l); } };
    c.stdout && c.stdout.on('data', eat); c.stderr && c.stderr.on('data', eat);
    c.on('error', reject);
    c.on('close', (code) => code === 0 ? resolve(tail) : reject(Object.assign(new Error(`${path.basename(cmd)} terminó con error (${code})`), { tail })));
  });
}

// ---------- Forge y NeoForge con sus instaladores oficiales ----------
async function forgeInstallerUrl(mc, neo) {
  let ver, url;
  if (neo) {
    const parts = mc.split('.'); // 1.21.1 -> 21.1.x · 1.21 -> 21.0.x
    if (Number(parts[1]) < 20 || mc === '1.20.1') throw new Error('NeoForge empieza en Minecraft 1.20.2. Para ' + mc + ' usa Forge.');
    const prefix = `${parts[1]}.${parts[2] || 0}.`;
    const xml = await (await fetch('https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml')).text();
    const all = [...xml.matchAll(/<version>([^<]+)<\/version>/g)].map((m) => m[1]).filter((v) => v.startsWith(prefix));
    ver = all.filter((v) => !/beta|alpha/.test(v)).pop() || all.pop();
    if (!ver) throw new Error(`NeoForge no está disponible para ${mc}.`);
    url = `https://maven.neoforged.net/releases/net/neoforged/neoforge/${ver}/neoforge-${ver}-installer.jar`;
  } else {
    const promos = (await getJson('https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json')).promos || {};
    ver = promos[`${mc}-recommended`] || promos[`${mc}-latest`];
    if (!ver) throw new Error(`Forge no está disponible para ${mc}.`);
    url = `https://maven.minecraftforge.net/net/minecraftforge/forge/${mc}-${ver}/forge-${mc}-${ver}-installer.jar`;
  }
  return { ver, url };
}
async function installForgeLike(prof, log = () => {}) {
  const mc = prof.version, neo = prof.loader === 'neoforge';
  const { ver, url } = await forgeInstallerUrl(mc, neo);
  const id = neo ? `neoforge-${ver}` : `${mc}-forge-${ver}`;
  const name = neo ? 'NeoForge' : 'Forge';
  const vjson = path.join(mcDir(), 'versions', id, id + '.json');
  if (fs.existsSync(vjson)) { log(`${name} ${ver} ya estaba instalado.`); return { versionId: id, loaderVersion: ver }; }
  const java = await ensureJava(javaMajorFor(mc), log);
  const cache = path.join(voxelDir(), 'cache'); await fsp.mkdir(cache, { recursive: true });
  const inst = path.join(cache, path.basename(new URL(url).pathname));
  if (!fs.existsSync(inst)) {
    log(`Descargando el instalador de ${name} ${ver}…`);
    const r = await fetch(url, { headers: { 'User-Agent': 'VOXEL-Launcher' } });
    if (!r.ok) throw new Error(`No se pudo descargar ${name} (${r.status}).`);
    await fsp.writeFile(inst + '.part', Buffer.from(await r.arrayBuffer())); await fsp.rename(inst + '.part', inst);
  }
  // El instalador exige que exista el archivo de perfiles del launcher oficial
  const lp = path.join(mcDir(), 'launcher_profiles.json');
  if (!fs.existsSync(lp)) { await fsp.mkdir(mcDir(), { recursive: true }); await fsp.writeFile(lp, JSON.stringify({ profiles: {}, settings: {}, version: 3 }, null, 2)); }
  log(`Instalando ${name} ${ver} (puede tardar 1 o 2 minutos)…`);
  let n = 0;
  try {
    await run(java, ['-jar', inst, '--installClient', mcDir()], (l) => { if (++n % 40 === 0 || /^Task:|Downloading|Processor/.test(l)) log(`${name}: ${l.trim().slice(0, 90)}`); }, { cwd: cache });
  } catch (e) {
    const t = (e.tail || []).join('\n');
    await fsp.rm(inst, { force: true }); // por si quedó dañado
    throw new Error(`El instalador de ${name} falló. ${/invalid outputs|Expected/.test(t) ? 'Un archivo no coincidió; vuelve a intentarlo.' : ''}`.trim());
  }
  if (!fs.existsSync(vjson)) throw new Error(`${name} no quedó instalado. Vuelve a intentarlo.`);
  return { versionId: id, loaderVersion: ver };
}

const sha1 = (buf) => crypto.createHash('sha1').update(buf).digest('hex');
function checkUrl(u, extraHosts = []) {
  const url = new URL(u);
  if (url.protocol !== 'https:' && !(process.env.VOXEL_ALLOW_HTTP && url.protocol === 'http:')) throw new Error('Solo se aceptan descargas seguras.');
  // Descargas de CurseForge: pasan por el servidor de VOXEL con un enlace firmado
  const voxel = new URL(ORIGIN);
  if (url.host === voxel.host && url.protocol === voxel.protocol && url.pathname.startsWith('/api/cf/dl/')) return url;
  // Mods propios de VOXEL (p. ej. Nombres Ocultos), servidos desde /downloads/ de la misma web
  if (url.host === voxel.host && url.protocol === voxel.protocol && /^\/downloads\/[\w.+-]+\.jar$/.test(url.pathname)) return url;
  if (![...DOWNLOAD_HOSTS, ...extraHosts].includes(url.host)) throw new Error('Origen de descarga no permitido: ' + url.host);
  return url;
}
const SUB = { mod: 'mods', shader: 'shaderpacks', resourcepack: 'resourcepacks' };
// Descarga una lista de archivos a una carpeta (4 a la vez, 3 intentos, verificando sha1)
async function downloadInto(dir, files, progress = () => {}) {
  await fsp.mkdir(dir, { recursive: true });
  const total = files.reduce((a, f) => a + (Number(f.size) || 1), 0) || 1; let done = 0;
  const queue = files.slice();
  const one = async (f) => {
    if (!SAFE_NAME.test(f.filename)) throw new Error('Nombre de archivo no válido: ' + f.filename);
    checkUrl(f.url);
    const dest = path.join(dir, f.filename);
    let ok = false;
    try { ok = !f.sha1 ? fs.existsSync(dest) : sha1(await fsp.readFile(dest)) === f.sha1; } catch (_) {}
    for (let i = 0; !ok && i < 3; i++) {
      try {
        const r = await fetch(f.url, { headers: { 'User-Agent': 'VOXEL-Launcher/0.3' } });
        if (!r.ok) throw new Error(`No se pudo descargar ${f.filename} (${r.status})`);
        const buf = Buffer.from(await r.arrayBuffer());
        if (f.sha1 && sha1(buf) !== f.sha1) throw new Error(`${f.filename} llegó dañado.`);
        await fsp.writeFile(dest + '.part', buf); await fsp.rename(dest + '.part', dest); ok = true;
      } catch (e) { if (i === 2) throw new Error(e.message + ' Revisa tu internet e inténtalo de nuevo.'); await new Promise((r2) => setTimeout(r2, 800 * (i + 1))); }
    }
    done += Number(f.size) || 1; progress(done / total, f.filename);
  };
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => { while (queue.length) await one(queue.shift()); }));
}

// Descarga mods, shaders y texturas a la carpeta del perfil, verificando cada archivo
async function downloadFiles(prof, files, progress = () => {}) {
  const inst = instanceDir(prof);
  const managedFile = path.join(inst, '.voxel-managed.json');
  let managed = {};
  try { managed = JSON.parse(await fsp.readFile(managedFile, 'utf8')); } catch (_) {}
  const keep = { mods: new Set(), shaderpacks: new Set(), resourcepacks: new Set() };
  const total = files.reduce((a, f) => a + (Number(f.size) || 1), 0) || 1;
  let done = 0;
  // Revisa todo antes de descargar nada
  for (const f of files) {
    if (!SUB[f.kind]) throw new Error('Tipo de archivo no válido.');
    if (!SAFE_NAME.test(f.filename)) throw new Error('Nombre de archivo no válido: ' + f.filename);
    checkUrl(f.url);
    keep[SUB[f.kind]].add(f.filename);
  }
  // 4 descargas a la vez, con 3 intentos cada una
  const queue = files.slice();
  const one = async (f) => {
    const dir = path.join(inst, SUB[f.kind]); await fsp.mkdir(dir, { recursive: true });
    const dest = path.join(dir, f.filename);
    let ok = false;
    try { ok = !f.sha1 ? fs.existsSync(dest) : sha1(await fsp.readFile(dest)) === f.sha1; } catch (_) {}
    for (let i = 0; !ok && i < 3; i++) {
      try {
        const r = await fetch(f.url, { headers: { 'User-Agent': 'VOXEL-Launcher/0.2' } });
        if (!r.ok) throw new Error(`No se pudo descargar ${f.filename} (${r.status})`);
        const buf = Buffer.from(await r.arrayBuffer());
        if (f.sha1 && sha1(buf) !== f.sha1) throw new Error(`${f.filename} llegó dañado.`);
        await fsp.writeFile(dest + '.part', buf); await fsp.rename(dest + '.part', dest); ok = true;
      } catch (e) { if (i === 2) throw new Error(e.message + ' Revisa tu internet e inténtalo de nuevo.'); await new Promise((r) => setTimeout(r, 800 * (i + 1))); }
    }
    done += Number(f.size) || 1;
    progress(done / total, f.filename);
  };
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => { while (queue.length) await one(queue.shift()); }));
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
  // Opciones extra (solo si el perfil las eligió)
  const bool = (v) => (v ? 'true' : 'false');
  if (o.simulationDistance !== undefined) want.simulationDistance = num(o.simulationDistance, 5, 32, 12);
  if (o.particles !== undefined) want.particles = num(o.particles, 0, 2, 0);
  if (o.gamma !== undefined) want.gamma = (num(o.gamma, 0, 100, 50) / 100).toFixed(2);
  if (o.entityShadows !== undefined) want.entityShadows = bool(o.entityShadows);
  if (o.autoJump !== undefined) want.autoJump = bool(o.autoJump);
  if (o.toggleSprint !== undefined) want.toggleSprint = bool(o.toggleSprint);
  if (o.toggleCrouch !== undefined) want.toggleCrouch = bool(o.toggleCrouch);
  if (o.volMaster !== undefined) want.soundCategory_master = (num(o.volMaster, 0, 100, 100) / 100).toFixed(2);
  if (o.volMusic !== undefined) want.soundCategory_music = (num(o.volMusic, 0, 100, 100) / 100).toFixed(2);
  // Teclas: key_<id>:key.keyboard.x (las de mods también: el juego las lee al cargar el mod)
  if (o.keys && typeof o.keys === 'object') for (const [id, code] of Object.entries(o.keys).slice(0, 300)) {
    if (/^[\w.-]{3,100}$/.test(id) && /^key\.(keyboard|mouse)\.[\w.]{1,30}$/.test(String(code))) want['key_' + id] = code;
  }
  const seen = new Set();
  lines = lines.map((l) => { const k = l.split(':')[0]; if (k in want) { seen.add(k); return `${k}:${want[k]}`; } return l; });
  for (const k of Object.keys(want)) if (!seen.has(k)) lines.push(`${k}:${want[k]}`);
  await fsp.writeFile(file, lines.join('\n') + '\n');
  return { ok: true };
}

// Lee las teclas reales del perfil (las escribe Minecraft al cerrar, incluidas las de cada mod)
async function readKeys(prof) {
  const file = path.join(instanceDir(prof), 'options.txt'), out = {};
  let text = ''; try { text = await fsp.readFile(file, 'utf8'); } catch (_) { return out; }
  for (const l of text.split(/\r?\n/)) { const m = /^key_([\w.-]{3,100}):(key\.(?:keyboard|mouse)\.[\w.]{1,30})$/.exec(l.trim()); if (m) out[m[1]] = m[2]; }
  return out;
}

// Guarda la configuración fácil elegida en el launcher (config/voxel-easy.json)
async function writeEasy(prof, easy) {
  const inst = instanceDir(prof), dir = path.join(inst, 'config'); await fsp.mkdir(dir, { recursive: true });
  const txt = JSON.stringify(easy || {}, null, 2);
  if (txt.length > 20000) throw new Error('Configuración demasiado grande.');
  await fsp.writeFile(path.join(dir, 'voxel-easy.json'), txt);
  return { ok: true };
}

// ---------- Configuración fácil: escribe opciones reales en los archivos de cada mod ----------
// Busca el archivo en config/, defaultconfigs/ y en cada mundo (saves/*/serverconfig/), y solo cambia las claves pedidas.
const FMT_OK = ['properties', 'toml', 'json'];
function modConfigPaths(inst, file) {
  const base = path.basename(file), out = [];
  const add = (p2) => { if (fs.existsSync(p2) && !out.includes(p2)) out.push(p2); };
  add(path.join(inst, file.startsWith('config/') ? file : path.join('config', file)));
  add(path.join(inst, 'defaultconfigs', base));
  const saves = path.join(inst, 'saves');
  if (fs.existsSync(saves)) for (const w of fs.readdirSync(saves)) add(path.join(saves, w, 'serverconfig', base));
  return out;
}
const tomlVal = (v) => typeof v === 'boolean' || typeof v === 'number' ? String(v) : JSON.stringify(String(v));
function setLine(text, key, val, fmt) {
  const sep = fmt === 'properties' ? '=' : ' = ';
  const re = new RegExp(`^(\\s*)${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s*)=.*$`, 'm');
  const value = fmt === 'properties' ? String(val) : tomlVal(val);
  if (re.test(text)) return { text: text.replace(re, (m, ind, sp) => `${ind}${key}${fmt === 'properties' ? '' : sp}=${fmt === 'properties' ? '' : ' '}${value}`), found: true };
  if (fmt === 'properties') return { text: text + (text && !text.endsWith('\n') ? '\n' : '') + `${key}${sep}${value}\n`, found: true };
  return { text, found: false }; // en TOML no se inventan secciones: solo se cambia lo que el mod ya escribió
}
function setJson(obj, dotted, val) {
  const parts = dotted.split('.'); let o = obj;
  for (const k of parts.slice(0, -1)) { if (!o[k] || typeof o[k] !== 'object') o[k] = {}; o = o[k]; }
  o[parts[parts.length - 1]] = val;
}
async function applyModConfigs(prof, writes) {
  const inst = instanceDir(prof), applied = [], pending = [];
  if (!Array.isArray(writes) || writes.length > 40) throw new Error('Configuración no válida.');
  for (const w of writes) {
    if (!w || !FMT_OK.includes(w.fmt) || typeof w.file !== 'string' || !/^[\w./-]{3,120}$/.test(w.file) || w.file.includes('..')) continue;
    const vals = Object.entries(w.values || {}).filter(([k, v]) => /^[\w.]{1,80}$/.test(k) && ['string', 'number', 'boolean'].includes(typeof v)).slice(0, 40);
    let targets = modConfigPaths(inst, w.file);
    if (!targets.length && w.create) { const p2 = path.join(inst, w.file.startsWith('config/') ? w.file : path.join('config', w.file)); await fsp.mkdir(path.dirname(p2), { recursive: true }); await fsp.writeFile(p2, w.fmt === 'json' ? '{}' : ''); targets = [p2]; }
    if (!targets.length) { pending.push(w.file); continue; }
    let any = false;
    for (const t of targets) {
      let text = await fsp.readFile(t, 'utf8');
      if (w.fmt === 'json') {
        let obj = {}; try { obj = JSON.parse(text || '{}'); } catch (_) { obj = {}; }
        for (const [k, v] of vals) setJson(obj, k, v);
        text = JSON.stringify(obj, null, 2); any = true;
      } else {
        for (const [k, v] of vals) { const r = setLine(text, k, v, w.fmt); text = r.text; any = any || r.found; }
      }
      await fsp.writeFile(t, text);
    }
    (any ? applied : pending).push(w.file);
  }
  return { applied, pending };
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

module.exports = { applyModConfigs, ensureJava, javaMajorFor, run, checkUrl, forgeInstallerUrl, downloadInto, installForgeLike, ORIGIN, mcDir, voxelDir, instanceDir, system, installLoader, downloadFiles, writeConnect, writeOptions, readKeys, writeEasy, writeLauncherProfile, launcherCandidates, SAFE_NAME };
