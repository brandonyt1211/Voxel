// VOXEL Launcher · modo servidor: crea y corre un servidor de Minecraft en tu PC
// Tipos: Vanilla, Fabric, Paper (plugins), Forge y NeoForge. Tus amigos entran por el túnel de VOXEL.
'use strict';
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const core = require('./core');

const TYPES = ['vanilla', 'fabric', 'paper', 'forge', 'neoforge'];
const SID = /^[a-f0-9]{12}$/;
const JAR_HOSTS = ['piston-meta.mojang.com', 'piston-data.mojang.com', 'launchermeta.mojang.com', 'meta.fabricmc.net', 'fill.papermc.io', 'fill-data.papermc.io', 'api.papermc.io'];
const ua = { 'User-Agent': 'VOXEL-Launcher/0.3 (servidor)' };

const root = () => path.join(core.voxelDir(), 'servers');
function dirOf(id) { if (!SID.test(String(id))) throw new Error('Servidor no válido.'); return path.join(root(), id); }
const cfgFile = (id) => path.join(dirOf(id), 'voxel-server.json');

function cleanCfg(c, old = {}) {
  const n = (v, a, z, d) => { const x = Number(v); return Number.isFinite(x) ? Math.min(z, Math.max(a, Math.round(x))) : d; };
  const pick = (v, list, d) => (list.includes(v) ? v : d);
  const version = /^\d+\.\d+(\.\d+)?$/.test(String(c.version)) ? String(c.version) : old.version || '1.21.1';
  return {
    id: old.id, name: String(c.name ?? old.name ?? 'Mi servidor').replace(/[\r\n]/g, ' ').slice(0, 40) || 'Mi servidor',
    version, type: pick(c.type ?? old.type, TYPES, 'paper'),
    ram: n(c.ram ?? old.ram, 1024, 32768, 4096), port: n(c.port ?? old.port, 1025, 65535, 25565),
    online: (c.online ?? old.online) !== false, maxPlayers: n(c.maxPlayers ?? old.maxPlayers, 1, 200, 10),
    gamemode: pick(c.gamemode ?? old.gamemode, ['survival', 'creative', 'adventure', 'spectator'], 'survival'),
    difficulty: pick(c.difficulty ?? old.difficulty, ['peaceful', 'easy', 'normal', 'hard'], 'normal'),
    pvp: (c.pvp ?? old.pvp) !== false, whitelist: !!(c.whitelist ?? old.whitelist), commandBlocks: !!(c.commandBlocks ?? old.commandBlocks),
    motd: String(c.motd ?? old.motd ?? 'Servidor de VOXEL').replace(/[\r\n]/g, ' ').slice(0, 59),
    seed: String(c.seed ?? old.seed ?? '').replace(/[\r\n]/g, '').slice(0, 40),
    eula: !!(c.eula ?? old.eula), profileId: String(c.profileId ?? old.profileId ?? '').slice(0, 40),
    createdAt: old.createdAt || Date.now()
  };
}
async function readCfg(id) { return JSON.parse(await fsp.readFile(cfgFile(id), 'utf8')); }
async function list() {
  await fsp.mkdir(root(), { recursive: true });
  const out = [];
  for (const d of await fsp.readdir(root())) if (SID.test(d)) { try { const c = await readCfg(d); out.push({ ...c, installed: fs.existsSync(path.join(dirOf(d), '.voxel-run.json')), running: running.has(d) }); } catch (_) {} }
  return out.sort((a, b) => b.createdAt - a.createdAt);
}
async function create(c) {
  const id = crypto.randomBytes(6).toString('hex');
  const cfg = cleanCfg(c, { id }); cfg.id = id;
  await fsp.mkdir(dirOf(id), { recursive: true });
  await fsp.writeFile(cfgFile(id), JSON.stringify(cfg, null, 2));
  return cfg;
}
async function update(id, c) {
  const old = await readCfg(id);
  const cfg = cleanCfg(c, old); cfg.id = id;
  // si cambia el tipo o la versión, hay que volver a instalar
  if (cfg.type !== old.type || cfg.version !== old.version) await fsp.rm(path.join(dirOf(id), '.voxel-run.json'), { force: true });
  await fsp.writeFile(cfgFile(id), JSON.stringify(cfg, null, 2));
  return cfg;
}
async function remove(id) {
  if (running.has(id)) throw new Error('Apaga el servidor antes de borrarlo.');
  await fsp.rm(dirOf(id), { recursive: true, force: true });
  return { ok: true };
}

