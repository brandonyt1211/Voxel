// VOXEL · buscador inteligente de mods
// Entiende descripciones en español («algo para ver un mapa chico en la esquina»),
// corrige nombres mal escritos («jurnimap» → JourneyMap) y, si nada encaja,
// le pregunta a la IA de Cloudflare (si está conectada) qué mod se parece más.

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

const STOP = new Set(('quiero queria busco buscando necesito un una unos unas uno el la los las lo le les de del al a en con sin para por que q ' +
  'mod mods minecraft algo alguno alguna cosa cosas tipo como cual donde cuando me mi mis tu se sea pueda puedo poder hacer haga ' +
  'hace sirva sirve muy mas mejor bueno buena es son esta este esto y o e u ver tener tenga hay dame pon poner agregar anadir instalar juego').split(' '));

// Cada intención: palabras clave (raíces), búsqueda en inglés, mods conocidos (slug de Modrinth) y qué entendió.
// t: para qué tipo sirve (mod por defecto). Los modpacks usan la búsqueda en inglés.
const INTENTS = [
  { k: ['minimapa', 'mini mapa', 'mapa chico', 'mapa en la esquina', 'no perder', 'perderme', 'perderse', 'coordenad', 'waypoint', 'punto de ruta', 'marcar lugar'], q: ['minimap'], c: '', mods: ['journeymap', 'xaeros-minimap'], es: 'un minimapa' },
  { k: ['mapa del mundo', 'mapa grande', 'mapa completo', 'mapa', 'mapas'], q: ['world map', 'map'], c: '', mods: ['xaeros-world-map', 'journeymap'], es: 'un mapa del mundo' },
  { k: ['receta', 'crafteo', 'craftear', 'como se hace', 'como hacer', 'ver items', 'lista de items', 'buscar items', 'objetos'], q: ['recipes', 'items'], c: '', mods: ['jei', 'emi', 'rei'], es: 'ver recetas e ítems' },
  { k: ['lag', 'fps', 'rendimiento', 'optimiz', 'rapido', 'fluido', 'pc lenta', 'pc mala', 'pc vieja', 'pc pobre', 'tironea', 'se traba', 'trabado', 'congela', 'mejorar rendimiento'], q: [], c: 'optimization', mods: ['sodium', 'lithium', 'ferrite-core', 'entityculling', 'immediatelyfast', 'modernfix'], es: 'menos lag y más FPS' },
  { k: ['voz', 'hablar', 'microfono', 'proximidad', 'chat de voz', 'escuchar amigos'], q: ['voice chat', 'voice'], c: '', mods: ['simple-voice-chat', 'plasmo-voice'], es: 'chat de voz por proximidad' },
  { k: ['shader', 'sombras', 'graficos bonitos', 'graficos realistas', 'reflejos', 'agua bonita', 'iluminacion'], q: ['shaders'], c: '', mods: ['iris', 'sodium'], es: 'shaders y mejores gráficos' },
  { k: ['mochila', 'bolsa', 'mas espacio inventario', 'guardar cosas'], q: ['backpack', 'backpacks'], c: '', mods: ['sophisticated-backpacks', 'travelersbackpack'], es: 'mochilas' },
  { k: ['teletransport', 'teleport', 'tp ', 'viajar rapido', 'portal entre'], q: ['waystones', 'teleport'], c: '', mods: ['waystones'], es: 'teletransportarse' },
  { k: ['mascota', 'perro', 'gato', 'animales nuevos', 'criatura', 'bichos'], q: ['pets', 'animals'], c: '', mods: ['alexs-mobs', 'naturalist'], es: 'mascotas y animales' },
  { k: ['pokemon', 'pokemones', 'pikachu'], q: ['pokemon', 'cobblemon'], c: '', mods: ['cobblemon'], es: 'Pokémon' },
  { k: ['pistola', 'arma de fuego', 'armas de fuego', 'disparar', 'rifle', 'escopeta', 'balas'], q: ['guns', 'firearms'], c: '', mods: [], es: 'armas de fuego' },
  { k: ['espada', 'armas', 'combate', 'pelear'], q: ['swords', 'weapons'], c: '', mods: ['better-combat'], es: 'armas y combate' },
  { k: ['zombi', 'zombie', 'apocalipsis', 'infectado'], q: ['zombie', 'zombies'], c: '', mods: [], es: 'zombis' },
  { k: ['mueble', 'decoracion', 'decorar', 'sillas', 'mesas', 'casa bonita'], q: ['furniture'], c: 'decoration', mods: ['macaws-furniture', 'handcrafted', 'supplementaries'], es: 'muebles y decoración' },
  { k: ['auto', 'carro', 'coche', 'vehiculo', 'moto', 'manejar'], q: ['cars', 'vehicles'], c: '', mods: [], es: 'autos y vehículos' },
  { k: ['avion', 'volar', 'helicoptero'], q: ['aircraft', 'planes'], c: '', mods: ['immersive-aircraft'], es: 'aviones' },
  { k: ['barco', 'navegar', 'barcos'], q: ['ships', 'boats'], c: '', mods: ['small-ships'], es: 'barcos' },
  { k: ['dragon', 'dragones'], q: ['dragons', 'dragon'], c: '', mods: [], es: 'dragones' },
  { k: ['magia', 'hechizo', 'mago', 'brujeria', 'varita'], q: ['spells'], c: 'magic', mods: ['ars-nouveau', 'irons-spells-n-spellbooks'], es: 'magia y hechizos' },
  { k: ['maquina', 'tecnolog', 'fabrica', 'automatizar', 'engranaje', 'industrial', 'cables'], q: [], c: 'technology', mods: ['create'], es: 'máquinas y tecnología' },
  { k: ['comida', 'cocina', 'cocinar', 'cultivo', 'granja', 'agricultura', 'recetas de comida'], q: ['cooking', 'farming'], c: 'food', mods: ['farmers-delight'], es: 'comida y cocina' },
  { k: ['hambre', 'saturacion'], q: ['hunger'], c: '', mods: ['appleskin'], es: 'ver el hambre y la saturación' },
  { k: ['bioma', 'terreno', 'generacion de mundo', 'montana', 'paisaje', 'mundo mas bonito'], q: ['biomes'], c: 'worldgen', mods: ['terralith', 'biomes-o-plenty'], es: 'biomas y terreno nuevos' },
  { k: ['estructura', 'aldea', 'pueblo', 'mazmorra', 'dungeon', 'castillo', 'ruinas'], q: ['structures', 'dungeons'], c: '', mods: ['yungs-better-dungeons', 'towns-and-towers'], es: 'estructuras y mazmorras' },
  { k: ['talar', 'arbol completo', 'cortar arbol', 'arboles caen'], q: ['tree felling', 'timber', 'falling tree'], c: '', mods: ['fallingtree'], es: 'talar árboles completos' },
  { k: ['minar vetas', 'veta', 'minar todo', 'minar de una'], q: ['vein miner', 'veinminer'], c: '', mods: [], es: 'minar vetas enteras' },
  { k: ['baile', 'bailar', 'emote', 'gesto', 'saludar'], q: ['emotes'], c: '', mods: ['emotecraft'], es: 'bailes y gestos' },
  { k: ['zoom', 'acercar', 'catalejo', 'binocular'], q: ['zoom'], c: '', mods: ['zoomify', 'ok-zoomer'], es: 'hacer zoom' },
  { k: ['ordenar inventario', 'ordenar cofre', 'ordenar', 'organizar inventario'], q: ['inventory sorting', 'inventory'], c: '', mods: ['inventory-profiles-next', 'mouse-tweaks'], es: 'ordenar el inventario' },
  { k: ['que bloque', 'info del bloque', 'ver que es', 'informacion al mirar', 'tooltip'], q: ['waila', 'tooltip'], c: '', mods: ['jade', 'wthit'], es: 'ver qué estás mirando' },
  { k: ['antorcha en la mano', 'luz en la mano', 'luz dinamica', 'luz al caminar'], q: ['dynamic lights'], c: '', mods: ['lambdynamiclights'], es: 'luz dinámica' },
  { k: ['tumba', 'morir', 'perder items', 'muerte'], q: ['graves', 'gravestone'], c: '', mods: ['universal-graves'], es: 'no perder tus cosas al morir' },
  { k: ['nombre oculto', 'ocultar nombre', 'esconder nombre', 'nametag'], q: ['hidden names'], c: '', mods: [], es: 'ocultar nombres' },
  { k: ['animacion', 'primera persona', 'ver mi cuerpo', 'ver mis pies'], q: ['first person', 'animations'], c: '', mods: ['first-person-model', 'not-enough-animations'], es: 'animaciones y cuerpo en primera persona' },
  { k: ['fisica', 'destruccion'], q: ['physics'], c: '', mods: ['physics-mod'], es: 'física realista' },
  { k: ['ropa', 'cosmetico', 'capa', 'sombrero', 'gorro', 'accesorio'], q: ['cosmetics', 'hats'], c: '', mods: [], es: 'ropa y cosméticos' },
  { k: ['jefe', 'boss', 'enemigos fuertes'], q: ['bosses', 'boss'], c: '', mods: [], es: 'jefes y enemigos' },
  { k: ['estacion', 'invierno', 'verano', 'clima'], q: ['seasons'], c: '', mods: ['serene-seasons'], es: 'estaciones del año' },
  { k: ['sonido', 'eco', 'ambiente', 'pasos'], q: ['sounds', 'ambient'], c: '', mods: ['sound-physics-remastered', 'ambientsounds', 'presence-footsteps'], es: 'mejores sonidos' },
  { k: ['distancia lejana', 'ver lejos', 'render lejano', 'renderizado lejano', 'horizonte'], q: ['distant horizons'], c: '', mods: ['distanthorizons'], es: 'ver muy lejos' },
  { k: ['proteger', 'proteccion', 'reclamar terreno', 'claims', 'griefing', 'que no me roben'], q: ['claims', 'protection'], c: '', mods: ['open-parties-and-claims'], es: 'proteger tu terreno' },
  { k: ['economia', 'dinero', 'tienda', 'monedas', 'vender'], q: ['economy', 'shop'], c: 'economy', mods: [], es: 'economía y tiendas' },
  { k: ['dimension', 'otro mundo', 'nuevos mundos'], q: ['dimension', 'dimensions'], c: '', mods: [], es: 'nuevas dimensiones' },
  { k: ['dormir', 'saco de dormir', 'hamaca'], q: ['sleeping bag'], c: '', mods: ['comforts'], es: 'dormir en cualquier lado' },
  { k: ['cargar cofre', 'levantar', 'cargar bloques', 'llevar cofre'], q: ['carry'], c: '', mods: ['carry-on'], es: 'levantar cofres y animales' },
  { k: ['teclas', 'controles', 'choque de teclas', 'conflicto de teclas'], q: ['keybinds', 'controls'], c: '', mods: ['controlling'], es: 'ordenar los controles' },
  { k: ['menu de mods', 'lista de mods', 'configurar mods'], q: ['mod menu'], c: '', mods: ['modmenu'], es: 'ver y configurar tus mods' },
  { k: ['texturas conectadas', 'vidrio conectado', 'bordes del vidrio'], q: ['connected textures'], c: '', mods: ['continuity'], es: 'texturas conectadas' },
  { k: ['hojas caen', 'hojas que caen', 'naturaleza viva'], q: ['falling leaves', 'leaves'], c: '', mods: ['fallingleaves'], es: 'hojas que caen' },
  { k: ['saqueo', 'loot', 'botin'], q: ['loot'], c: '', mods: ['lootr'], es: 'botín en cofres' },
  { k: ['rpg', 'clases', 'subir de nivel', 'habilidades', 'niveles'], q: ['rpg', 'skills', 'classes'], c: '', mods: [], es: 'RPG con clases y niveles' },
  { k: ['terror', 'miedo', 'horror', 'susto'], q: ['horror'], c: '', mods: [], es: 'terror' },
  { k: ['skyblock', 'isla en el cielo'], q: ['skyblock'], c: '', mods: [], es: 'skyblock' },
  { k: ['misiones', 'quest'], q: ['quests'], c: '', mods: [], es: 'misiones' },
  // shaders y texturas
  { t: 'shader', k: ['realista', 'realismo'], q: [], c: 'realistic', mods: ['complementary-reimagined', 'bliss-shader'], es: 'shaders realistas' },
  { t: 'shader', k: ['ligero', 'liviano', 'pc lenta', 'pc mala', 'bajos recursos', 'sin lag', 'rapido'], q: [], c: 'potato', mods: ['makeup-ultra-fast-shader', 'sildurs-vibrant-shaders'], es: 'shaders livianos' },
  { t: 'shader', k: ['bonito', 'colores', 'vibrante', 'fantasia'], q: [], c: 'fantasy', mods: ['bsl-shaders', 'complementary-unbound'], es: 'shaders bonitos' },
  { t: 'resourcepack', k: ['realista', 'realismo', 'hd'], q: [], c: 'realistic', mods: [], es: 'texturas realistas' },
  { t: 'resourcepack', k: ['pvp', 'espadas cortas'], q: ['pvp'], c: '', mods: [], es: 'texturas para PvP' },
  { t: 'resourcepack', k: ['original', 'vanilla mejorado', 'igual pero mejor', 'parecido al original'], q: ['faithful'], c: '', mods: ['faithful-32x'], es: 'texturas como las originales pero mejores' },
  // modpacks
  { t: 'modpack', k: ['liviano', 'ligero', 'optimizado', 'pc lenta', 'rendimiento', 'fps'], q: [], c: 'optimization', mods: ['fabulously-optimized'], es: 'modpacks livianos' },
  { t: 'modpack', k: ['aventura', 'explorar'], q: [], c: 'adventure', mods: [], es: 'modpacks de aventura' },
  { t: 'modpack', k: ['tecnolog', 'maquina', 'fabrica'], q: [], c: 'technology', mods: [], es: 'modpacks de tecnología' },
  { t: 'modpack', k: ['magia'], q: [], c: 'magic', mods: [], es: 'modpacks de magia' },
  { t: 'modpack', k: ['vanilla mejorado', 'como el original', 'vanilla plus', 'casi vanilla'], q: ['vanilla'], c: '', mods: [], es: 'modpacks «vanilla+»' },
  { t: 'modpack', k: ['amigos', 'multijugador', 'servidor'], q: [], c: 'multiplayer', mods: [], es: 'modpacks para jugar con amigos' },
  { t: 'modpack', k: ['todo', 'muchos mods', 'gigante', 'kitchen'], q: [], c: 'kitchen-sink', mods: [], es: 'modpacks con de todo' }
];

