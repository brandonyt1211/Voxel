// VOXEL · abrir Minecraft directamente (sin el launcher oficial)
// Lee el JSON de la versión (y el del cargador que hereda de ella), baja librerías, assets y Java,
// y arranca el juego con tu sesión de Microsoft. Sirve para Vanilla, Fabric, Quilt, Forge y NeoForge.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const core = require('./core');

const OS = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'osx' : 'linux';
const UA = { 'User-Agent': 'VOXEL-Launcher' };
const HOSTS = /^https:\/\/([\w-]+\.)*(minecraft\.net|mojang\.com|fabricmc\.net|quiltmc\.org|minecraftforge\.net|neoforged\.net|maven\.apache\.org|repo1\.maven\.org|repo\.maven\.apache\.org|maven\.fabricmc\.net)\//;

const sha1 = (buf) => crypto.createHash('sha1').update(buf).digest('hex');
async function getJson(url) { const r = await fetch(url, { headers: UA }); if (!r.ok) throw new Error(`No se pudo descargar ${path.basename(new URL(url).pathname)} (${r.status}).`); return r.json(); }

// ¿Esta regla deja usar la librería/argumento en esta PC?
function ruleOk(rules, features = {}) {
  if (!rules || !rules.length) return true;
  let allow = false;
  for (const r of rules) {
    let match = true;
    if (r.os) {
      if (r.os.name && r.os.name !== OS) match = false;
      if (r.os.arch) { const a = r.os.arch; if (!((a === 'x86' && process.arch === 'ia32') || (a === 'x86_64' && process.arch === 'x64') || (a === 'arm64' && process.arch === 'arm64'))) match = false; }
    }
    if (r.features) for (const [k, v] of Object.entries(r.features)) if (!!features[k] !== v) match = false;
    if (match) allow = r.action === 'allow';
  }
  return allow;
}

// g:a:v[:c][@ext] → ruta de Maven
function mavenPath(name) {
  let [coords, ext] = String(name).split('@'); ext = ext || 'jar';
  const [g, a, v, c] = coords.split(':');
  if (!g || !a || !v) return null;
  return `${g.replace(/\./g, '/')}/${a}/${v}/${a}-${v}${c ? '-' + c : ''}.${ext}`;
}
const libKey = (name) => { const p = String(name).split('@')[0].split(':'); return p[0] + ':' + p[1] + (p[3] ? ':' + p[3] : ''); };

// Lee la versión y lo que hereda (Fabric/Forge heredan de la versión de Minecraft)
async function loadVersion(id, depth = 0) {
  if (!/^[\w.\-+]+$/.test(id) || depth > 4) throw new Error('Versión no válida.');
  const file = path.join(core.mcDir(), 'versions', id, id + '.json');
  let j;
  try { j = JSON.parse(await fsp.readFile(file, 'utf8')); } catch (_) {
    const man = await getJson('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json');
    const v = man.versions.find((x) => x.id === id);
    if (!v) throw new Error(`No encontré la versión ${id}.`);
    j = await getJson(v.url);
    await fsp.mkdir(path.dirname(file), { recursive: true }); await fsp.writeFile(file, JSON.stringify(j));
  }
  if (!j.inheritsFrom) { j.jarId = j.id; return j; }
  const p = await loadVersion(j.inheritsFrom, depth + 1);
  const pa = p.arguments || {}, ca = j.arguments || {};
  return {
    ...p, ...j,
    jarId: p.jarId,
    libraries: [...(j.libraries || []), ...(p.libraries || [])],
    arguments: (p.arguments || j.arguments) ? { game: [...(pa.game || []), ...(ca.game || [])], jvm: [...(pa.jvm || []), ...(ca.jvm || [])] } : undefined,
    minecraftArguments: j.minecraftArguments || p.minecraftArguments,
    mainClass: j.mainClass || p.mainClass,
    assetIndex: j.assetIndex || p.assetIndex, assets: j.assets || p.assets,
    downloads: p.downloads, logging: j.logging || p.logging,
    javaVersion: j.javaVersion || p.javaVersion, type: p.type || j.type
  };
}

