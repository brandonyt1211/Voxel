// Pruebas de core.js con carpetas temporales (no toca un Minecraft real)
const os = require('os'), path = require('path'), fs = require('fs'), http = require('http'), crypto = require('crypto');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-'));
process.env.VOXEL_MC_DIR = path.join(tmp, 'mc'); process.env.VOXEL_DATA_DIR = path.join(tmp, 'voxel');
process.env.VOXEL_ALLOW_HTTP = '1';
const files = { 'sodium-1.0.jar': Buffer.from('PK\x03\x04sodium'), 'fabric-api-1.0.jar': Buffer.from('PK\x03\x04api'), 'old-1.0.jar': Buffer.from('PK\x03\x04old') };
const srv = http.createServer((q, r) => {
  if (q.url.startsWith('/downloads/')) { const p = path.join(__dirname, '..', 'public', 'downloads', path.basename(q.url)); if (fs.existsSync(p)) return r.end(fs.readFileSync(p)); }
  const f = files[path.basename(q.url)]; if (f) { r.end(f); } else { r.statusCode = 404; r.end(); }
});
let ok = 0, bad = 0; const t = (n, c, x = '') => { console.log((c ? 'OK   ' : 'FALLA') + ' ' + n + (c ? '' : ' ' + x)); c ? ok++ : bad++; };
srv.listen(0, async () => {
  const host = '127.0.0.1:' + srv.address().port; process.env.VOXEL_DL_HOSTS = host;
  process.env.VOXEL_ORIGIN = 'http://' + host;
  const core = require('./core');
  const prof = { id: 'abc123def456abc123def456', name: 'Prueba', version: '1.21.1', loader: 'fabric', ram: 6144 };
  const F = (n) => ({ kind: 'mod', url: `http://${host}/${n}`, filename: n, sha1: crypto.createHash('sha1').update(files[n]).digest('hex'), size: files[n].length });
  try {
    const l = await core.installLoader(prof);
    t('Fabric instalado', /^fabric-loader-.*-1\.21\.1$/.test(l.versionId) && fs.existsSync(path.join(tmp, 'mc', 'versions', l.versionId, l.versionId + '.json')), JSON.stringify(l));
    const v = await core.installLoader({ ...prof, loader: 'vanilla' }); t('Vanilla sin cargador', v.versionId === '1.21.1');
    await core.installLoader({ ...prof, loader: 'forge' }).then(() => t('Forge rechazado en beta', false), () => t('Forge rechazado en beta', true));
    let calls = 0;
    await core.downloadFiles(prof, [F('sodium-1.0.jar'), F('old-1.0.jar')], () => calls++);
    const md = path.join(tmp, 'voxel', 'instances', prof.id, 'mods');
    t('descarga con progreso', fs.existsSync(path.join(md, 'sodium-1.0.jar')) && calls === 2);
    fs.writeFileSync(path.join(md, 'mio-personal.jar'), 'PK');
    await core.downloadFiles(prof, [F('sodium-1.0.jar'), F('fabric-api-1.0.jar')]);
    t('quita mods que VOXEL ya no usa', !fs.existsSync(path.join(md, 'old-1.0.jar')) && fs.existsSync(path.join(md, 'fabric-api-1.0.jar')));
    t('no toca mods propios del jugador', fs.existsSync(path.join(md, 'mio-personal.jar')));
    await core.downloadFiles(prof, [{ ...F('sodium-1.0.jar'), sha1: 'f'.repeat(40) }]).then(() => t('rechaza archivo dañado', false), () => t('rechaza archivo dañado', true));
    await core.downloadFiles(prof, [{ ...F('sodium-1.0.jar'), url: 'https://evil.example/x.jar' }]).then(() => t('rechaza otros sitios', false), (e) => t('rechaza otros sitios', /no permitido/.test(e.message)));
    await core.downloadFiles(prof, [{ ...F('sodium-1.0.jar'), filename: '../../hack.jar' }]).then(() => t('rechaza rutas raras', false), () => t('rechaza rutas raras', true));
    await core.downloadFiles({ ...prof, id: '../x' }, []).then(() => t('rechaza id de perfil raro', false), () => t('rechaza id de perfil raro', true));
    await core.writeConnect(prof, 'a'.repeat(64), process.env.VOXEL_ORIGIN + '/downloads/voxel-connect-fabric-1.21.1.jar');
    const cfg = JSON.parse(fs.readFileSync(path.join(tmp, 'voxel', 'instances', prof.id, 'config', 'voxel-connect.json'), 'utf8'));
    t('VOXEL Connect instalado y vinculado', cfg.token === 'a'.repeat(64) && fs.existsSync(path.join(md, 'voxel-connect-fabric-1.21.1.jar')));
    await core.downloadFiles(prof, [F('sodium-1.0.jar')]);
    t('Connect sobrevive a la limpieza', fs.existsSync(path.join(md, 'voxel-connect-fabric-1.21.1.jar')));
    await core.writeConnect(prof, 'x', 'https://evil.example/downloads/a.jar').then(() => t('Connect solo desde VOXEL', false), () => t('Connect solo desde VOXEL', true));
    const op = path.join(tmp, 'voxel', 'instances', prof.id, 'options.txt');
    fs.writeFileSync(op, 'keyBinds:abc\nrenderDistance:4\nsoundCategory_master:0.5\n');
    await core.writeOptions(prof, { renderDistance: 16, fov: 90, lang: 'es_cl', vsync: true });
    const o = fs.readFileSync(op, 'utf8');
    t('options.txt actualizado sin borrar lo demás', /renderDistance:16/.test(o) && /fov:0.50/.test(o) && /lang:es_cl/.test(o) && /keyBinds:abc/.test(o) && /soundCategory_master:0.5/.test(o) && (o.match(/renderDistance/g) || []).length === 1, o);
    fs.mkdirSync(path.join(tmp, 'mc'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'mc', 'launcher_profiles.json'), JSON.stringify({ profiles: { otro: { name: 'Mío', type: 'custom' } }, settings: { x: 1 }, version: 3 }));
    await core.writeLauncherProfile(prof, l.versionId);
    const lp = JSON.parse(fs.readFileSync(path.join(tmp, 'mc', 'launcher_profiles.json'), 'utf8'));
    const p = lp.profiles['voxel-' + prof.id];
    t('perfil en el launcher oficial', p && p.lastVersionId === l.versionId && p.gameDir.endsWith(prof.id) && /-Xmx6144M/.test(p.javaArgs) && p.name === 'VOXEL · Prueba');
    t('conserva perfiles y ajustes del jugador', lp.profiles.otro && lp.settings.x === 1);
    t('copia de seguridad', fs.existsSync(path.join(tmp, 'mc', 'launcher_profiles.json.voxel-backup')));
    await core.writeEasy(prof, { mods: { journeymap: { values: { show_players: true } } } });
    t('config fácil guardada', JSON.parse(fs.readFileSync(path.join(tmp, 'voxel', 'instances', prof.id, 'config', 'voxel-easy.json'), 'utf8')).mods.journeymap.values.show_players === true);
    const inst = path.join(tmp, 'voxel', 'instances', prof.id);
    fs.mkdirSync(path.join(inst, 'saves', 'Mundo1', 'serverconfig'), { recursive: true });
    fs.writeFileSync(path.join(inst, 'saves', 'Mundo1', 'serverconfig', 'tombstone-server.toml'), '[player_death]\n\t#comentario\n\talways_enchant_grave_key = false\n\tgrave_in_water = true\n');
    fs.mkdirSync(path.join(inst, 'config'), { recursive: true });
    fs.writeFileSync(path.join(inst, 'config', 'waystones-common.toml'), '[teleports]\n  enableCosts = true\n[worldGen]\n  spawnInVillages = "REGULAR"\n');
    const res = await core.applyModConfigs(prof, [
      { file: 'config/voicechat/voicechat-server.properties', fmt: 'properties', create: true, values: { max_voice_distance: 64, enable_groups: false } },
      { file: 'config/sodium-options.json', fmt: 'json', create: true, values: { 'quality.weather_quality': 'FAST', 'performance.use_entity_culling': true } },
      { file: 'tombstone-server.toml', fmt: 'toml', create: false, values: { always_enchant_grave_key: true } },
      { file: 'waystones-common.toml', fmt: 'toml', create: false, values: { enableCosts: false, spawnInVillages: 'FREQUENT', journeyMap: true } },
      { file: 'ftbchunks-world.snbt', fmt: 'toml', create: false, values: { x: 1 } },
      { file: '../../evil.toml', fmt: 'toml', create: true, values: { a: 1 } }
    ]);
    const vc = fs.readFileSync(path.join(inst, 'config', 'voicechat', 'voicechat-server.properties'), 'utf8');
    t('Voice Chat escrito', /max_voice_distance=64/.test(vc) && /enable_groups=false/.test(vc), vc);
    const so = JSON.parse(fs.readFileSync(path.join(inst, 'config', 'sodium-options.json'), 'utf8'));
    t('Sodium escrito', so.quality.weather_quality === 'FAST' && so.performance.use_entity_culling === true);
    const tb = fs.readFileSync(path.join(inst, 'saves', 'Mundo1', 'serverconfig', 'tombstone-server.toml'), 'utf8');
    t('Tombstone en el mundo, sin romper el archivo', /\talways_enchant_grave_key = true/.test(tb) && /#comentario/.test(tb) && /grave_in_water = true/.test(tb), tb);
    const ws = fs.readFileSync(path.join(inst, 'config', 'waystones-common.toml'), 'utf8');
    t('Waystones escrito', /enableCosts = false/.test(ws) && /spawnInVillages = "FREQUENT"/.test(ws) && !/journeyMap/.test(ws), ws);
    t('pendientes informados', res.pending.includes('ftbchunks-world.snbt') && res.applied.includes('tombstone-server.toml'), JSON.stringify(res));
    t('no escribe fuera del perfil', !fs.existsSync(path.join(tmp, 'voxel', 'evil.toml')) && !fs.existsSync(path.join(tmp, 'evil.toml')));
    await core.downloadFiles(prof, [{ ...F('sodium-1.0.jar'), url: process.env.VOXEL_ORIGIN.replace('://', '://') + '/api/cf/dl/1/2?exp=1&sig=x', filename: 'cf-mod.jar', sha1: '' }]).then(() => t('acepta descargas firmadas de VOXEL', true), (e) => t('acepta descargas firmadas de VOXEL', /\(404\)/.test(e.message), e.message));
    await core.downloadFiles(prof, [{ ...F('sodium-1.0.jar'), url: process.env.VOXEL_ORIGIN + '/downloads/voxel-nombres-ocultos-fabric-1.21.1.jar', filename: 'puente.jar', sha1: '' }]).then(() => t('acepta mods propios de VOXEL', true), (e) => t('acepta mods propios de VOXEL', /\(404\)/.test(e.message), e.message));
    t('RAM detectada', core.system().ramMB > 500);
  } catch (e) { console.log('ERROR', e); bad++; }
    // teclas y opciones extra en options.txt
  {
    const prof2 = { id: 'keys-test', name: 'Teclas', version: '1.21.1', loader: 'fabric' };
    await core.writeOptions(prof2, { renderDistance: 10, keys: { 'key.voice_chat': 'key.keyboard.j', 'malo;rm': 'key.keyboard.x', 'iris.keybind.reload': 'nada' }, gamma: 80, toggleSprint: true, particles: 1 });
    const txt = fs.readFileSync(path.join(core.instanceDir(prof2), 'options.txt'), 'utf8');
    t('escribe teclas de mods', /^key_key\.voice_chat:key\.keyboard\.j$/m.test(txt));
    t('rechaza teclas raras', !/malo|nada/.test(txt));
    t('escribe opciones extra', /^gamma:0\.80$/m.test(txt) && /^toggleSprint:true$/m.test(txt) && /^particles:1$/m.test(txt));
    fs.appendFileSync(path.join(core.instanceDir(prof2), 'options.txt'), 'key_key.journeymap.map_toggle_alt:key.keyboard.j\n');
    const rk = await core.readKeys(prof2);
    t('lee las teclas reales', rk['key.journeymap.map_toggle_alt'] === 'key.keyboard.j' && rk['key.voice_chat'] === 'key.keyboard.j');
  }
  // modpacks: lector de zip y rutas seguras
  {
    const zlib = require('zlib');
    const mk = (files) => { const parts = [], cen = []; let off = 0; for (const [n, d] of files) { const c = zlib.deflateRawSync(d), nb = Buffer.from(n); const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(8, 8); h.writeUInt32LE(c.length, 18); h.writeUInt32LE(d.length, 22); h.writeUInt16LE(nb.length, 26); parts.push(h, nb, c); const ce = Buffer.alloc(46); ce.writeUInt32LE(0x02014b50, 0); ce.writeUInt16LE(8, 10); ce.writeUInt32LE(c.length, 20); ce.writeUInt32LE(d.length, 24); ce.writeUInt16LE(nb.length, 28); ce.writeUInt32LE(off, 42); cen.push(ce, nb); off += 30 + nb.length + c.length; } const cb = Buffer.concat(cen), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(cb.length, 12); e.writeUInt32LE(off, 16); return Buffer.concat([...parts, cb, e]); };
    const z = core.unzip(mk([['modrinth.index.json', Buffer.from(JSON.stringify({ name: 'P', versionId: '1', dependencies: { minecraft: '1.21.1', 'fabric-loader': '0.16.5' }, files: [{ path: 'mods/a.jar', downloads: ['https://cdn.modrinth.com/a.jar'], hashes: { sha1: 'x' } }, { path: '../b.jar', downloads: ['https://cdn.modrinth.com/b.jar'] }, { path: 'mods/c.jar', downloads: ['https://evil.example/c.jar'] }] }))], ['overrides/config/x.toml', Buffer.from('a=1')]]));
    const info = core.parsePack(z);
    t('lee un .mrpack', info.mc === '1.21.1' && info.loader === 'fabric' && info.loaderVersion === '0.16.5' && z.read('overrides/config/x.toml').toString() === 'a=1');
    t('el modpack no puede escribir fuera ni bajar de sitios raros', info.files.length === 1 && info.files[0].rel === 'mods/a.jar');
    t('rutas seguras', core.safeRel('config/a') === 'config/a' && !core.safeRel('../a') && !core.safeRel('C:/a') && !core.safeRel('/a') && !core.safeRel('.voxel-pack.json'));
  }
console.log(`\n${ok} OK, ${bad} fallas`); srv.close(); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(bad ? 1 : 0);
});