// ---------- instalar el núcleo del servidor ----------
async function getJson(url) { const r = await fetch(url, { headers: ua }); if (!r.ok) throw new Error(`No se pudo leer ${new URL(url).host} (${r.status})`); return r.json(); }
async function downloadJar(url, dest, check) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || !JAR_HOSTS.includes(u.host)) throw new Error('Origen de descarga no permitido: ' + u.host);
  const r = await fetch(u, { headers: ua }); if (!r.ok) throw new Error(`No se pudo descargar el servidor (${r.status}).`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (check && crypto.createHash(check.algo).update(buf).digest('hex') !== check.hash) throw new Error('El archivo del servidor llegó dañado. Inténtalo de nuevo.');
  if (buf[0] !== 0x50 || buf[1] !== 0x4b) throw new Error('El archivo del servidor no es válido.');
  await fsp.writeFile(dest + '.part', buf); await fsp.rename(dest + '.part', dest);
}
async function install(id, log = () => {}) {
  const cfg = await readCfg(id), dir = dirOf(id), mc = cfg.version;
  await fsp.mkdir(dir, { recursive: true });
  const jar = path.join(dir, 'server.jar');
  let runInfo;
  if (cfg.type === 'vanilla') {
    log('Buscando el servidor oficial de Mojang…');
    const man = await getJson('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json');
    const v = man.versions.find((x) => x.id === mc); if (!v) throw new Error(`Minecraft ${mc} no existe.`);
    const vj = await getJson(v.url); const d = vj.downloads && vj.downloads.server;
    if (!d) throw new Error(`Mojang no tiene servidor para ${mc}.`);
    log(`Descargando el servidor de Minecraft ${mc}…`); await downloadJar(d.url, jar, { algo: 'sha1', hash: d.sha1 });
    runInfo = { args: ['-jar', 'server.jar', 'nogui'], label: `Vanilla ${mc}` };
  } else if (cfg.type === 'fabric') {
    log('Buscando Fabric…');
    const loaders = await getJson(`https://meta.fabricmc.net/v2/versions/loader/${mc}`); if (!loaders.length) throw new Error(`Fabric no está disponible para ${mc}.`);
    const lv = (loaders.find((l) => l.loader.stable !== false) || loaders[0]).loader.version;
    const inst = await getJson('https://meta.fabricmc.net/v2/versions/installer'); const iv = (inst.find((i) => i.stable) || inst[0]).version;
    log(`Descargando Fabric ${lv} para ${mc}…`);
    await downloadJar(`https://meta.fabricmc.net/v2/versions/loader/${mc}/${lv}/${iv}/server/jar`, jar);
    runInfo = { args: ['-jar', 'server.jar', 'nogui'], label: `Fabric ${lv}` };
  } else if (cfg.type === 'paper') {
    log('Buscando Paper…');
    let url, hash;
    try {
      const b = await getJson(`https://fill.papermc.io/v3/projects/paper/versions/${mc}/builds/latest`);
      const d = b.downloads && b.downloads['server:default']; url = d.url; hash = d.checksums && d.checksums.sha256;
    } catch (_) {
      const bs = await getJson(`https://api.papermc.io/v2/projects/paper/versions/${mc}/builds`);
      const b = bs.builds[bs.builds.length - 1]; if (!b) throw new Error(`Paper no está disponible para ${mc}.`);
      url = `https://api.papermc.io/v2/projects/paper/versions/${mc}/builds/${b.build}/downloads/${b.downloads.application.name}`; hash = b.downloads.application.sha256;
    }
    log(`Descargando Paper ${mc}…`); await downloadJar(url, jar, hash ? { algo: 'sha256', hash } : null);
    runInfo = { args: ['-jar', 'server.jar', 'nogui'], label: `Paper ${mc}` };
  } else {
    // Forge / NeoForge: su instalador oficial con --installServer (Minecraft 1.17 o más nuevo)
    const minor = Number(mc.split('.')[1]); if (minor < 17) throw new Error('El servidor Forge de VOXEL funciona desde Minecraft 1.17.');
    const neo = cfg.type === 'neoforge';
    const { url, ver } = await core.forgeInstallerUrl(mc, neo);
    const java = await core.ensureJava(core.javaMajorFor(mc), log);
    const instJar = path.join(dir, 'installer.jar');
    log(`Descargando el instalador de ${neo ? 'NeoForge' : 'Forge'} ${ver}…`);
    const r = await fetch(url, { headers: ua }); if (!r.ok) throw new Error('No se pudo descargar el instalador.');
    await fsp.writeFile(instJar, Buffer.from(await r.arrayBuffer()));
    log('Instalando (1 o 2 minutos)…');
    await core.run(java, ['-jar', instJar, '--installServer', dir], (l) => { if (/Task:|Downloading|Processor/.test(l)) log(l.trim().slice(0, 90)); }, { cwd: dir });
    await fsp.rm(instJar, { force: true }); await fsp.rm(path.join(dir, 'installer.jar.log'), { force: true });
    const argsFile = path.join('libraries', neo ? `net/neoforged/neoforge/${ver}` : `net/minecraftforge/forge/${mc}-${ver}`, process.platform === 'win32' ? 'win_args.txt' : 'unix_args.txt');
    if (!fs.existsSync(path.join(dir, argsFile))) throw new Error('El instalador no dejó el servidor listo. Vuelve a intentarlo.');
    runInfo = { args: ['@' + argsFile, 'nogui'], label: `${neo ? 'NeoForge' : 'Forge'} ${ver}` };
  }
  await fsp.writeFile(path.join(dir, '.voxel-run.json'), JSON.stringify(runInfo));
  log('Servidor instalado ✓');
  return runInfo;
}