// Nombres conocidos (para corregir errores de escritura)
const KNOWN = [
  ['JourneyMap', 'journeymap'], ['Xaero\'s Minimap', 'xaeros-minimap'], ['Sodium', 'sodium'], ['Lithium', 'lithium'], ['Iris Shaders', 'iris'],
  ['Just Enough Items', 'jei'], ['Roughly Enough Items', 'rei'], ['EMI', 'emi'], ['Simple Voice Chat', 'simple-voice-chat'], ['Waystones', 'waystones'],
  ['Create', 'create'], ['Farmer\'s Delight', 'farmers-delight'], ['Emotecraft', 'emotecraft'], ['Terralith', 'terralith'], ['Cobblemon', 'cobblemon'],
  ['Alex\'s Mobs', 'alexs-mobs'], ['Sophisticated Backpacks', 'sophisticated-backpacks'], ['Distant Horizons', 'distanthorizons'], ['AppleSkin', 'appleskin'],
  ['Jade', 'jade'], ['Mod Menu', 'modmenu'], ['Fabric API', 'fabric-api'], ['Biomes O\' Plenty', 'biomes-o-plenty'], ['Ars Nouveau', 'ars-nouveau'],
  ['Better Combat', 'better-combat'], ['FerriteCore', 'ferrite-core'], ['EntityCulling', 'entityculling'], ['ModernFix', 'modernfix'],
  ['Complementary Shaders', 'complementary-reimagined'], ['BSL Shaders', 'bsl-shaders'], ['Fabulously Optimized', 'fabulously-optimized'],
  ['Faithful 32x', 'faithful-32x'], ['Supplementaries', 'supplementaries'], ['Macaw\'s Furniture', 'macaws-furniture'], ['Zoomify', 'zoomify'],
  ['Controlling', 'controlling'], ['Continuity', 'continuity'], ['Lootr', 'lootr'], ['Carry On', 'carry-on'], ['Serene Seasons', 'serene-seasons'],
  ['Immersive Aircraft', 'immersive-aircraft'], ['Physics Mod', 'physics-mod'], ['Inventory Profiles Next', 'inventory-profiles-next'],
  ['LambDynamicLights', 'lambdynamiclights'], ['Hidden Names', 'hidden-names'], ['Plasmo Voice', 'plasmo-voice'], ['Chunky', 'chunky']
];