// Descarga una lista {file, url, sha1, size} con varios a la vez
async function fetchAll(list, conc, progress, label) {
  const todo = [];
  for (const f of list) {
    try { const st = await fsp.stat(f.file); if (f.size ? st.size === f.size : st.size > 0) continue; } catch (_) {}
    todo.push(f);
  }
  let done = 0; const q = todo.slice();
  const one = async (f) => {
    if (!HOSTS.test(f.url)) throw new Error('Descarga no permitida: ' + f.url);
    for (let i = 0; ; i++) {
      try {
        const r = await fetch(f.url, { headers: UA });
        if (!r.ok) throw new Error(`${path.basename(f.file)} (${r.status})`);
        const buf = Buffer.from(await r.arrayBuffer());
        if (f.sha1 && sha1(buf) !== f.sha1) throw new Error(`${path.basename(f.file)} llegó dañado`);
        await fsp.mkdir(path.dirname(f.file), { recursive: true });
        await fsp.writeFile(f.file + '.part', buf); await fsp.rename(f.file + '.part', f.file);
        break;
      } catch (e) { if (i >= 2) throw new Error('No se pudo descargar ' + e.message + '. Revisa tu internet.'); await new Promise((r) => setTimeout(r, 700 * (i + 1))); }
    }
    done++; if (done % 10 === 0 || done === todo.length) progress(done / todo.length, `${label}: ${done}/${todo.length}`);
  };
  await Promise.all(Array.from({ length: Math.min(conc, q.length) }, async () => { while (q.length) await one(q.shift()); }));
  return todo.length;
}