// ---------- server.properties y EULA ----------
async function writeProps(cfg) {
  const dir = dirOf(cfg.id), f = path.join(dir, 'server.properties');
  let lines = []; try { lines = (await fsp.readFile(f, 'utf8')).split(/\r?\n/); } catch (_) {}
  const want = {
    'server-port': cfg.port, 'server-ip': '', 'online-mode': cfg.online, 'max-players': cfg.maxPlayers, gamemode: cfg.gamemode, difficulty: cfg.difficulty,
    pvp: cfg.pvp, 'white-list': cfg.whitelist, 'enforce-whitelist': cfg.whitelist, 'enable-command-block': cfg.commandBlocks, motd: cfg.motd.replace(/\\/g, '')
  };
  if (cfg.seed && !fs.existsSync(path.join(dir, 'world'))) want['level-seed'] = cfg.seed;
  const seen = new Set();
  lines = lines.map((l) => { const k = l.split('=')[0]; if (k in want) { seen.add(k); return `${k}=${want[k]}`; } return l; }).filter((l, i, a) => l || i < a.length - 1);
  for (const k of Object.keys(want)) if (!seen.has(k)) lines.push(`${k}=${want[k]}`);
  await fsp.writeFile(f, lines.join('\n') + '\n');
  // El EULA solo se acepta si el dueño marcó la casilla en el launcher
  await fsp.writeFile(path.join(dir, 'eula.txt'), `# Aceptado desde VOXEL por el dueño del servidor (https://aka.ms/MinecraftEULA)\neula=${cfg.eula ? 'true' : 'false'}\n`);
}