function lev(a, b) {
  if (Math.abs(a.length - b.length) > 3) return 9;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}

// «jurnimap» → JourneyMap (solo si no es un nombre exacto)
function fixName(q) {
  const c = norm(q).replace(/ /g, ''), words = norm(q).split(' ');
  if (c.length < 4 || words.length > 3) return null;
  let best = null;
  for (const [name, slug] of KNOWN) {
    const k = norm(name).replace(/ /g, '');
    if (k === c || k.startsWith(c) || c.startsWith(k)) return null; // ya está bien escrito
    const dist = lev(c, k), max = k.length <= 5 ? 1 : k.length <= 9 ? 2 : 3;
    if (dist <= max && (!best || dist < best.dist)) best = { name, slug, dist };
  }
  return best ? { name: best.name, slug: best.slug } : null;
}

function byRules(q, type) {
  const t = ' ' + norm(q) + ' ';
  let best = [];
  for (const it of INTENTS) {
    if ((it.t || 'mod') !== type && !(type === 'modpack' && !it.t)) continue;
    let score = 0;
    for (const k of it.k) {
      const kk = norm(k);
      // raíz al inicio de palabra; las cortas (≤4 letras) deben ser la palabra entera («auto» ≠ «automatizar»)
      const hit = kk.includes(' ') ? t.includes(' ' + kk + (kk.length <= 5 ? ' ' : '')) : t.includes(' ' + kk + (kk.length <= 4 ? ' ' : ''));
      if (hit) score += kk.length > 6 ? 2 : 1;
    }
    if (score) best.push({ it, score });
  }
  // para modpacks se prefiere la intención propia de modpacks
  best.sort((a, b) => b.score - a.score || (b.it.t === type) - (a.it.t === type));
  // en modpacks: primero sus propias intenciones, sin repetir la misma búsqueda
  if (type === 'modpack') { const seen = new Set(); best = best.filter((x) => { const k = JSON.stringify([x.it.q, x.it.c]); return !seen.has(k) && seen.add(k); }); }
  return best.slice(0, 2).map((x) => x.it);
}