async function prepare(versionId, progress = () => {}) {
  const mc = core.mcDir(), libDir = path.join(mc, 'libraries');
  progress(0.02, 'Leyendo la versión…');
  const v = await loadVersion(versionId);
  // jar del juego
  const jarFile = path.join(mc, 'versions', v.jarId, v.jarId + '.jar');
  const client = v.downloads && v.downloads.client;
  const files = [];
  if (client) files.push({ file: jarFile, url: client.url, sha1: client.sha1, size: client.size });
  // librerías (las del cargador primero; sin repetir)
  const seen = new Set(), cp = [], natives = [];
  for (const lib of v.libraries || []) {
    if (!lib.name || !ruleOk(lib.rules)) continue;
    const art = lib.downloads && lib.downloads.artifact;
    const nat = lib.natives && lib.natives[OS] ? lib.natives[OS].replace('${arch}', process.arch === 'ia32' ? '32' : '64') : null;
    if (nat) {
      const c = lib.downloads && lib.downloads.classifiers && lib.downloads.classifiers[nat];
      if (c) { const file = path.join(libDir, c.path); files.push({ file, url: c.url, sha1: c.sha1, size: c.size }); natives.push({ file, exclude: (lib.extract && lib.extract.exclude) || [] }); }
      if (!art) continue;
    }
    const key = libKey(lib.name); if (seen.has(key)) continue; seen.add(key);
    const rel = art && art.path ? art.path : mavenPath(lib.name); if (!rel) continue;
    const file = path.join(libDir, rel);
    const url = art ? art.url : (lib.url || 'https://libraries.minecraft.net/').replace(/\/?$/, '/') + rel;
    if (url) files.push({ file, url, sha1: art && art.sha1, size: art && art.size });
    cp.push(file);
  }
  progress(0.05, `Revisando ${files.length} archivos del juego…`);
  await fetchAll(files, 8, (x, t) => progress(0.05 + x * 0.35, t), 'Librerías');
  for (const f of cp) if (!fs.existsSync(f)) throw new Error('Falta una librería: ' + path.basename(f) + '. Reinstala el cargador.');
  // assets (sonidos, idiomas, texturas)
  const ai = v.assetIndex; const assetsDir = path.join(mc, 'assets');
  let virtual = assetsDir;
  if (ai) {
    const idxFile = path.join(assetsDir, 'indexes', ai.id + '.json');
    await fetchAll([{ file: idxFile, url: ai.url, sha1: ai.sha1, size: ai.size }], 1, () => {}, 'Índice');
    const idx = JSON.parse(await fsp.readFile(idxFile, 'utf8'));
    const objs = Object.entries(idx.objects || {}).map(([name, o]) => ({ name, file: path.join(assetsDir, 'objects', o.hash.slice(0, 2), o.hash), url: `https://resources.download.minecraft.net/${o.hash.slice(0, 2)}/${o.hash}`, sha1: o.hash, size: o.size }));
    progress(0.42, 'Revisando sonidos y texturas…');
    await fetchAll(objs, 16, (x, t) => progress(0.42 + x * 0.45, t), 'Assets');
    if (idx.virtual || idx.map_to_resources) {   // versiones antiguas
      virtual = path.join(assetsDir, 'virtual', ai.id);
      for (const o of objs) { const dst = path.join(virtual, o.name); if (!fs.existsSync(dst)) { await fsp.mkdir(path.dirname(dst), { recursive: true }); await fsp.copyFile(o.file, dst); } }
    }
  }
  // configuración de registros (log4j)
  let logArg = null;
  const lc = v.logging && v.logging.client;
  if (lc && lc.file) {
    const lf = path.join(assetsDir, 'log_configs', lc.file.id);
    await fetchAll([{ file: lf, url: lc.file.url, sha1: lc.file.sha1, size: lc.file.size }], 1, () => {}, 'Registro');
    logArg = lc.argument.replace('${path}', lf);
  }
  // nativos (versiones antiguas: se extraen)
  const nd = path.join(core.voxelDir(), 'natives', v.id);
  if (natives.length) {
    await fsp.rm(nd, { recursive: true, force: true }); await fsp.mkdir(nd, { recursive: true });
    for (const n of natives) {
      const z = core.unzip(await fsp.readFile(n.file));
      for (const name of z.names) {
        if (name.endsWith('/') || n.exclude.some((e) => name.startsWith(e)) || name.startsWith('META-INF/')) continue;
        const rel = core.safeRel(name); if (!rel) continue;
        const dst = path.join(nd, rel); await fsp.mkdir(path.dirname(dst), { recursive: true }); await fsp.writeFile(dst, z.read(name));
      }
    }
  } else await fsp.mkdir(nd, { recursive: true });
  if (fs.existsSync(jarFile)) cp.push(jarFile);
  return { v, cp, libDir, assetsDir, virtual, nd, logArg };
}