// ---------- mods y plugins ----------
async function downloadAddons(id, files, progress = () => {}) {
  const cfg = await readCfg(id), dir = dirOf(id);
  const sub = cfg.type === 'paper' ? 'plugins' : 'mods';
  const managedFile = path.join(dir, '.voxel-managed.json');
  let managed = []; try { managed = JSON.parse(await fsp.readFile(managedFile, 'utf8')); } catch (_) {}
  for (const f of files) { if (!core.SAFE_NAME.test(f.filename)) throw new Error('Nombre no válido: ' + f.filename); core.checkUrl(f.url); }
  const keep = new Set(files.map((f) => f.filename));
  await core.downloadInto(path.join(dir, sub), files, progress);
  for (const name of managed) if (!keep.has(name) && core.SAFE_NAME.test(name)) await fsp.rm(path.join(dir, sub, name), { force: true });
  await fsp.writeFile(managedFile, JSON.stringify([...keep]));
  return { ok: true, count: files.length };
}

// ---------- encender, consola, apagar ----------
const running = new Map(); // id -> { proc, players:Set, ready }
const bus = new EventEmitter();
async function start(id, log = () => {}) {
  if (running.has(id)) return { ok: true };
  const cfg = await readCfg(id), dir = dirOf(id);
  if (!cfg.eula) throw new Error('Para encender el servidor tienes que aceptar el EULA de Minecraft.');
  let runInfo; try { runInfo = JSON.parse(await fsp.readFile(path.join(dir, '.voxel-run.json'), 'utf8')); } catch (_) { runInfo = await install(id, log); }
  await writeProps(cfg);
  const java = await core.ensureJava(core.javaMajorFor(cfg.version), log);
  const jvm = [`-Xmx${cfg.ram}M`, `-Xms${Math.min(cfg.ram, 2048)}M`, '-XX:+UseG1GC', '-XX:+ParallelRefProcEnabled', '-XX:MaxGCPauseMillis=200', '-XX:+DisableExplicitGC'];
  const proc = spawn(java, [...jvm, ...runInfo.args], { cwd: dir, windowsHide: true });
  const st = { proc, players: new Set(), ready: false, port: cfg.port };
  running.set(id, st);
  let buf = '';
  const onData = (d) => {
    buf += d.toString(); const lines = buf.split(/\r?\n/); buf = lines.pop();
    for (const l of lines) {
      let m;
      if (!st.ready && /Done \([\d.,]+s\)!/.test(l)) { st.ready = true; bus.emit('state', id, 'ready'); }
      if ((m = /: (\w{3,16}) joined the game/.exec(l))) { st.players.add(m[1]); bus.emit('players', id, [...st.players]); }
      if ((m = /: (\w{3,16}) left the game/.exec(l))) { st.players.delete(m[1]); bus.emit('players', id, [...st.players]); }
      if (/You need to agree to the EULA/.test(l)) bus.emit('line', id, '⚠ Falta aceptar el EULA en el launcher.');
      if (/FAILED TO BIND TO PORT/i.test(l)) bus.emit('line', id, `⚠ El puerto ${cfg.port} está ocupado: cámbialo en los ajustes del servidor.`);
      bus.emit('line', id, l);
    }
  };
  proc.stdout.on('data', onData); proc.stderr.on('data', onData);
  proc.on('error', (e) => bus.emit('line', id, 'Error: ' + e.message));
  proc.on('close', (code) => { running.delete(id); bus.emit('state', id, 'stopped', code); });
  bus.emit('state', id, 'starting');
  return { ok: true };
}
function command(id, text) {
  const st = running.get(id); if (!st) throw new Error('El servidor está apagado.');
  const t = String(text || '').replace(/[\r\n]/g, ' ').replace(/^\//, '').slice(0, 300); if (!t) return { ok: true };
  st.proc.stdin.write(t + '\n'); return { ok: true };
}
function stop(id) {
  const st = running.get(id); if (!st) return { ok: true };
  try { st.proc.stdin.write('stop\n'); } catch (_) {}
  setTimeout(() => { if (running.get(id) === st) try { st.proc.kill(); } catch (_) {} }, 40000);
  return { ok: true };
}
const status = (id) => { const st = running.get(id); return st ? { running: true, ready: st.ready, players: [...st.players], port: st.port } : { running: false }; };
function stopAll() { for (const id of running.keys()) stop(id); }

module.exports = { TYPES, list, create, update, remove, install, start, stop, command, status, downloadAddons, writeProps, bus, stopAll, dirOf, cleanCfg };