const isDescription = (q) => norm(q).split(' ').filter((w) => w && !STOP.has(w)).length >= 2 && norm(q).split(' ').length >= 3;

async function byAI(env, q, type) {
  if (!env.AI) return null;
  const key = new Request('https://voxel.cache/smart/' + type + '/' + encodeURIComponent(norm(q).slice(0, 120)));
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  if (cache) { const hit = await cache.match(key); if (hit) return hit.json(); }
  const what = { mod: 'Minecraft mods', shader: 'Minecraft shader packs', resourcepack: 'Minecraft resource packs', modpack: 'Minecraft modpacks' }[type];
  const req = {
    max_tokens: 180, temperature: 0.2,
    messages: [
      { role: 'system', content: `You help players find ${what} on Modrinth and CurseForge. The user describes in Spanish what they want. Answer ONLY with JSON: {"es":"short Spanish summary of what they want","queries":["2-4 different English search terms of ONE or TWO words each, like the words a mod title would contain, never minecraft or mod"],"names":["up to 4 names of real, popular projects you are sure exist, or an empty list"]}. Never invent projects. No text outside the JSON.` },
      { role: 'user', content: String(q).slice(0, 200) }
    ]
  };
  // prueba modelos de Workers AI en orden (por si uno se retira)
  let out = null, lastErr = null;
  for (const model of ['@cf/meta/llama-3.1-8b-instruct-fast', '@cf/meta/llama-3.1-8b-instruct', '@cf/meta/llama-3.2-3b-instruct']) {
    try { out = await env.AI.run(model, req); if (out) break; } catch (e) { lastErr = e; }
  }
  if (!out && lastErr) throw lastErr;
  const r0 = out && (out.response ?? (out.result && out.result.response));
  const txt = typeof r0 === 'string' ? r0 : r0 && typeof r0 === 'object' ? JSON.stringify(r0) : '';
  let j; try { j = JSON.parse(txt.slice(txt.indexOf('{'), txt.lastIndexOf('}') + 1)); } catch (_) { return null; }
  const clean = (a, n, len) => (Array.isArray(a) ? a : []).map((x) => String(x).replace(/[^\p{L}\p{N} '’&:.+-]/gu, '').trim().slice(0, len)).filter(Boolean).slice(0, n);
  const res = { es: String(j.es || '').replace(/[<>]/g, '').replace(/,?\s*\d+\s*palabras?/gi, '').trim().slice(0, 60), queries: clean(j.queries, 3, 40).map((x) => x.replace(/\b(minecraft|mods?)\b/gi, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean), names: clean(j.names, 4, 50) };
  if (!res.queries.length && !res.names.length) return null;
  if (cache) await cache.put(key, new Response(JSON.stringify(res), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=604800' } }));
  return res;
}

// Palabras sueltas en español → inglés (Modrinth y CurseForge buscan en inglés)
const WORDS = Object.fromEntries(('casa:house casas:house espada:sword espadas:sword arco:bow escudo:shield armadura:armor pico:pickaxe hacha:axe cofre:chest cofres:chest cama:bed ' +
  'puerta:door puertas:door ventana:window mesa:table silla:chair lampara:lamp luz:light luces:lights fuego:fire agua:water nieve:snow lluvia:rain nubes:clouds ' +
  'flores:flowers flor:flower arbol:tree arboles:trees plantas:plants peces:fish pez:fish pesca:fishing pescar:fishing caballo:horse caballos:horses perro:dog perros:dogs ' +
  'gato:cat gatos:cats lobo:wolf oso:bear pajaros:birds aves:birds aldeano:villager aldeanos:villagers mineria:mining minar:mining minerales:ores mineral:ore ' +
  'diamante:diamond diamantes:diamond oro:gold hierro:iron cobre:copper pocion:potion pociones:potions encantamiento:enchantment encantamientos:enchantments libro:book ' +
  'libros:books brujula:compass reloj:clock tienda:shop banco:bank castillo:castle castillos:castle tren:train trenes:trains ascensor:elevator escalera:ladder ' +
  'ropa:clothes sombrero:hat alas:wings volar:flying nadar:swimming escalar:climbing gancho:grappling paracaidas:parachute cohete:rocket bomba:bomb explosivos:explosives ' +
  'canon:cannon robot:robot robots:robots computadora:computer telefono:phone celular:phone radio:radio musica:music piano:piano guitarra:guitar cocina:kitchen ' +
  'pizza:pizza frutas:fruit fruta:fruit verduras:vegetables cafe:coffee helado:ice cream chocolate:chocolate pan:bread vaca:cow vacas:cows oveja:sheep ovejas:sheep ' +
  'cerdo:pig cerdos:pigs gallina:chicken gallinas:chickens abeja:bee abejas:bees miel:honey arana:spider aranas:spiders esqueleto:skeleton fantasma:ghost fantasmas:ghosts ' +
  'demonio:demon demonios:demons angel:angel vampiro:vampire vampiros:vampires bruja:witch brujas:witches mago:wizard ninja:ninja pirata:pirate piratas:pirates ' +
  'vikingo:viking vikingos:vikings caballero:knight caballeros:knights medieval:medieval medievales:medieval futurista:futuristic espacio:space planeta:planet planetas:planets ' +
  'luna:moon oceano:ocean mar:ocean cueva:cave cuevas:caves desierto:desert selva:jungle jungla:jungle montana:mountain montanas:mountains volcan:volcano isla:island islas:islands ' +
  'ciudad:city ciudades:city carretera:road puente:bridge dinosaurio:dinosaur dinosaurios:dinosaurs tiburon:shark ballena:whale insectos:insects mariposas:butterflies ' +
  'herramientas:tools herramienta:tool armas:weapons arma:weapon granja:farm granjas:farms cultivos:crops semillas:seeds trigo:wheat arroz:rice maiz:corn tomate:tomato ' +
  'paredes:walls muros:walls techo:roof techos:roofs ladrillos:bricks madera:wood piedra:stone vidrio:glass cristal:crystal cristales:crystals gemas:gems joyas:jewelry ' +
  'anillos:rings collar:necklace magia:magic hechizos:spells varita:wand escoba:broom invisibilidad:invisibility veneno:poison sangre:blood muerte:death infierno:nether ' +
  'end:end nether:nether aldea:village pueblos:villages mazmorras:dungeons jefes:bosses mounstros:monsters monstruos:monsters criaturas:creatures mobs:mobs ' +
  'texturas:textures realista:realistic realistas:realistic bonito:pretty colores:colors interfaz:gui menu:menu chat:chat amigos:friends voz:voice camara:camera ' +
  'fotos:photos pintura:paintings cuadros:paintings estatuas:statues banderas:banners letreros:signs carteles:signs dinero:money monedas:coins ' +
  'clima:weather tormenta:storm tornado:tornado terremoto:earthquake hielo:ice lava:lava cobertura:blanket ').trim().split(/\s+/).map((x) => x.split(':')));

export async function smartSearch(env, q, type, opt = {}) {
  q = String(q || '').slice(0, 200); type = ['mod', 'shader', 'resourcepack', 'modpack'].includes(type) ? type : 'mod';
  const out = { understood: '', queries: [], cats: [], picks: [], names: [], fix: null, ai: false, canAI: false };
  if (norm(q).length < 2) return out;
  out.fix = fixName(q);
  if (out.fix) return out;
  const hits = byRules(q, type);
  if (hits.length) {
    out.understood = hits.map((h) => h.es).join(' + ');
    out.queries = [...new Set(hits.flatMap((h) => h.q))].slice(0, 4);
    out.cats = [...new Set(hits.map((h) => h.c).filter(Boolean))].slice(0, 2);
    // los mods sueltos no sirven como sugerencia de modpack
    out.picks = [...new Set(hits.filter((h) => (h.t || 'mod') === type).flatMap((h) => h.mods))].slice(0, 6);
    return out;
  }
  // palabras en español que se pueden traducir
  const words = norm(q).split(' ').filter((w) => w && !STOP.has(w));
  const tr = [...new Set(words.map((w) => WORDS[w]).filter(Boolean))];
  out.canAI = !!env.AI && words.length > 0;
  if (out.canAI && (opt.ai || (words.length >= 3 && !tr.length))) {
    try { const a = await byAI(env, q, type); if (a) { out.ai = true; out.understood = a.es; out.queries = a.queries; out.names = a.names; return out; } out.aiNote = 'sin respuesta útil'; } catch (e) { out.aiNote = String(e && e.message || e).slice(0, 160); }
  }
  if (tr.length) {
    out.understood = tr.length < words.length ? '' : words.join(' ');
    out.queries = [...(tr.length > 1 ? [tr.join(' ')] : []), ...tr].slice(0, 4);
    out.translated = true;
  }
  return out;
}
export const _test = { norm, fixName, byRules, isDescription };