// Arma el comando y abre el juego. auth = { name, uuid, access }
async function launch(prof, versionId, auth, opts = {}, progress = () => {}) {
  if (!auth || !auth.access || !/^[0-9a-f-]{32,36}$/i.test(auth.uuid || '') || !/^\w{3,16}$/.test(auth.name || '')) throw new Error('Inicia sesión con Microsoft para jugar.');
  const p = await prepare(versionId, progress);
  const { v } = p;
  progress(0.9, `Preparando Java ${(v.javaVersion && v.javaVersion.majorVersion) || 8}…`);
  let java = await core.ensureJava((v.javaVersion && v.javaVersion.majorVersion) || 8, (m) => progress(0.9, m));
  if (OS === 'windows') { const w = path.join(path.dirname(java), 'javaw.exe'); if (fs.existsSync(w)) java = w; }
  const inst = core.instanceDir(prof); await fsp.mkdir(inst, { recursive: true });
  const ram = Math.min(32768, Math.max(1024, Number(prof.ram) || 4096));
  const vars = {
    auth_player_name: auth.name, auth_uuid: auth.uuid.replace(/-/g, ''), auth_access_token: auth.access, auth_session: `token:${auth.access}:${auth.uuid}`,
    auth_xuid: auth.xuid || '0', clientid: '', user_type: 'msa', user_properties: '{}',
    version_name: v.id, version_type: 'VOXEL', game_directory: inst, assets_root: p.assetsDir, game_assets: p.virtual,
    assets_index_name: v.assetIndex ? v.assetIndex.id : (v.assets || 'legacy'),
    natives_directory: p.nd, launcher_name: 'VOXEL', launcher_version: opts.appVersion || '1',
    classpath: p.cp.join(path.delimiter), classpath_separator: path.delimiter, library_directory: p.libDir
  };
  const sub = (s) => String(s).replace(/\$\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
  const expand = (list) => {
    const out = [];
    for (const a of list || []) {
      if (typeof a === 'string') out.push(sub(a));
      else if (a && ruleOk(a.rules, {})) for (const x of [].concat(a.value)) out.push(sub(x));
    }
    return out;
  };
  const jvm = [
    `-Xmx${ram}M`, `-Xms${Math.min(ram, 2048)}M`, '-XX:+UseG1GC', '-XX:+ParallelRefProcEnabled', '-XX:MaxGCPauseMillis=200', '-XX:+UnlockExperimentalVMOptions', '-XX:+DisableExplicitGC', '-XX:G1NewSizePercent=30', '-XX:G1MaxNewSizePercent=40', '-XX:G1HeapRegionSize=8M',
    '-Dlog4j2.formatMsgNoLookups=true',
    ...(v.arguments && v.arguments.jvm ? expand(v.arguments.jvm) : [`-Djava.library.path=${p.nd}`, '-cp', vars.classpath]),
    ...(p.logArg ? [p.logArg] : [])
  ];
  if (OS === 'osx' && !jvm.includes('-XstartOnFirstThread') && !(v.arguments && v.arguments.jvm)) jvm.unshift('-XstartOnFirstThread');
  const game = v.arguments && v.arguments.game ? expand(v.arguments.game) : String(v.minecraftArguments || '').split(' ').filter(Boolean).map(sub);
  if (opts.server && /^[\w.\-]+(:\d{1,5})?$/.test(opts.server)) { const [h, pt] = opts.server.split(':'); game.push('--server', h, '--port', pt || '25565'); }
  const args = [...jvm, v.mainClass, ...game];
  // registro del arranque (sin el token)
  const logs = path.join(inst, 'logs'); await fsp.mkdir(logs, { recursive: true });
  const logFile = path.join(logs, 'voxel-arranque.log');
  await fsp.writeFile(logFile, `[VOXEL] ${new Date().toISOString()} ${v.id}\n[VOXEL] ${java} ${args.map((a) => (a === auth.access ? '<token>' : a)).join(' ')}\n\n`);
  const out = fs.openSync(logFile, 'a');
  progress(0.97, '¡Abriendo Minecraft!');
  const child = spawn(java, args, { cwd: inst, detached: true, stdio: ['ignore', out, out], windowsHide: false });
  fs.closeSync(out);
  // si se cierra solo en los primeros segundos, es un error: lo contamos
  return await new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn) => { if (!settled) { settled = true; fn(); } };
    child.on('error', (e) => done(() => reject(new Error('No se pudo abrir Java: ' + e.message))));
    child.on('exit', async (code) => {
      if (opts.onExit) opts.onExit(code);
      if (settled) return;
      let tail = ''; try { tail = (await fsp.readFile(logFile, 'utf8')).split('\n').slice(-25).join('\n'); } catch (_) {}
      done(() => { const e = new Error(code === 0 ? 'Minecraft se cerró.' : 'Minecraft se cerró al abrir. Revisa los mods del perfil.'); e.tail = tail; e.log = logFile; reject(e); });
    });
    setTimeout(() => done(() => { child.unref(); resolve({ ok: true, pid: child.pid, log: logFile }); }), opts.waitMs || 12000);
  });
}

module.exports = { launch, prepare, loadVersion, ruleOk, mavenPath };
