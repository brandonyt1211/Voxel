// VOXEL · Worker de Cloudflare
import { smartSearch } from './smart.js';
import { PROVIDERS, isEnabled, enabledList, start as oauthStart, finish as oauthFinish, refreshMinecraft, OAuthError } from './oauth.js';
// Sirve la web (carpeta public/) y la API (/api/...) que usan la web, el launcher y el mod.

const DAY = 86400000;
const WEB_SESSION_DAYS = 30;
const DEVICE_SESSION_DAYS = 180;
const ONLINE_MS = 150000;           // 2,5 min sin señal = desconectado
const PBKDF2_ITER = 60000;
const AVATAR_MAX = 1_500_000;       // bytes (los GIF animados son los más pesados)
const NAME_RE = /^[A-Za-z0-9_]{3,16}$/;
let ADMINS = [];
const THEMES = ['', 'medianoche', 'bosque', 'oceano', 'nether', 'end', 'claro'];
const FOUNDER_UNTIL = Date.UTC(2027, 3, 1);
const isAdmin = (u) => !!u && (u.role === 'admin' || ADMINS.includes(String(u.name).toLowerCase()));
function badgesOf(u) {
  const b = [];
  if (isAdmin(u)) b.push('admin');
  if (u.premium) b.push('premium');
  if (u.created_at < FOUNDER_UNTIL) b.push('fundador');
  b.push('jugador');
  return b;
}
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/;

export default {
  async fetch(req, env, ctx) {
    ADMINS = String(env.ADMIN_USERS || '').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean);
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    try {
      const res = await route(req, env, url, ctx);
      return withHeaders(res);
    } catch (e) {
      if (e instanceof HttpError) return withHeaders(json({ error: e.message }, e.status));
      console.error(e && e.stack || e);
      return withHeaders(json({ error: 'Error del servidor. Inténtalo de nuevo.' }, 500));
    }
  },
  // Limpieza diaria (cron en wrangler.jsonc)
  async scheduled(_ev, env) {
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
      env.DB.prepare('DELETE FROM device_codes WHERE expires_at < ?').bind(now),
      env.DB.prepare('DELETE FROM attempts WHERE at < ?').bind(now - DAY),
      env.DB.prepare('DELETE FROM activity WHERE day < ?').bind(Math.floor(now / DAY) - 120),
      env.DB.prepare("DELETE FROM invites WHERE created_at < ?").bind(now - 7 * DAY),
      env.DB.prepare('DELETE FROM mc_challenges WHERE created_at < ?').bind(now - DAY)
    ]);
  }
};

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const fail = (status, msg) => { throw new HttpError(status, msg); };
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers } });
function withHeaders(res) {
  const h = new Headers(res.headers);
  h.set('X-Content-Type-Options', 'nosniff');
  h.set('Referrer-Policy', 'same-origin');
  if (!h.has('Cache-Control')) h.set('Cache-Control', 'no-store');
  return new Response(res.body, { status: res.status, headers: h });
}

// ---------- Utilidades ----------
const enc = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const hex = (buf) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');
const rand = (n) => crypto.getRandomValues(new Uint8Array(n));
const newId = () => hex(rand(12));
const sha256 = async (s) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sin 0/O ni 1/I
const randCode = (n) => [...rand(n)].map((x) => CODE_CHARS[x % CODE_CHARS.length]).join('');

async function hashPassword(pass, saltB64, iter) {
  const salt = saltB64 ? Uint8Array.from(atob(saltB64), (c) => c.charCodeAt(0)) : rand(16);
  const key = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256);
  return { hash: b64(bits), salt: b64(salt), iter };
}
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0;
}

async function body(req) {
  const ct = req.headers.get('Content-Type') || '';
  if (!ct.includes('application/json')) fail(415, 'Formato no válido.');
  const text = await req.text();
  if (text.length > 4_500_000) fail(413, 'Los datos son demasiado grandes.');
  try { return JSON.parse(text || '{}'); } catch (_) { fail(400, 'Datos no válidos.'); }
}
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// Límite de intentos: n por ventana de ms
async function limit(env, key, n, ms) {
  const now = Date.now();
  const row = await env.DB.prepare('SELECT COUNT(*) AS c FROM attempts WHERE key = ? AND at > ?').bind(key, now - ms).first();
  if (row.c >= n) fail(429, 'Demasiados intentos. Espera unos minutos.');
  await env.DB.prepare('INSERT INTO attempts (key, at) VALUES (?, ?)').bind(key, now).run();
}
const ipOf = (req) => req.headers.get('CF-Connecting-IP') || 'local';

// ---------- Sesiones ----------
function cookieOf(req, name) {
  const m = (req.headers.get('Cookie') || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  return m ? decodeURIComponent(m[1]) : null;
}
const sessionCookie = (token, days, secure) => `vx_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${days * 86400}${secure ? '; Secure' : ''}`;

async function createSession(env, userId, kind, deviceName = '') {
  const token = hex(rand(32)), now = Date.now(), days = kind === 'web' ? WEB_SESSION_DAYS : DEVICE_SESSION_DAYS;
  await env.DB.prepare('INSERT INTO sessions (token_hash, user_id, kind, device_name, created_at, last_used, expires_at) VALUES (?,?,?,?,?,?,?)')
    .bind(await sha256(token), userId, kind, deviceName.slice(0, 60), now, now, now + days * DAY).run();
  return token;
}

// Lee la sesión: cookie (web) o «Authorization: Bearer» (launcher y mod)
async function auth(req, env, required = true) {
  const bearer = (req.headers.get('Authorization') || '').match(/^Bearer\s+([a-f0-9]{64})$/i);
  const token = bearer ? bearer[1] : cookieOf(req, 'vx_session');
  if (token && !bearer && req.method !== 'GET') {
    // Protección CSRF para la web: la petición debe venir de esta misma página
    const origin = req.headers.get('Origin');
    if (origin && origin !== new URL(req.url).origin) fail(403, 'Origen no permitido.');
  }
  if (!token || !/^[a-f0-9]{64}$/i.test(token)) { if (required) fail(401, 'Inicia sesión.'); return null; }
  const th = await sha256(token), now = Date.now();
  const row = await env.DB.prepare('SELECT s.user_id, s.kind, s.last_used, s.expires_at FROM sessions s WHERE s.token_hash = ?').bind(th).first();
  if (!row || row.expires_at < now) { if (required) fail(401, 'Tu sesión expiró. Vuelve a entrar.'); return null; }
  const user = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(row.user_id).first();
  if (!user) { if (required) fail(401, 'Inicia sesión.'); return null; }
  if (user.banned) await checkBan(env, user);
  if (now - row.last_used > 3600000) await env.DB.prepare('UPDATE sessions SET last_used = ? WHERE token_hash = ?').bind(now, th).run();
  return { user, tokenHash: th, kind: row.kind, token };
}

// ---------- Formato público de un usuario ----------
const priv = (u) => { try { return JSON.parse(u.privacy || '{}'); } catch (_) { return {}; } };
function pub(u, opts = {}) {
  const p = priv(u), self = !!opts.self;
  const online = Date.now() - (u.last_seen || 0) < ONLINE_MS;
  const showOnline = self || p.online !== false;
  return {
    id: u.id, name: u.name, code: u.code, premium: !!u.premium,
    bio: u.bio, customStatus: u.custom_status, banner: u.banner, frame: u.frame,
    avatar: u.avatar_ver ? `/api/avatar/${u.id}?v=${u.avatar_ver}` : '', avatarKind: opts.avatarKind || '',
    online: showOnline && online,
    status: showOnline && online && (self || p.playing !== false) ? (u.custom_status || u.status || 'En línea') : '',
    joinable: p.joinable !== false,
    badges: badgesOf(u), badge: badgesOf(u).includes(u.badge) ? u.badge : '',
    ...(self ? { theme: u.theme || '', admin: isAdmin(u), email: /@oauth\.voxel$/.test(u.email) ? '' : u.email, accent: u.accent, privacy: p, mcName: u.mc_name || '', hasPassword: !!u.pass_hash, premiumNote: u.premium ? '' : (u.premium_note || '') } : {})
  };
}
async function avatarKinds(env, ids) {
  if (!ids.length) return {};
  const rows = await env.DB.prepare(`SELECT user_id, kind FROM avatars WHERE user_id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all();
  return Object.fromEntries(rows.results.map((r) => [r.user_id, r.kind]));
}

// ---------- Rutas ----------
async function route(req, env, url, ctx) {
  const p = url.pathname.replace(/\/+$/, ''), m = req.method;
  const secure = url.protocol === 'https:';

  if (p === '/api/health') return json({ ok: true, time: Date.now() });
  // Todas las versiones de Minecraft y de cada cargador (Fabric, Quilt, Forge, NeoForge), guardadas 6 h
  if (p === '/api/versions' && m === 'GET') {
    await limit(env, 'ver:' + ipOf(req), 60, 60000);
    return json(await allVersions(url.searchParams.get('fresh') === '1'));
  }
  // Buscador inteligente: entiende descripciones y nombres mal escritos
  if (p === '/api/smart' && m === 'GET') {
    await limit(env, 'smart:' + ipOf(req), 90, 60000);
    return json(await smartSearch(env, url.searchParams.get('q') || '', url.searchParams.get('type') || 'mod', { ai: url.searchParams.get('ai') === '1' }));
  }

  // ---- Microsoft, Google y Discord ----
  if (p === '/api/auth/providers' && m === 'GET') return json({ providers: enabledList(env) });
  const os = p.match(/^\/api\/auth\/oauth\/(microsoft|google|discord)$/);
  if (os && m === 'GET') {
    const prov = os[1];
    if (!isEnabled(env, prov)) return redirect(url.origin, 'no-config', 'entrar');
    let linkUser = null;
    if (url.searchParams.get('link') === '1') { const s = await auth(req, env, false); if (!s) return redirect(url.origin, 'sesion', 'entrar'); linkUser = s.user.id; }
    // inicio de sesión de Minecraft pedido por el launcher (ventana dentro de la app)
    const mct = url.searchParams.get('mc');
    if (mct && prov === 'microsoft') {
      if (!/^[a-f0-9]{32}$/.test(mct) || !(await env.DB.prepare('SELECT 1 FROM mc_tickets WHERE ticket = ? AND created_at > ? AND result IS NULL').bind(mct, Date.now() - 300000).first())) return new Response(null, { status: 302, headers: { Location: url.origin + '/mc-ok?error=vencido' } });
      linkUser = 'mc:' + mct;
    }
    await limit(env, 'oauth:' + ipOf(req), 30, 3600000);
    const st = await oauthStart(env, prov, url.origin, linkUser);
    const h = new Headers({ Location: st.url });
    h.append('Set-Cookie', `vx_oauth=${st.state}; Path=/api/auth/callback; HttpOnly; SameSite=Lax; Max-Age=600${secure ? '; Secure' : ''}`);
    // Volver al launcher beta en vez de a la web
    h.append('Set-Cookie', `vx_next=${url.searchParams.get('next') === 'beta' ? 'beta' : ''}; Path=/api/auth/callback; HttpOnly; SameSite=Lax; Max-Age=600${secure ? '; Secure' : ''}`);
    return new Response(null, { status: 302, headers: h });
  }
  const oc = p.match(/^\/api\/auth\/callback\/(microsoft|google|discord)$/);
  if (oc && m === 'GET') return oauthCallback(req, env, url, oc[1], secure);
  // ---- Sesión de Minecraft para abrir el juego directo desde el launcher ----
  if (p === '/api/mc/ticket' && m === 'POST') {
    const s = await auth(req, env);
    await limit(env, 'mct:' + s.user.id, 20, 3600000);
    await env.DB.prepare('DELETE FROM mc_tickets WHERE created_at < ?').bind(Date.now() - 300000).run();
    const t = hex(rand(16));
    await env.DB.prepare('INSERT INTO mc_tickets (ticket, user_id, created_at) VALUES (?,?,?)').bind(t, s.user.id, Date.now()).run();
    return json({ ticket: t, url: `${url.origin}/api/auth/oauth/microsoft?mc=${t}` });
  }
  const mt = p.match(/^\/api\/mc\/ticket\/([a-f0-9]{32})$/);
  if (mt && m === 'GET') {
    const s = await auth(req, env);
    const row = await env.DB.prepare('SELECT * FROM mc_tickets WHERE ticket = ? AND user_id = ?').bind(mt[1], s.user.id).first();
    if (!row || row.created_at < Date.now() - 300000) return json({ status: 'expired' });
    if (row.error) { await env.DB.prepare('DELETE FROM mc_tickets WHERE ticket = ?').bind(mt[1]).run(); return json({ status: 'error', error: row.error }); }
    if (!row.result) return json({ status: 'pending' });
    await env.DB.prepare('DELETE FROM mc_tickets WHERE ticket = ?').bind(mt[1]).run();   // se entrega una sola vez
    return json({ status: 'done', account: JSON.parse(row.result) });
  }
  if (p === '/api/mc/refresh' && m === 'POST') {
    const s = await auth(req, env), b = await body(req);
    await limit(env, 'mcr:' + s.user.id, 30, 3600000);
    if (typeof b.refresh !== 'string' || b.refresh.length < 20 || b.refresh.length > 4000) fail(400, 'Vuelve a iniciar sesión con Microsoft.');
    const r = await refreshMinecraft(env, b.refresh);
    if (r.error) fail(401, r.error === 'sin-minecraft' ? 'Esa cuenta de Microsoft no tiene Minecraft.' : 'Tu sesión de Minecraft venció: vuelve a iniciar sesión con Microsoft.');
    return json({ account: { name: r.name, uuid: r.uuid, access: r.access, expires: r.expires, refresh: r.refresh } });
  }
  if (p === '/api/me/connections' && m === 'GET') {
    const s = await auth(req, env);
    const rows = await env.DB.prepare('SELECT provider, label, email, created_at FROM oauth_accounts WHERE user_id = ?').bind(s.user.id).all();
    return json({ connections: rows.results.map((r) => ({ provider: r.provider, label: r.label, email: r.email })), available: enabledList(env) });
  }
  if (p === '/api/me/connections/remove' && m === 'POST') {
    const s = await auth(req, env), b = await body(req), prov = str(b.provider, 12);
    const n = await env.DB.prepare('SELECT COUNT(*) AS c FROM oauth_accounts WHERE user_id = ?').bind(s.user.id).first();
    if (!s.user.pass_hash && n.c <= 1) fail(400, 'Crea una contraseña antes de desconectar tu única forma de entrar.');
    await env.DB.prepare('DELETE FROM oauth_accounts WHERE user_id = ? AND provider = ?').bind(s.user.id, prov).run();
    if (prov === 'microsoft') await env.DB.prepare('UPDATE users SET premium = 0 WHERE id = ?').bind(s.user.id).run();
    return json({ ok: true });
  }

  // Registro
  if (p === '/api/auth/register' && m === 'POST') {
    const b = await body(req);
    await limit(env, 'reg:' + ipOf(req), 8, 3600000);
    const name = str(b.name, 16), email = str(b.email, 254).toLowerCase(), pass = typeof b.password === 'string' ? b.password : '';
    if (!NAME_RE.test(name)) fail(400, 'El nombre de jugador usa de 3 a 16 letras, números o _.');
    if (!EMAIL_RE.test(email)) fail(400, 'Ese correo no parece válido.');
    if (pass.length < 8 || pass.length > 200) fail(400, 'La contraseña necesita al menos 8 caracteres.');
    const taken = await env.DB.prepare('SELECT name, email FROM users WHERE name = ? OR email = ?').bind(name, email).first();
    if (taken) fail(409, taken.email === email ? 'Ya existe una cuenta con ese correo.' : 'Ese nombre ya está en uso.');
    const h = await hashPassword(pass, null, PBKDF2_ITER), id = newId(), now = Date.now();
    let code;
    for (let i = 0; i < 6; i++) { code = 'VX-' + randCode(4); if (!(await env.DB.prepare('SELECT 1 FROM users WHERE code = ?').bind(code).first())) break; }
    await env.DB.prepare('INSERT INTO users (id, name, email, code, pass_hash, pass_salt, pass_iter, created_at, last_seen, status) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .bind(id, name, email, code, h.hash, h.salt, h.iter, now, now, 'En la web').run();
    const token = await createSession(env, id, b.device ? 'device' : 'web', str(b.device, 60));
    const user = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
    return json({ user: pub(user, { self: true }), ...(b.device ? { token } : {}) }, 200, b.device ? {} : { 'Set-Cookie': sessionCookie(token, WEB_SESSION_DAYS, secure) });
  }

  // Inicio de sesión (correo o nombre)
  if (p === '/api/auth/login' && m === 'POST') {
    const b = await body(req);
    const who = str(b.email, 254), pass = typeof b.password === 'string' ? b.password : '';
    if (!who || !pass) fail(400, 'Escribe tu correo y contraseña.');
    await limit(env, 'login:' + ipOf(req), 20, 900000);
    await limit(env, 'login:' + who.toLowerCase(), 10, 900000);
    const u = await env.DB.prepare('SELECT * FROM users WHERE email = ? OR name = ?').bind(who.toLowerCase(), who).first();
    const h = await hashPassword(pass, u && u.pass_hash ? u.pass_salt : null, u && u.pass_hash ? u.pass_iter : PBKDF2_ITER);
    if (u && !u.pass_hash) fail(401, 'Esta cuenta entra con Microsoft, Google o Discord. Usa ese botón, o crea una contraseña en Seguridad.');
    if (!u || !safeEqual(h.hash, u.pass_hash)) fail(401, 'Correo o contraseña incorrectos.');
    if (u.banned) await checkBan(env, u);
    const token = await createSession(env, u.id, b.device ? 'device' : 'web', str(b.device, 60));
    return json({ user: pub(u, { self: true }), ...(b.device ? { token } : {}) }, 200, b.device ? {} : { 'Set-Cookie': sessionCookie(token, WEB_SESSION_DAYS, secure) });
  }

  if (p === '/api/auth/logout' && m === 'POST') {
    const s = await auth(req, env, false);
    if (s) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(s.tokenHash).run();
    return json({ ok: true }, 200, { 'Set-Cookie': 'vx_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' + (secure ? '; Secure' : '') });
  }

  if (p === '/api/auth/logout-all' && m === 'POST') {
    const s = await auth(req, env);
    await env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').bind(s.user.id, s.tokenHash).run();
    return json({ ok: true });
  }

  if (p === '/api/auth/password' && m === 'POST') {
    const s = await auth(req, env), b = await body(req);
    await limit(env, 'pw:' + s.user.id, 6, 900000);
    if (s.user.pass_hash) {
      const cur = await hashPassword(typeof b.current === 'string' ? b.current : '', s.user.pass_salt, s.user.pass_iter);
      if (!safeEqual(cur.hash, s.user.pass_hash)) fail(401, 'La contraseña actual no es correcta.');
    }
    const np = typeof b.next === 'string' ? b.next : '';
    if (np.length < 8 || np.length > 200) fail(400, 'La nueva contraseña necesita al menos 8 caracteres.');
    const h = await hashPassword(np, null, PBKDF2_ITER);
    await env.DB.batch([
      env.DB.prepare('UPDATE users SET pass_hash = ?, pass_salt = ?, pass_iter = ? WHERE id = ?').bind(h.hash, h.salt, h.iter, s.user.id),
      env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').bind(s.user.id, s.tokenHash)
    ]);
    return json({ ok: true });
  }

  // Perfil propio
  if (p === '/api/me' && m === 'GET') {
    const s = await auth(req, env, false);
    if (!s) return json({ user: null });
    await markActive(env, s.user.id);
    const k = await avatarKinds(env, [s.user.id]);
    return json({ user: pub(s.user, { self: true, avatarKind: k[s.user.id] }) });
  }
  if (p === '/api/me' && m === 'POST') {
    const s = await auth(req, env), b = await body(req);
    const name = str(b.name, 16);
    if (!NAME_RE.test(name)) fail(400, 'Usa de 3 a 16 letras, números o _.');
    if (name.toLowerCase() !== s.user.name.toLowerCase()) {
      const taken = await env.DB.prepare('SELECT 1 FROM users WHERE name = ? AND id != ?').bind(name, s.user.id).first();
      if (taken) fail(409, 'Ese nombre ya está en uso.');
    }
    await env.DB.prepare('UPDATE users SET name = ?, bio = ?, custom_status = ? WHERE id = ?')
      .bind(name, str(b.bio, 80), str(b.customStatus, 40), s.user.id).run();
    return meResponse(env, s.user.id);
  }
  if (p === '/api/me/settings' && m === 'POST') {
    const s = await auth(req, env), b = await body(req), set = [], val = [];
    const BANNERS = ['', 'lima', 'oceano', 'atardecer', 'nether', 'end', 'bosque'], FR = ['', 'neon', 'oro', 'arcoiris', 'hielo', 'fuego'];
    if ('banner' in b) { if (!BANNERS.includes(b.banner)) fail(400, 'Fondo no válido.'); set.push('banner = ?'); val.push(b.banner); }
    if ('frame' in b) { if (!FR.includes(b.frame)) fail(400, 'Marco no válido.'); set.push('frame = ?'); val.push(b.frame); }
    if ('accent' in b) { if (!/^#[0-9A-Fa-f]{6}$/.test(b.accent || '')) fail(400, 'Color no válido.'); set.push('accent = ?'); val.push(b.accent); }
    if ('privacy' in b) {
      const P = b.privacy || {}, clean = {};
      for (const k of ['online', 'playing', 'joinable', 'nReq', 'nInv', 'nNews']) if (k in P) clean[k] = !!P[k];
      if (['todos', 'amigos', 'nadie'].includes(P.who)) clean.who = P.who;
      set.push('privacy = ?'); val.push(JSON.stringify(clean));
    }
    if ('theme' in b) { if (!THEMES.includes(b.theme)) fail(400, 'Tema no válido.'); set.push('theme = ?'); val.push(b.theme); }
    if ('badge' in b) { if (b.badge && !badgesOf(s.user).includes(b.badge)) fail(400, 'No tienes esa insignia.'); set.push('badge = ?'); val.push(b.badge || ''); }
    if ('mcName' in b) { if (s.user.premium) fail(400, 'Tu nombre de Minecraft ya está verificado con Microsoft.'); const n = str(b.mcName, 16); if (n && !NAME_RE.test(n)) fail(400, 'Nombre de Minecraft no válido.'); set.push('mc_name = ?'); val.push(n || null); }
    if (set.length) await env.DB.prepare(`UPDATE users SET ${set.join(', ')} WHERE id = ?`).bind(...val, s.user.id).run();
    return meResponse(env, s.user.id);
  }

  // Foto de perfil
  if (p === '/api/me/avatar' && m === 'POST') {
    const s = await auth(req, env), b = await body(req);
    await limit(env, 'av:' + s.user.id, 30, 3600000);
    if (b.remove) {
      await env.DB.batch([
        env.DB.prepare('DELETE FROM avatars WHERE user_id = ?').bind(s.user.id),
        env.DB.prepare('UPDATE users SET avatar_ver = 0 WHERE id = ?').bind(s.user.id)
      ]);
      return meResponse(env, s.user.id);
    }
    const mm = typeof b.image === 'string' && b.image.match(/^data:(image\/(?:webp|png|jpeg|gif));base64,([A-Za-z0-9+/=]+)$/);
    if (!mm) fail(400, 'Imagen no válida.');
    const bytes = Uint8Array.from(atob(mm[2]), (c) => c.charCodeAt(0));
    if (bytes.length > AVATAR_MAX) fail(413, 'La imagen pesa demasiado (máximo 1,5 MB).');
    if (!looksLikeImage(bytes, mm[1])) fail(400, 'El archivo no es una imagen válida.');
    const kind = ['photo', 'skin', 'gif'].includes(b.kind) ? b.kind : 'photo';
    await env.DB.batch([
      env.DB.prepare('INSERT INTO avatars (user_id, data, type, kind) VALUES (?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, type = excluded.type, kind = excluded.kind').bind(s.user.id, bytes, mm[1], kind),
      env.DB.prepare('UPDATE users SET avatar_ver = avatar_ver + 1 WHERE id = ?').bind(s.user.id)
    ]);
    return meResponse(env, s.user.id);
  }
  const av = p.match(/^\/api\/avatar\/([a-f0-9]{24})$/);
  if (av && m === 'GET') {
    const row = await env.DB.prepare('SELECT data, type FROM avatars WHERE user_id = ?').bind(av[1]).first();
    if (!row) return new Response('No encontrada', { status: 404 });
    return new Response(new Uint8Array(row.data), { headers: { 'Content-Type': row.type, 'Cache-Control': 'public, max-age=31536000, immutable', 'Content-Security-Policy': "default-src 'none'" } });
  }

  // Skin de Minecraft por nombre (para «usar la cara de mi skin» sin subir archivo)
  const sk = p.match(/^\/api\/skin\/([A-Za-z0-9_]{3,16})$/);
  if (sk && m === 'GET') {
    await auth(req, env);
    // Primero el servicio nuevo de Minecraft; si falla, el antiguo de Mojang
    let id = null, notFound = 0;
    for (const u of [`https://api.minecraftservices.com/minecraft/profile/lookup/name/${sk[1]}`, `https://api.mojang.com/users/profiles/minecraft/${sk[1]}`]) {
      try {
        const r = await fetch(u, { headers: { Accept: 'application/json', 'User-Agent': 'VOXEL/1.0' } });
        if (r.status === 200) { const j = await r.json().catch(() => ({})); if (j.id) { id = j.id; break; } }
        else if (r.status === 404 || r.status === 204) notFound++;
        else console.log('skin lookup', u, r.status);
      } catch (e) { console.log('skin lookup', u, e && e.message); }
    }
    if (!id) fail(notFound ? 404 : 502, notFound ? `No existe una cuenta premium llamada «${sk[1]}». Revisa que sea tu nombre del juego.` : 'Mojang no respondió. Inténtalo en un rato o sube tu skin .png.');
    const sess = await fetch(`https://sessionserver.mojang.com/session/minecraft/profile/${id}`, { headers: { 'User-Agent': 'VOXEL/1.0' } });
    if (!sess.ok) fail(502, 'Mojang no respondió. Inténtalo más tarde.');
    const data = await sess.json();
    const tex = JSON.parse(atob((data.properties || []).find((x) => x.name === 'textures')?.value || 'e30='));
    const skinUrl = tex.textures?.SKIN?.url;
    if (!skinUrl || !/^https?:\/\/textures\.minecraft\.net\//.test(skinUrl)) fail(404, 'Esa cuenta no tiene skin.');
    const img = await fetch(skinUrl.replace('http://', 'https://'));
    return new Response(img.body, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=600' } });
  }

  // Ver el perfil de otra persona
  const pu = p.match(/^\/api\/users\/([a-f0-9]{24})$/);
  if (pu && m === 'GET') {
    await auth(req, env);
    const u = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(pu[1]).first();
    if (!u) fail(404, 'No existe.');
    const k = await avatarKinds(env, [u.id]);
    return json({ user: pub(u, { avatarKind: k[u.id] }) });
  }

  // Presencia (el launcher y el mod la envían cada minuto)
  if (p === '/api/presence' && m === 'POST') {
    const s = await auth(req, env), b = await body(req);
    await env.DB.prepare('UPDATE users SET last_seen = ?, status = ? WHERE id = ?').bind(Date.now(), str(b.status, 60) || 'En el launcher', s.user.id).run();
    await markActive(env, s.user.id);
    const inv = await pendingInvites(env, s.user.id);
    const un = await env.DB.prepare('SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND read = 0').bind(s.user.id).first();
    const mu = await env.DB.prepare('SELECT COUNT(*) AS c FROM messages WHERE to_id = ? AND read_at = 0').bind(s.user.id).first();
    return json({ ok: true, invites: inv, unread: un.c, messages: mu.c, announcement: await activeAnnouncement(env) });
  }

  // Amigos
  if (p === '/api/friends' && m === 'GET') {
    const s = await auth(req, env), me = s.user.id;
    await env.DB.prepare('UPDATE users SET last_seen = ? WHERE id = ? AND last_seen < ?').bind(Date.now(), me, Date.now() - 60000).run();
    const rows = await env.DB.prepare(`
      SELECT u.*, EXISTS(SELECT 1 FROM friends WHERE a = ?1 AND b = u.id) AS mine, EXISTS(SELECT 1 FROM friends WHERE a = u.id AND b = ?1) AS theirs,
             EXISTS(SELECT 1 FROM hidden WHERE user_id = ?1 AND other_id = u.id) AS hid
      FROM users u WHERE u.id IN (SELECT b FROM friends WHERE a = ?1 UNION SELECT a FROM friends WHERE b = ?1)`).bind(me).all();
    const k = await avatarKinds(env, rows.results.map((r) => r.id));
    const out = { friends: [], incoming: [], sent: [] };
    for (const r of rows.results) {
      const u = pub(r, { avatarKind: k[r.id] });
      if (r.mine && r.theirs) out.friends.push(u); else if (r.mine) out.sent.push(u); else if (!r.hid) out.incoming.push(u);
    }
    out.friends.sort((a, b) => b.online - a.online || a.name.localeCompare(b.name));
    return json(out);
  }
  if (p === '/api/friends/add' && m === 'POST') {
    const s = await auth(req, env), b = await body(req), me = s.user.id;
    await limit(env, 'add:' + me, 40, 3600000);
    const q = str(b.q, 40).replace(/^@/, '');
    if (!q) fail(400, 'Escribe un código o nombre.');
    const code = q.toUpperCase().replace(/^VX-?/, '');
    const u = await env.DB.prepare('SELECT * FROM users WHERE (name = ? OR code = ?) AND id != ?').bind(q, 'VX-' + code, me).first();
    if (!u) fail(404, 'No encontré a nadie con ese código o nombre.');
    const theirs = await env.DB.prepare('SELECT 1 FROM friends WHERE a = ? AND b = ?').bind(u.id, me).first();
    if (!theirs) {
      const who = priv(u).who || 'todos';
      if (who === 'nadie') fail(403, `${u.name} no acepta solicitudes.`);
      if (who === 'amigos') {
        const common = await env.DB.prepare(`SELECT 1 FROM friends f1 JOIN friends f2 ON f1.b = f2.a WHERE f1.a = ? AND f2.b = ?
          AND EXISTS(SELECT 1 FROM friends WHERE a = f1.b AND b = f1.a) AND EXISTS(SELECT 1 FROM friends WHERE a = f2.b AND b = f2.a) LIMIT 1`).bind(me, u.id).first();
        if (!common) fail(403, `${u.name} solo acepta solicitudes de amigos de amigos.`);
      }
    }
    await env.DB.batch([
      env.DB.prepare('INSERT OR IGNORE INTO friends (a, b, created_at) VALUES (?,?,?)').bind(me, u.id, Date.now()),
      env.DB.prepare('DELETE FROM hidden WHERE user_id = ? AND other_id = ?').bind(me, u.id)
    ]);
    if (theirs) await notify(env, u.id, 'amigo', `${s.user.name} aceptó tu solicitud de amistad`, { from: me });
    else if (!(await env.DB.prepare("SELECT 1 FROM notifications WHERE user_id = ? AND kind = 'solicitud' AND data = ? AND created_at > ?").bind(u.id, JSON.stringify({ from: me }), Date.now() - DAY).first()))
      await notify(env, u.id, 'solicitud', `${s.user.name} te envió una solicitud de amistad`, { from: me });
    return json({ user: pub(u), friends: !!theirs });
  }
  if (p === '/api/friends/accept' && m === 'POST') {
    const s = await auth(req, env), b = await body(req), id = str(b.id, 24);
    const req2 = await env.DB.prepare('SELECT 1 FROM friends WHERE a = ? AND b = ?').bind(id, s.user.id).first();
    if (!req2) fail(404, 'Esa solicitud ya no existe.');
    await env.DB.prepare('INSERT OR IGNORE INTO friends (a, b, created_at) VALUES (?,?,?)').bind(s.user.id, id, Date.now()).run();
    await notify(env, id, 'amigo', `${s.user.name} aceptó tu solicitud de amistad`, { from: s.user.id });
    return json({ ok: true });
  }
  if (p === '/api/friends/remove' && m === 'POST') {
    // Quitar amigo, cancelar solicitud enviada o rechazar una recibida
    const s = await auth(req, env), b = await body(req), id = str(b.id, 24), me = s.user.id;
    const incoming = await env.DB.prepare('SELECT 1 FROM friends WHERE a = ? AND b = ?').bind(id, me).first();
    const mine = await env.DB.prepare('SELECT 1 FROM friends WHERE a = ? AND b = ?').bind(me, id).first();
    const st = [env.DB.prepare('DELETE FROM friends WHERE a = ? AND b = ?').bind(me, id)];
    if (incoming && mine) st.push(env.DB.prepare('DELETE FROM friends WHERE a = ? AND b = ?').bind(id, me));
    else if (incoming) st.push(env.DB.prepare('INSERT OR IGNORE INTO hidden (user_id, other_id) VALUES (?,?)').bind(me, id));
    await env.DB.batch(st);
    return json({ ok: true });
  }

  // Invitaciones a mundos
  if (p === '/api/invites' && m === 'POST') {
    const s = await auth(req, env), b = await body(req), me = s.user.id, to = str(b.to, 24);
    await limit(env, 'inv:' + me, 60, 3600000);
    const both = await env.DB.prepare('SELECT COUNT(*) AS c FROM friends WHERE (a = ?1 AND b = ?2) OR (a = ?2 AND b = ?1)').bind(me, to).first();
    if (both.c < 2) fail(403, 'Solo puedes invitar a tus amigos.');
    const id = newId();
    await env.DB.prepare('INSERT INTO invites (id, from_id, to_id, address, world, created_at) VALUES (?,?,?,?,?,?)')
      .bind(id, me, to, str(b.address, 120), str(b.world, 60), Date.now()).run();
    await notify(env, to, 'invitacion', `${s.user.name} te invitó a ${str(b.world, 60) || 'su mundo'}`, { from: me, invite: id });
    return json({ ok: true, id });
  }
  if (p === '/api/invites' && m === 'GET') {
    const s = await auth(req, env);
    return json({ invites: await pendingInvites(env, s.user.id) });
  }
  const ia = p.match(/^\/api\/invites\/([a-f0-9]{24})\/(accept|decline)$/);
  if (ia && m === 'POST') {
    const s = await auth(req, env);
    const inv = await env.DB.prepare('SELECT * FROM invites WHERE id = ? AND to_id = ?').bind(ia[1], s.user.id).first();
    if (!inv) fail(404, 'Esa invitación ya no existe.');
    await env.DB.prepare('UPDATE invites SET status = ? WHERE id = ?').bind(ia[2] === 'accept' ? 'accepted' : 'declined', inv.id).run();
    return json({ ok: true, address: ia[2] === 'accept' ? inv.address : '' });
  }

  // ---------- Notificaciones ----------
  if (p === '/api/notifications' && m === 'GET') {
    const s = await auth(req, env);
    const rows = await env.DB.prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 50').bind(s.user.id).all();
    const items = rows.results.map((n) => ({ id: n.id, kind: n.kind, text: n.text, data: JSON.parse(n.data || '{}'), read: !!n.read, createdAt: n.created_at }));
    return json({ items, unread: items.filter((n) => !n.read).length, announcement: await activeAnnouncement(env) });
  }
  if (p === '/api/notifications/read' && m === 'POST') {
    const s = await auth(req, env), b = await body(req);
    if (Array.isArray(b.ids) && b.ids.length) {
      const ids = b.ids.slice(0, 50).map((x) => str(x, 24));
      await env.DB.prepare(`UPDATE notifications SET read = 1 WHERE user_id = ? AND id IN (${ids.map(() => '?').join(',')})`).bind(s.user.id, ...ids).run();
    } else await env.DB.prepare('UPDATE notifications SET read = 1 WHERE user_id = ?').bind(s.user.id).run();
    return json({ ok: true });
  }
  if (p === '/api/notifications/clear' && m === 'POST') {
    const s = await auth(req, env);
    await env.DB.prepare('DELETE FROM notifications WHERE user_id = ?').bind(s.user.id).run();
    return json({ ok: true });
  }
  if (p === '/api/announcement' && m === 'GET') return json({ announcement: await activeAnnouncement(env) });

  // ---------- Perfiles de juego (instalaciones), guardados en la cuenta ----------
  if (p === '/api/profiles' && m === 'GET') {
    const s = await auth(req, env);
    const rows = await env.DB.prepare('SELECT * FROM profiles WHERE user_id = ? ORDER BY last_played DESC, updated_at DESC').bind(s.user.id).all();
    return json({ profiles: rows.results.map(profileOut) });
  }
  if (p === '/api/profiles' && m === 'POST') {
    const s = await auth(req, env), b = await body(req), now = Date.now();
    const data = cleanProfile(b);
    let id = str(b.id, 24);
    if (id) {
      const ex = await env.DB.prepare('SELECT id FROM profiles WHERE id = ? AND user_id = ?').bind(id, s.user.id).first();
      if (!ex) fail(404, 'Ese perfil no existe.');
      await env.DB.prepare('UPDATE profiles SET data = ?, updated_at = ? WHERE id = ?').bind(JSON.stringify(data), now, id).run();
    } else {
      const c = await env.DB.prepare('SELECT COUNT(*) AS c FROM profiles WHERE user_id = ?').bind(s.user.id).first();
      if (c.c >= 20) fail(400, 'Puedes tener hasta 20 perfiles.');
      id = newId();
      await env.DB.prepare('INSERT INTO profiles (id, user_id, data, created_at, updated_at) VALUES (?,?,?,?,?)').bind(id, s.user.id, JSON.stringify(data), now, now).run();
    }
    return json({ profile: profileOut(await env.DB.prepare('SELECT * FROM profiles WHERE id = ?').bind(id).first()) });
  }
  if (p === '/api/profiles/delete' && m === 'POST') {
    const s = await auth(req, env), b = await body(req);
    await env.DB.prepare('DELETE FROM profiles WHERE id = ? AND user_id = ?').bind(str(b.id, 24), s.user.id).run();
    await env.DB.prepare('DELETE FROM profile_shares WHERE profile_id = ? AND owner_id = ?').bind(str(b.id, 24), s.user.id).run();
    return json({ ok: true });
  }
  if (p === '/api/profiles/played' && m === 'POST') {
    const s = await auth(req, env), b = await body(req);
    await env.DB.prepare('UPDATE profiles SET last_played = ? WHERE id = ? AND user_id = ?').bind(Date.now(), str(b.id, 24), s.user.id).run();
    return json({ ok: true });
  }

  // ---------- Mensajes privados (solo entre amigos) ----------
  const isFriend = async (a, b) => (await env.DB.prepare('SELECT COUNT(*) AS c FROM friends WHERE (a = ?1 AND b = ?2) OR (a = ?2 AND b = ?1)').bind(a, b).first()).c >= 2;
  const msgOut = (x) => ({ id: x.id, from: x.from_id, to: x.to_id, text: x.text, at: x.created_at, read: !!x.read_at });
  if (p === '/api/messages' && m === 'POST') {
    const s = await auth(req, env), b = await body(req), me = s.user.id, to = str(b.to, 24);
    const text = String(b.text || '').replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '').trim().slice(0, 500);
    if (!text) fail(400, 'Escribe un mensaje.');
    if (!(await isFriend(me, to))) fail(403, 'Solo puedes escribirle a tus amigos.');
    await limit(env, 'msg:' + me, 120, 600000);
    const x = { id: newId(), from_id: me, to_id: to, text, created_at: Date.now(), read_at: 0 };
    await env.DB.prepare('INSERT INTO messages (id, from_id, to_id, text, created_at) VALUES (?,?,?,?,?)').bind(x.id, me, to, text, x.created_at).run();
    return json({ message: msgOut(x) });
  }
  if (p === '/api/messages/threads' && m === 'GET') {
    const s = await auth(req, env), me = s.user.id;
    const rows = await env.DB.prepare(`SELECT CASE WHEN from_id = ?1 THEN to_id ELSE from_id END AS other, MAX(created_at) AS last,
      SUM(CASE WHEN to_id = ?1 AND read_at = 0 THEN 1 ELSE 0 END) AS unread FROM messages WHERE from_id = ?1 OR to_id = ?1 GROUP BY other ORDER BY last DESC LIMIT 50`).bind(me).all();
    const out = [];
    for (const t of rows.results) {
      const lm = await env.DB.prepare('SELECT * FROM messages WHERE ((from_id = ?1 AND to_id = ?2) OR (from_id = ?2 AND to_id = ?1)) ORDER BY created_at DESC LIMIT 1').bind(me, t.other).first();
      out.push({ with: t.other, unread: t.unread, last: lm ? msgOut(lm) : null });
    }
    return json({ threads: out, unread: out.reduce((a, t) => a + t.unread, 0) });
  }
  const mw = p.match(/^\/api\/messages\/with\/([a-f0-9]{24})$/);
  if (mw && m === 'GET') {
    const s = await auth(req, env), me = s.user.id, other = mw[1];
    const rows = await env.DB.prepare('SELECT * FROM messages WHERE ((from_id = ?1 AND to_id = ?2) OR (from_id = ?2 AND to_id = ?1)) ORDER BY created_at DESC LIMIT 60').bind(me, other).all();
    await env.DB.prepare('UPDATE messages SET read_at = ? WHERE to_id = ? AND from_id = ? AND read_at = 0').bind(Date.now(), me, other).run();
    return json({ messages: rows.results.reverse().map(msgOut) });
  }
  if (p === '/api/messages/new' && m === 'GET') {
    // mensajes que te llegaron después de «since» (para los avisos del juego y del launcher)
    const s = await auth(req, env), me = s.user.id, since = Math.max(0, parseInt(url.searchParams.get('since'), 10) || 0);
    const rows = await env.DB.prepare('SELECT m.*, u.name AS from_name FROM messages m JOIN users u ON u.id = m.from_id WHERE m.to_id = ? AND m.read_at = 0 AND m.created_at > ? ORDER BY m.created_at ASC LIMIT 20').bind(me, since).all();
    const un = await env.DB.prepare('SELECT COUNT(*) AS c FROM messages WHERE to_id = ? AND read_at = 0').bind(me).first();
    return json({ messages: rows.results.map((x) => ({ ...msgOut(x), fromName: x.from_name })), unread: un.c, now: Date.now() });
  }

  // ---------- Jugar con amigos: salas y señalización P2P (WebRTC) ----------
  // La partida va directa entre las PCs; el servidor solo presenta a las dos partes. Si no se puede, va por TURN.
  if (p === '/api/rtc/ice' && m === 'GET') {
    const s = await auth(req, env);
    const stun = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.cloudflare.com:53'] }, { urls: ['stun:stun.l.google.com:19302'] }];
    if (!env.TURN_KEY_ID || !env.TURN_KEY_API_TOKEN) return json({ iceServers: stun, turn: false });
    await limit(env, 'ice:' + s.user.id, 60, 3600000);
    try {
      const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`, { method: 'POST', headers: { Authorization: 'Bearer ' + env.TURN_KEY_API_TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify({ ttl: 86400, customIdentifier: s.user.id.slice(0, 24) }) });
      if (!r.ok) throw new Error(String(r.status));
      const d = await r.json();
      return json({ iceServers: (d.iceServers || []).concat(stun.slice(1)), turn: true });
    } catch (_) { return json({ iceServers: stun, turn: false }); }
  }
  const ROOM_TTL = 25000;
  if (p === '/api/rooms/open' && m === 'POST') {
    const s = await auth(req, env), b = await body(req), now = Date.now();
    await limit(env, 'room:' + s.user.id, 120, 3600000);
    const id = newId(), kind = b.kind === 'server' ? 'server' : 'lan';
    // lo que elegiste en el menú de VOXEL dentro del juego (nombre y quién entra)
    const pref = await env.DB.prepare('SELECT * FROM host_prefs WHERE user_id = ? AND updated_at > ?').bind(s.user.id, now - 12 * 3600000).first();
    const name = (kind === 'lan' && pref && pref.name) || str(b.name, 60) || 'Mundo de ' + s.user.name, access = pref && pref.access === 'invited' ? 'invited' : 'friends';
    await env.DB.prepare('DELETE FROM rooms WHERE host_id = ?').bind(s.user.id).run();
    await env.DB.prepare('INSERT INTO rooms (id, host_id, name, kind, version, loader, share_code, players, created_at, last_seen, access) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .bind(id, s.user.id, name, kind, str(b.version, 20), LOADERS.includes(b.loader) ? b.loader : '', /^VX-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(b.shareCode || '') ? b.shareCode : '', 0, now, now, access).run();
    return json({ room: { id, name, kind, access } });
  }
  // Ajustes del anfitrión desde el juego: nombre del mundo y «todos mis amigos» / «solo invitados»
  if (p === '/api/rooms/prefs' && m === 'POST') {
    const s = await auth(req, env), b = await body(req), now = Date.now();
    const access = b.access === 'invited' ? 'invited' : 'friends', name = str(b.name, 60);
    await env.DB.prepare('INSERT INTO host_prefs (user_id, access, name, updated_at) VALUES (?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET access = excluded.access, name = excluded.name, updated_at = excluded.updated_at').bind(s.user.id, access, name, now).run();
    await env.DB.prepare("UPDATE rooms SET access = ?, name = CASE WHEN ? != '' AND kind = 'lan' THEN ? ELSE name END WHERE host_id = ?").bind(access, name, name, s.user.id).run();
    return json({ ok: true, access, name });
  }
  if (p === '/api/rooms/close' && m === 'POST') {
    const s = await auth(req, env);
    const r = await env.DB.prepare('SELECT id FROM rooms WHERE host_id = ?').bind(s.user.id).first();
    if (r) await env.DB.batch([env.DB.prepare('DELETE FROM rooms WHERE id = ?').bind(r.id), env.DB.prepare('DELETE FROM room_signals WHERE room_id = ?').bind(r.id)]);
    return json({ ok: true });
  }
  // El anfitrión pregunta cada ~2 s: mantiene la sala viva y recibe a quien quiere entrar
  if (p === '/api/rooms/poll' && m === 'POST') {
    const s = await auth(req, env), b = await body(req), now = Date.now();
    const r = await env.DB.prepare('SELECT * FROM rooms WHERE id = ? AND host_id = ?').bind(str(b.room, 24), s.user.id).first();
    if (!r) fail(404, 'La sala se cerró.');
    await env.DB.prepare('UPDATE rooms SET last_seen = ?, players = ? WHERE id = ?').bind(now, Math.max(0, Math.min(100, parseInt(b.players, 10) || 0)), r.id).run();
    const rows = await env.DB.prepare("SELECT rs.*, u.name AS from_name FROM room_signals rs JOIN users u ON u.id = rs.from_id WHERE rs.to_id = ? AND rs.room_id = ? AND rs.kind = 'offer' AND rs.created_at > ?").bind(s.user.id, r.id, now - 60000).all();
    if (rows.results.length) await env.DB.prepare(`DELETE FROM room_signals WHERE id IN (${rows.results.map(() => '?').join(',')})`).bind(...rows.results.map((x) => x.id)).run();
    if (Math.random() < 0.05) await env.DB.prepare('DELETE FROM room_signals WHERE created_at < ?').bind(now - 120000).run();
    return json({ offers: rows.results.map((x) => ({ sid: x.sid, from: x.from_id, fromName: x.from_name, sdp: x.data })) });
  }
  if (p === '/api/rooms/friends' && m === 'GET') {
    const s = await auth(req, env), me = s.user.id;
    // «solo invitados»: el mundo solo lo ven los amigos a los que el anfitrión invitó
    const rows = await env.DB.prepare(`SELECT r.*, u.name AS host_name FROM rooms r JOIN users u ON u.id = r.host_id
      WHERE r.last_seen > ? AND r.host_id != ? AND EXISTS(SELECT 1 FROM friends WHERE a = ?3 AND b = r.host_id) AND EXISTS(SELECT 1 FROM friends WHERE a = r.host_id AND b = ?3)
      AND (r.access != 'invited' OR EXISTS(SELECT 1 FROM invites i WHERE i.from_id = r.host_id AND i.to_id = ?3 AND i.address = 'voxel:' || r.id))`).bind(Date.now() - ROOM_TTL, me, me).all();
    const mine = await env.DB.prepare('SELECT id, name, access, players FROM rooms WHERE host_id = ? AND last_seen > ?').bind(me, Date.now() - ROOM_TTL).first();
    const wants = await env.DB.prepare('SELECT room_id FROM room_joins WHERE user_id = ? AND created_at > ?').bind(me, Date.now() - 300000).all();
    if (wants.results.length) await env.DB.prepare('DELETE FROM room_joins WHERE user_id = ?').bind(me).run();
    // invitaciones aceptadas desde el juego (VOXEL Connect): el launcher entra solo a esas salas
    const acc = await env.DB.prepare("SELECT id, address FROM invites WHERE to_id = ? AND status = 'accepted' AND address LIKE 'voxel:%' AND created_at > ?").bind(me, Date.now() - 600000).all();
    if (acc.results.length) await env.DB.prepare(`UPDATE invites SET status = 'joined' WHERE id IN (${acc.results.map(() => '?').join(',')})`).bind(...acc.results.map((x) => x.id)).run();
    const auto = [...new Set([...acc.results.map((x) => x.address.slice(6)), ...wants.results.map((x) => x.room_id)])].filter((x) => /^[a-f0-9]{24}$/.test(x));
    return json({ autoJoin: auto, rooms: rows.results.map((r) => ({ id: r.id, name: r.name, kind: r.kind, version: r.version, loader: r.loader, shareCode: r.share_code, players: r.players, access: r.access, host: { id: r.host_id, name: r.host_name } })), mine: mine ? mine.id : '', mineRoom: mine ? { id: mine.id, name: mine.name, access: mine.access, players: mine.players } : null });
  }
  // «Unirme» desde el juego: el launcher VOXEL de esta cuenta se conecta solo a ese mundo
  const rj = p.match(/^\/api\/rooms\/([a-f0-9]{24})\/join$/);
  if (rj && m === 'POST') {
    const s = await auth(req, env), me = s.user.id, now = Date.now();
    const r = await env.DB.prepare('SELECT * FROM rooms WHERE id = ?').bind(rj[1]).first();
    if (!r || r.last_seen < now - ROOM_TTL) fail(404, 'Ese mundo ya no está abierto.');
    if (r.host_id === me) fail(400, 'Es tu propio mundo.');
    await roomAccess(env, r, me);
    await env.DB.prepare('INSERT INTO room_joins (user_id, room_id, created_at) VALUES (?,?,?) ON CONFLICT(user_id, room_id) DO UPDATE SET created_at = excluded.created_at').bind(me, r.id, now).run();
    return json({ ok: true, room: { id: r.id, name: r.name } });
  }
  const ro = p.match(/^\/api\/rooms\/([a-f0-9]{24})\/(offer|answer)$/);
  if (ro) {
    const s = await auth(req, env), me = s.user.id, now = Date.now();
    const r = await env.DB.prepare('SELECT * FROM rooms WHERE id = ?').bind(ro[1]).first();
    if (!r || r.last_seen < now - ROOM_TTL) fail(404, 'Ese mundo ya no está abierto.');
    if (ro[2] === 'offer' && m === 'POST') {
      // invitado → anfitrión (solo amigos mutuos)
      if (r.host_id === me) fail(400, 'Es tu propio mundo.');
      await roomAccess(env, r, me);
      await limit(env, 'offer:' + me, 60, 600000);
      const b = await body(req), sdp = String(b.sdp || '');
      if (!sdp || sdp.length > 20000) fail(400, 'Conexión no válida.');
      const sid = newId();
      await env.DB.prepare('INSERT INTO room_signals (id, room_id, sid, from_id, to_id, kind, data, created_at) VALUES (?,?,?,?,?,?,?,?)').bind(newId(), r.id, sid, me, r.host_id, 'offer', sdp, now).run();
      return json({ sid });
    }
    if (ro[2] === 'answer' && m === 'POST') {
      // anfitrión → invitado
      if (r.host_id !== me) fail(403, 'No es tu mundo.');
      const b = await body(req), sdp = String(b.sdp || ''), sid = str(b.sid, 24), to = str(b.to, 24);
      if (!sdp || sdp.length > 20000 || !sid || !to) fail(400, 'Conexión no válida.');
      await env.DB.prepare('INSERT INTO room_signals (id, room_id, sid, from_id, to_id, kind, data, created_at) VALUES (?,?,?,?,?,?,?,?)').bind(newId(), r.id, sid, me, to, b.reject ? 'reject' : 'answer', sdp, now).run();
      return json({ ok: true });
    }
    if (ro[2] === 'answer' && m === 'GET') {
      const sid = str(url.searchParams.get('sid'), 24);
      const a = await env.DB.prepare("SELECT * FROM room_signals WHERE sid = ? AND to_id = ? AND kind IN ('answer','reject')").bind(sid, me).first();
      if (!a) return json({ waiting: true });
      await env.DB.prepare('DELETE FROM room_signals WHERE id = ?').bind(a.id).run();
      return json(a.kind === 'reject' ? { rejected: true, reason: a.data } : { sdp: a.data });
    }
    fail(405, 'Método no permitido.');
  }

  // ---------- Compartir perfiles con un código ----------
  // El código guarda una copia del perfil (versión, cargador, mods y su configuración). Compartir de nuevo la actualiza.
  if (p === '/api/profiles/share' && m === 'POST') {
    const s = await auth(req, env), b = await body(req), now = Date.now();
    await limit(env, 'share:' + s.user.id, 30, 86400000);
    const row = await env.DB.prepare('SELECT * FROM profiles WHERE id = ? AND user_id = ?').bind(str(b.id, 24), s.user.id).first();
    if (!row) fail(404, 'Ese perfil no existe.');
    const d = JSON.parse(row.data);
    const snap = { name: d.name, version: d.version, loader: d.loader, ram: d.ram, icon: d.icon, color: d.color, server: b.withServer ? d.server : '', notes: d.notes, mods: d.mods, shaders: d.shaders, packs: d.packs, configs: d.configs };
    const ex = await env.DB.prepare('SELECT code FROM profile_shares WHERE profile_id = ?').bind(row.id).first();
    let code = ex && ex.code;
    if (code) await env.DB.prepare('UPDATE profile_shares SET data = ?, updated_at = ? WHERE code = ?').bind(JSON.stringify(snap), now, code).run();
    else {
      for (let i = 0; i < 5 && !code; i++) { const c = 'VX-' + randCode(4) + '-' + randCode(4); if (!(await env.DB.prepare('SELECT code FROM profile_shares WHERE code = ?').bind(c).first())) code = c; }
      if (!code) fail(500, 'No se pudo crear el código. Intenta de nuevo.');
      await env.DB.prepare('INSERT INTO profile_shares (code, owner_id, profile_id, data, created_at, updated_at) VALUES (?,?,?,?,?,?)').bind(code, s.user.id, row.id, JSON.stringify(snap), now, now).run();
    }
    return json({ code, updatedAt: now });
  }
  if (p === '/api/profiles/unshare' && m === 'POST') {
    const s = await auth(req, env), b = await body(req);
    await env.DB.prepare('DELETE FROM profile_shares WHERE profile_id = ? AND owner_id = ?').bind(str(b.id, 24), s.user.id).run();
    return json({ ok: true });
  }
  if (p === '/api/profiles/shared' && m === 'GET') {
    const s = await auth(req, env);
    const rows = await env.DB.prepare('SELECT code, profile_id, uses, updated_at FROM profile_shares WHERE owner_id = ?').bind(s.user.id).all();
    return json({ shares: rows.results.map((r) => ({ code: r.code, profileId: r.profile_id, uses: r.uses, updatedAt: r.updated_at })) });
  }
  const shareM = p.match(/^\/api\/share\/(VX-[A-Z0-9]{4}-[A-Z0-9]{4})(\/import)?$/);
  if (p.startsWith('/api/share/')) {
    const s = await auth(req, env);
    await limit(env, 'sharelook:' + s.user.id, 60, 600000);
    if (!shareM) fail(404, 'Ese código no existe. Revisa que esté bien escrito (VX-XXXX-XXXX).');
    const sh = await env.DB.prepare('SELECT ps.*, u.name AS owner_name FROM profile_shares ps JOIN users u ON u.id = ps.owner_id WHERE ps.code = ?').bind(shareM[1]).first();
    if (!sh) fail(404, 'Ese código no existe o ya no se comparte.');
    const d = JSON.parse(sh.data);
    if (!shareM[2] && m === 'GET') return json({ code: sh.code, owner: sh.owner_name, mine: sh.owner_id === s.user.id, uses: sh.uses, updatedAt: sh.updated_at, profile: d });
    if (shareM[2] && m === 'POST') {
      await limit(env, 'shareimp:' + s.user.id, 30, 86400000);
      const b = await body(req), now = Date.now();
      const c = await env.DB.prepare('SELECT COUNT(*) AS c FROM profiles WHERE user_id = ?').bind(s.user.id).first();
      if (c.c >= 20) fail(400, 'Ya tienes 20 perfiles: borra uno para cargar este.');
      const data = cleanProfile({ ...d, name: str(b.name, 40) || d.name, options: {} });
      const id = newId();
      await env.DB.prepare('INSERT INTO profiles (id, user_id, data, created_at, updated_at) VALUES (?,?,?,?,?)').bind(id, s.user.id, JSON.stringify(data), now, now).run();
      if (sh.owner_id !== s.user.id) {
        await env.DB.prepare('UPDATE profile_shares SET uses = uses + 1 WHERE code = ?').bind(sh.code).run();
        await notify(env, sh.owner_id, 'perfil', `${s.user.name} cargó tu perfil «${d.name}» con el código ${sh.code}.`);
      }
      return json({ profile: profileOut(await env.DB.prepare('SELECT * FROM profiles WHERE id = ?').bind(id).first()) });
    }
    fail(405, 'Método no permitido.');
  }

  // ---------- CurseForge (la clave vive solo aquí, en el servidor) ----------
  if (p.startsWith('/api/cf/')) return curseforge(req, env, url, p, m);

  // ---------- Reportes de jugadores ----------
  if (p === '/api/reports' && m === 'POST') {
    const s = await auth(req, env), b = await body(req);
    await limit(env, 'rep:' + s.user.id, 10, DAY);
    const q = str(b.target, 40).replace(/^@/, '');
    const t = await env.DB.prepare('SELECT id, name FROM users WHERE id = ? OR name = ? OR code = ?').bind(q, q, q.toUpperCase()).first();
    if (!t) fail(404, 'No encontré a ese jugador.');
    if (t.id === s.user.id) fail(400, 'No puedes reportarte a ti mismo.');
    const REASONS = ['acoso', 'trampas', 'nombre o foto inapropiada', 'spam', 'estafa', 'otro'];
    const reason = REASONS.includes(b.reason) ? b.reason : 'otro';
    const dup = await env.DB.prepare("SELECT 1 FROM reports WHERE reporter_id = ? AND target_id = ? AND status = 'abierto'").bind(s.user.id, t.id).first();
    if (dup) fail(409, `Ya tienes un reporte abierto sobre ${t.name}. El equipo lo está revisando.`);
    await env.DB.prepare('INSERT INTO reports (id, reporter_id, target_id, reason, details, created_at) VALUES (?,?,?,?,?,?)').bind(newId(), s.user.id, t.id, reason, str(b.details, 500), Date.now()).run();
    return json({ ok: true });
  }
  if (p === '/api/launcher/config' && m === 'GET') return json(await launcherConfig(env));

  // ---------- Administración (solo cuentas admin) ----------
  if (p.startsWith('/api/admin/')) {
    const s = await auth(req, env);
    if (!isAdmin(s.user)) fail(403, 'Solo para administradores.');
    if (p === '/api/admin/stats' && m === 'GET') {
      const now = Date.now(), one = (q, ...a) => env.DB.prepare(q).bind(...a).first().then((r) => r.c);
      const [users, online, premium, week, devices, banned, profiles, invites] = await Promise.all([
        one('SELECT COUNT(*) AS c FROM users'), one('SELECT COUNT(*) AS c FROM users WHERE last_seen > ?', now - ONLINE_MS),
        one('SELECT COUNT(*) AS c FROM users WHERE premium = 1'), one('SELECT COUNT(*) AS c FROM users WHERE created_at > ?', now - 7 * DAY),
        one("SELECT COUNT(*) AS c FROM sessions WHERE kind = 'device' AND expires_at > ?", now), one('SELECT COUNT(*) AS c FROM users WHERE banned = 1'),
        one('SELECT COUNT(*) AS c FROM profiles'), one('SELECT COUNT(*) AS c FROM invites WHERE created_at > ?', now - DAY)]);
      const days = await env.DB.prepare('SELECT CAST((created_at / 86400000) AS INTEGER) AS d, COUNT(*) AS c FROM users WHERE created_at > ? GROUP BY d ORDER BY d').bind(now - 14 * DAY).all();
      const dau = await env.DB.prepare('SELECT day AS d, COUNT(*) AS c FROM activity WHERE day > ? GROUP BY day ORDER BY day').bind(Math.floor(now / DAY) - 14).all();
      const topMods = await env.DB.prepare(`SELECT json_extract(j.value, '$.id') AS mid, MAX(json_extract(j.value, '$.name')) AS name, COUNT(DISTINCT p.user_id) AS users, COUNT(*) AS c
        FROM profiles p, json_each(p.data, '$.mods') j GROUP BY mid ORDER BY users DESC, c DESC LIMIT 12`).all();
      const loaders = await env.DB.prepare(`SELECT json_extract(data, '$.loader') AS k, COUNT(*) AS c FROM profiles GROUP BY k ORDER BY c DESC`).all();
      const versions = await env.DB.prepare(`SELECT json_extract(data, '$.version') AS k, COUNT(*) AS c FROM profiles GROUP BY k ORDER BY c DESC LIMIT 8`).all();
      const [launchers7, reportsOpen, active7] = await Promise.all([
        one("SELECT COUNT(DISTINCT user_id) AS c FROM sessions WHERE kind = 'device' AND last_used > ?", now - 7 * DAY),
        one("SELECT COUNT(*) AS c FROM reports WHERE status = 'abierto'"),
        one('SELECT COUNT(DISTINCT user_id) AS c FROM activity WHERE day > ?', Math.floor(now / DAY) - 7)]);
      return json({ users, online, premium, week, devices, banned, profiles, invites, launchers7, reportsOpen, active7,
        signups: days.results.map((r) => ({ day: r.d * DAY, count: r.c })), dau: dau.results.map((r) => ({ day: r.d * DAY, count: r.c })),
        topMods: topMods.results, loaders: loaders.results, versions: versions.results });
    }
    if (p === '/api/admin/users' && m === 'GET') {
      const q = str(url.searchParams.get('q') || '', 60), page = Math.max(0, parseInt(url.searchParams.get('page') || '0', 10) || 0);
      const filter = url.searchParams.get('f') || '';
      const where = ['1=1'], args = [];
      if (q) { where.push('(name LIKE ? OR email LIKE ? OR code LIKE ? OR mc_name LIKE ?)'); const l = `%${q}%`; args.push(l, l, l, l); }
      if (filter === 'online') { where.push('last_seen > ?'); args.push(Date.now() - ONLINE_MS); }
      if (filter === 'premium') where.push('premium = 1');
      if (filter === 'banned') where.push('banned = 1');
      if (filter === 'admin') where.push("role = 'admin'");
      const tot = await env.DB.prepare(`SELECT COUNT(*) AS c FROM users WHERE ${where.join(' AND ')}`).bind(...args).first();
      const rows = await env.DB.prepare(`SELECT * FROM users WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT 20 OFFSET ?`).bind(...args, page * 20).all();
      return json({ total: tot.c, page, users: rows.results.map((u) => ({ ...pub(u), email: /@oauth\.voxel$/.test(u.email) ? '(servicio externo)' : u.email, mcName: u.mc_name || '', createdAt: u.created_at, lastSeen: u.last_seen, banned: !!u.banned, banReason: u.ban_reason, role: u.role, admin: isAdmin(u) })) });
    }
    const ad = p.match(/^\/api\/admin\/users\/([a-f0-9]{24})\/detail$/);
    if (ad && m === 'GET') {
      const u = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(ad[1]).first();
      if (!u) fail(404, 'Ese usuario no existe.');
      const [sanc, reps, made, profs, devs, conns] = await Promise.all([
        env.DB.prepare('SELECT s.*, a.name AS by_name FROM sanctions s LEFT JOIN users a ON a.id = s.by_id WHERE s.user_id = ? ORDER BY s.created_at DESC LIMIT 50').bind(u.id).all(),
        env.DB.prepare('SELECT r.*, a.name AS reporter FROM reports r LEFT JOIN users a ON a.id = r.reporter_id WHERE r.target_id = ? ORDER BY r.created_at DESC LIMIT 30').bind(u.id).all(),
        env.DB.prepare('SELECT COUNT(*) AS c FROM reports WHERE reporter_id = ?').bind(u.id).first(),
        env.DB.prepare('SELECT COUNT(*) AS c FROM profiles WHERE user_id = ?').bind(u.id).first(),
        env.DB.prepare("SELECT device_name, last_used FROM sessions WHERE user_id = ? AND kind = 'device' AND expires_at > ? ORDER BY last_used DESC LIMIT 10").bind(u.id, Date.now()).all(),
        env.DB.prepare('SELECT provider FROM oauth_accounts WHERE user_id = ?').bind(u.id).all()]);
      return json({
        user: { ...pub(u), email: /@oauth\.voxel$/.test(u.email) ? '(servicio externo)' : u.email, mcName: u.mc_name || '', createdAt: u.created_at, lastSeen: u.last_seen, banned: !!u.banned, banUntil: u.banned_until, banReason: u.ban_reason, role: u.role, admin: isAdmin(u) },
        sanctions: sanc.results.map((x) => ({ kind: x.kind, reason: x.reason, until: x.until, by: x.by_name || '', at: x.created_at })),
        reports: reps.results.map((x) => ({ id: x.id, reason: x.reason, details: x.details, status: x.status, reporter: x.reporter || '', at: x.created_at })),
        reportsMade: made.c, profiles: profs.c, devices: devs.results.map((d) => ({ name: d.device_name, lastUsed: d.last_used })), connections: conns.results.map((c) => c.provider)
      });
    }
    const au = p.match(/^\/api\/admin\/users\/([a-f0-9]{24})$/);
    if (au && m === 'POST') {
      const b = await body(req), id = au[1], now = Date.now();
      if (id === s.user.id && ('banned' in b || 'role' in b)) fail(400, 'No puedes suspenderte ni quitarte el admin a ti mismo.');
      const u = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
      if (!u) fail(404, 'Ese usuario no existe.');
      const st = [], log = [], reason = str(b.reason, 140);
      if ('banned' in b) {
        const days = Math.max(0, Math.min(3650, parseInt(b.days, 10) || 0)), until = b.banned && days ? now + days * DAY : 0;
        st.push(env.DB.prepare('UPDATE users SET banned = ?, ban_reason = ?, banned_until = ? WHERE id = ?').bind(b.banned ? 1 : 0, b.banned ? reason : '', until, id));
        if (b.banned) st.push(env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id));
        st.push(sanction(env, id, b.banned ? 'suspension' : 'reactivacion', reason, until, s.user.id));
        log.push([b.banned ? 'suspender' : 'reactivar', b.banned ? (days ? `${days} día(s)` : 'permanente') + (reason ? ' · ' + reason : '') : '']);
      }
      if (b.warn) { st.push(sanction(env, id, 'aviso', reason, 0, s.user.id)); log.push(['aviso', reason]); }
      if (str(b.note, 300)) { st.push(sanction(env, id, 'nota', str(b.note, 300), 0, s.user.id)); log.push(['nota', str(b.note, 300)]); }
      if ('role' in b) { st.push(env.DB.prepare('UPDATE users SET role = ? WHERE id = ?').bind(b.role === 'admin' ? 'admin' : '', id)); log.push([b.role === 'admin' ? 'dar admin' : 'quitar admin', '']); }
      if (b.resetPremium) { st.push(env.DB.prepare("UPDATE users SET premium = 0, mc_name = NULL, mc_uuid = NULL WHERE id = ?").bind(id)); log.push(['restablecer premium', '']); }
      if (b.resetAvatar) { st.push(env.DB.prepare('DELETE FROM avatars WHERE user_id = ?').bind(id), env.DB.prepare('UPDATE users SET avatar_ver = 0 WHERE id = ?').bind(id)); log.push(['quitar foto', '']); }
      if (b.resetProfile) { st.push(env.DB.prepare("UPDATE users SET bio = '', custom_status = '' WHERE id = ?").bind(id)); log.push(['borrar descripción', '']); }
      if (b.logout) { st.push(env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id)); log.push(['cerrar sesiones', '']); }
      if (str(b.message, 200)) log.push(['mensaje', str(b.message, 200)]);
      for (const [a2, d2] of log) st.push(auditStmt(env, s.user.id, a2, id, `${u.name}${d2 ? ' · ' + d2 : ''}`));
      if (st.length) await env.DB.batch(st);
      if (str(b.message, 200)) await notify(env, id, 'admin', 'Mensaje del equipo VOXEL: ' + str(b.message, 200), {});
      if (b.warn) await notify(env, id, 'admin', 'Aviso del equipo VOXEL' + (reason ? ': ' + reason : '') + '. Si se repite, la cuenta puede ser suspendida.', {});
      return json({ ok: true });
    }
    if (p === '/api/admin/reports' && m === 'GET') {
      const status = ['abierto', 'resuelto', 'descartado'].includes(url.searchParams.get('status')) ? url.searchParams.get('status') : 'abierto';
      const rows = await env.DB.prepare(`SELECT r.*, a.name AS reporter, t.name AS target, t.banned AS tbanned, (SELECT COUNT(*) FROM reports x WHERE x.target_id = r.target_id) AS total
        FROM reports r LEFT JOIN users a ON a.id = r.reporter_id LEFT JOIN users t ON t.id = r.target_id WHERE r.status = ? ORDER BY r.created_at DESC LIMIT 50`).bind(status).all();
      return json({ reports: rows.results.map((x) => ({ id: x.id, reason: x.reason, details: x.details, status: x.status, note: x.note, reporter: x.reporter || '(borrado)', target: x.target || '(borrado)', targetId: x.target_id, targetBanned: !!x.tbanned, totalAgainst: x.total, at: x.created_at })) });
    }
    const ar = p.match(/^\/api\/admin\/reports\/([a-f0-9]{24})$/);
    if (ar && m === 'POST') {
      const b = await body(req), st2 = ['resuelto', 'descartado', 'abierto'].includes(b.status) ? b.status : 'resuelto';
      const rep = await env.DB.prepare('SELECT r.*, t.name AS target FROM reports r LEFT JOIN users t ON t.id = r.target_id WHERE r.id = ?').bind(ar[1]).first();
      if (!rep) fail(404, 'Ese reporte no existe.');
      await env.DB.batch([
        env.DB.prepare('UPDATE reports SET status = ?, note = ?, handled_by = ?, handled_at = ? WHERE id = ?').bind(st2, str(b.note, 300), s.user.id, Date.now(), rep.id),
        auditStmt(env, s.user.id, 'reporte ' + st2, rep.target_id, `${rep.target || ''} · ${rep.reason}${str(b.note, 300) ? ' · ' + str(b.note, 300) : ''}`)]);
      if (st2 === 'resuelto') await notify(env, rep.reporter_id, 'admin', `Revisamos tu reporte sobre ${rep.target || 'un jugador'} y tomamos medidas. ¡Gracias!`, {});
      return json({ ok: true });
    }
    if (p === '/api/admin/launcher' && m === 'GET') return json(await launcherConfig(env));
    if (p === '/api/admin/launcher' && m === 'POST') {
      const b = await body(req), cfg = await launcherConfig(env), changes = [];
      if (b.maintenance) { cfg.maintenance = { on: !!b.maintenance.on, msg: str(b.maintenance.msg, 200) }; changes.push('mantenimiento ' + (cfg.maintenance.on ? 'activado' : 'desactivado')); }
      if ('minVersion' in b) { const v = str(b.minVersion, 20); if (v && !/^\d+\.\d+\.\d+$/.test(v)) fail(400, 'Versión no válida (ej.: 0.2.0).'); cfg.minVersion = v; changes.push('versión mínima ' + (v || 'ninguna')); }
      if (b.blockMod) { const x = b.blockMod; if (!str(x.id, 40)) fail(400, 'Falta el mod.'); cfg.blockedMods = cfg.blockedMods.filter((m2) => m2.id !== x.id); cfg.blockedMods.unshift({ id: str(x.id, 40), name: str(x.name, 80) || str(x.id, 40), reason: str(x.reason, 140) }); cfg.blockedMods = cfg.blockedMods.slice(0, 100); changes.push('bloquear mod ' + (str(x.name, 80) || x.id)); }
      if (b.unblockMod) { cfg.blockedMods = cfg.blockedMods.filter((m2) => m2.id !== b.unblockMod); changes.push('desbloquear mod ' + str(b.unblockMod, 40)); }
      await env.DB.batch([
        env.DB.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').bind('launcher', JSON.stringify(cfg)),
        ...changes.map((c) => auditStmt(env, s.user.id, 'launcher', null, c))]);
      return json(cfg);
    }
    if (p === '/api/admin/audit' && m === 'GET') {
      const page = Math.max(0, parseInt(url.searchParams.get('page') || '0', 10) || 0);
      const rows = await env.DB.prepare('SELECT a.*, u.name AS admin FROM audit a LEFT JOIN users u ON u.id = a.admin_id ORDER BY a.created_at DESC LIMIT 30 OFFSET ?').bind(page * 30).all();
      const tot = await env.DB.prepare('SELECT COUNT(*) AS c FROM audit').first();
      return json({ total: tot.c, page, items: rows.results.map((x) => ({ admin: x.admin || '?', action: x.action, detail: x.detail, at: x.created_at })) });
    }
    if (p === '/api/admin/announce' && m === 'POST') {
      const b = await body(req), text = str(b.text, 240);
      await env.DB.prepare('UPDATE announcements SET active = 0').run();
      if (text) await env.DB.prepare('INSERT INTO announcements (id, text, level, active, created_by, created_at) VALUES (?,?,?,?,?,?)')
        .bind(newId(), text, ['info', 'aviso', 'evento'].includes(b.level) ? b.level : 'info', 1, s.user.id, Date.now()).run();
      await auditStmt(env, s.user.id, text ? 'anuncio' : 'quitar anuncio', null, text).run();
      return json({ announcement: await activeAnnouncement(env) });
    }
    fail(404, 'No encontrado.');
  }

  // Verificar Minecraft premium desde el mod: el juego (con la sesión real del jugador) avisa a Mojang
  // que «entra» a un servidor con un código de un solo uso, y aquí le preguntamos a Mojang si fue cierto.
  if (p === '/api/mc/challenge' && m === 'POST') {
    const s = await auth(req, env);
    await limit(env, 'mcc:' + s.user.id, 30, 3600000);
    const serverId = hex(rand(20));
    await env.DB.prepare('INSERT OR REPLACE INTO mc_challenges (user_id, server_id, created_at) VALUES (?,?,?)').bind(s.user.id, serverId, Date.now()).run();
    return json({ serverId });
  }
  if (p === '/api/mc/verify' && m === 'POST') {
    const s = await auth(req, env), b = await body(req), name = str(b.name, 16);
    if (!NAME_RE.test(name)) fail(400, 'Nombre de Minecraft no válido.');
    const ch = await env.DB.prepare('SELECT server_id, created_at FROM mc_challenges WHERE user_id = ?').bind(s.user.id).first();
    if (!ch || Date.now() - ch.created_at > 120000) fail(410, 'La verificación expiró. Inténtalo de nuevo.');
    await env.DB.prepare('DELETE FROM mc_challenges WHERE user_id = ?').bind(s.user.id).run();
    let r;
    try { r = await fetch(`https://sessionserver.mojang.com/session/minecraft/hasJoined?username=${encodeURIComponent(name)}&serverId=${ch.server_id}`, { headers: { 'User-Agent': 'VOXEL/1.0' } }); }
    catch (e) { fail(502, 'Mojang no respondió. Inténtalo en un rato.'); }
    if (r.status === 204 || r.status === 404) fail(403, 'Mojang no confirmó tu cuenta. ¿Entraste a Minecraft con tu cuenta de Microsoft?');
    if (!r.ok) { console.log('hasJoined', r.status); fail(502, 'Mojang no respondió. Inténtalo en un rato.'); }
    const pr = await r.json().catch(() => ({}));
    if (!pr.id || !pr.name) fail(403, 'Mojang no confirmó tu cuenta.');
    // La cuenta de Minecraft solo puede estar verificada en un usuario VOXEL a la vez
    await env.DB.batch([
      env.DB.prepare("UPDATE users SET premium = 0, mc_name = NULL, mc_uuid = NULL WHERE mc_uuid = ? AND id != ?").bind(pr.id, s.user.id),
      env.DB.prepare("UPDATE users SET premium = 1, mc_name = ?, mc_uuid = ?, premium_note = '' WHERE id = ?").bind(pr.name, pr.id, s.user.id)
    ]);
    if (!s.user.premium) await notify(env, s.user.id, 'premium', `Minecraft premium verificado: ${pr.name}`, {});
    return meResponse(env, s.user.id);
  }

  // Vincular launcher o mod: el dispositivo pide un código, la web lo aprueba
  if (p === '/api/devices/start' && m === 'POST') {
    const b = await body(req);
    await limit(env, 'dev:' + ipOf(req), 20, 3600000);
    const device = hex(rand(32)); let userCode;
    for (let i = 0; i < 6; i++) { userCode = randCode(6); if (!(await env.DB.prepare('SELECT 1 FROM device_codes WHERE user_code = ?').bind(userCode).first())) break; }
    const now = Date.now();
    await env.DB.prepare('INSERT INTO device_codes (device_hash, user_code, device_name, created_at, expires_at) VALUES (?,?,?,?,?)')
      .bind(await sha256(device), userCode, str(b.device, 60) || 'Launcher VOXEL', now, now + 600000).run();
    return json({ deviceCode: device, userCode, expiresIn: 600, interval: 3 });
  }
  if (p === '/api/devices/poll' && m === 'POST') {
    const b = await body(req), dh = await sha256(str(b.deviceCode, 64));
    const row = await env.DB.prepare('SELECT * FROM device_codes WHERE device_hash = ?').bind(dh).first();
    if (!row || row.expires_at < Date.now()) fail(410, 'El código expiró. Pide uno nuevo.');
    if (!row.user_id) return json({ status: 'pending' });
    await env.DB.prepare('DELETE FROM device_codes WHERE device_hash = ?').bind(dh).run();
    const token = await createSession(env, row.user_id, 'device', row.device_name);
    const user = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(row.user_id).first();
    return json({ status: 'ok', token, user: pub(user, { self: true }) });
  }
  if (p === '/api/devices/link' && m === 'POST') {
    const s = await auth(req, env), b = await body(req);
    await limit(env, 'link:' + s.user.id, 15, 900000);
    const code = str(b.code, 6).toUpperCase();
    const row = await env.DB.prepare('SELECT * FROM device_codes WHERE user_code = ?').bind(code).first();
    if (!row || row.expires_at < Date.now()) fail(404, 'Ese código no existe o ya expiró. Revisa el launcher.');
    if (row.user_id) fail(409, 'Ese código ya se usó.');
    await env.DB.prepare('UPDATE device_codes SET user_id = ? WHERE device_hash = ?').bind(s.user.id, row.device_hash).run();
    return json({ ok: true, device: row.device_name });
  }
  if (p === '/api/devices' && m === 'GET') {
    const s = await auth(req, env);
    const rows = await env.DB.prepare("SELECT token_hash, device_name, created_at, last_used FROM sessions WHERE user_id = ? AND kind = 'device' AND expires_at > ? ORDER BY created_at DESC").bind(s.user.id, Date.now()).all();
    return json({ devices: rows.results.map((r) => ({ id: r.token_hash.slice(0, 16), name: r.device_name || 'Launcher VOXEL', createdAt: r.created_at, lastUsed: r.last_used })) });
  }
  if (p === '/api/devices/remove' && m === 'POST') {
    const s = await auth(req, env), b = await body(req), id = str(b.id, 16);
    if (!/^[a-f0-9]{16}$/.test(id)) fail(400, 'Dispositivo no válido.');
    await env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND kind = 'device' AND substr(token_hash, 1, 16) = ?").bind(s.user.id, id).run();
    return json({ ok: true });
  }

  // Borrar la cuenta (y todo lo suyo)
  if (p === '/api/me/delete' && m === 'POST') {
    const s = await auth(req, env), b = await body(req);
    if (s.user.pass_hash) {
      const h = await hashPassword(typeof b.password === 'string' ? b.password : '', s.user.pass_salt, s.user.pass_iter);
      if (!safeEqual(h.hash, s.user.pass_hash)) fail(401, 'La contraseña no es correcta.');
    } else if (b.confirm !== 'BORRAR') fail(400, 'Escribe BORRAR para confirmar.');
    const id = s.user.id;
    await env.DB.batch([
      env.DB.prepare('DELETE FROM avatars WHERE user_id = ?').bind(id),
      env.DB.prepare('DELETE FROM oauth_accounts WHERE user_id = ?').bind(id),
      env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id),
      env.DB.prepare('DELETE FROM friends WHERE a = ? OR b = ?').bind(id, id),
      env.DB.prepare('DELETE FROM hidden WHERE user_id = ? OR other_id = ?').bind(id, id),
      env.DB.prepare('DELETE FROM invites WHERE from_id = ? OR to_id = ?').bind(id, id),
      env.DB.prepare('DELETE FROM profile_shares WHERE owner_id = ?').bind(id),
      env.DB.prepare('DELETE FROM rooms WHERE host_id = ?').bind(id),
      env.DB.prepare('DELETE FROM messages WHERE from_id = ? OR to_id = ?').bind(id, id),
      env.DB.prepare('DELETE FROM host_prefs WHERE user_id = ?').bind(id), env.DB.prepare('DELETE FROM room_joins WHERE user_id = ?').bind(id),
      env.DB.prepare('DELETE FROM room_signals WHERE from_id = ? OR to_id = ?').bind(id, id),
      env.DB.prepare('DELETE FROM profiles WHERE user_id = ?').bind(id),
      env.DB.prepare('DELETE FROM users WHERE id = ?').bind(id)
    ]);
    return json({ ok: true }, 200, { 'Set-Cookie': 'vx_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' + (secure ? '; Secure' : '') });
  }

  fail(404, 'Ruta no encontrada.');
}

async function meResponse(env, id) {
  const u = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
  const k = await avatarKinds(env, [id]);
  return json({ user: pub(u, { self: true, avatarKind: k[id] }) });
}

async function pendingInvites(env, me) {
  const rows = await env.DB.prepare(`SELECT i.id, i.address, i.world, i.created_at, u.id AS uid, u.name FROM invites i JOIN users u ON u.id = i.from_id
    WHERE i.to_id = ? AND i.status = 'pending' AND i.created_at > ? ORDER BY i.created_at DESC LIMIT 10`).bind(me, Date.now() - 600000).all();
  return rows.results.map((r) => ({ id: r.id, address: r.address, world: r.world, createdAt: r.created_at, from: { id: r.uid, name: r.name } }));
}

// Revisa la «firma» del archivo para no aceptar algo que no sea imagen
function looksLikeImage(b, type) {
  if (type === 'image/png') return b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
  if (type === 'image/jpeg') return b[0] === 0xff && b[1] === 0xd8;
  if (type === 'image/gif') return b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46;
  if (type === 'image/webp') return b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45;
  return false;
}

// ---------- Microsoft, Google y Discord: volver del servicio ----------
const redirect = (origin, err, hash, ok) => new Response(null, { status: 302, headers: { Location: `${origin}/?${err ? 'oauth_error=' + err : 'oauth_ok=' + ok}#${hash}` } });

async function uniqueName(env, base) {
  let n = (base || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 16);
  if (n.length < 3) n = 'Jugador';
  for (let i = 0; i < 8; i++) {
    const cand = i === 0 ? n : n.slice(0, 12) + String(Math.floor(1000 + Math.random() * 9000));
    if (!(await env.DB.prepare('SELECT 1 FROM users WHERE name = ?').bind(cand).first())) return cand;
  }
  return 'VX' + hex(rand(5));
}

async function oauthCallback(req, env, url, prov, secure) {
  const clear = `vx_oauth=; Path=/api/auth/callback; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;
  const beta = cookieOf(req, 'vx_next') === 'beta';
  const go = (res) => {
    const h = new Headers(res.headers); h.append('Set-Cookie', clear);
    if (beta && h.get('Location')) h.set('Location', h.get('Location').replace(url.origin + '/?', url.origin + '/beta/?'));
    return new Response(null, { status: res.status, headers: h });
  };
  let res;
  try { res = await oauthFinish(env, prov, url.origin, url, cookieOf(req, 'vx_oauth')); }
  catch (e) { if (!(e instanceof OAuthError)) console.error(e && e.stack || e); return go(redirect(url.origin, e instanceof OAuthError ? e.code : 'servidor', 'entrar')); }
  // Launcher: guardar la sesión de Minecraft para que la recoja la app (una sola vez, 5 minutos)
  if (res.linkUser && res.linkUser.startsWith('mc:')) {
    const t = res.linkUser.slice(3), mc = res.info.minecraft || { error: 'minecraft' };
    const row = await env.DB.prepare('SELECT user_id FROM mc_tickets WHERE ticket = ?').bind(t).first();
    const h = new Headers({ Location: `${url.origin}/mc-ok?${mc.error ? 'error=' + mc.error + (mc.detail ? '&d=' + encodeURIComponent(mc.detail) : '') : 'ok=1'}` }); h.append('Set-Cookie', clear);
    if (!row) return new Response(null, { status: 302, headers: h });
    if (mc.error) await env.DB.prepare('UPDATE mc_tickets SET error = ? WHERE ticket = ?').bind(mc.error + (mc.detail ? '|' + mc.detail : ''), t).run();
    else await env.DB.batch([
      env.DB.prepare('UPDATE mc_tickets SET result = ? WHERE ticket = ?').bind(JSON.stringify({ name: mc.name, uuid: mc.uuid, access: mc.access, expires: mc.expires, refresh: res.refresh }), t),
      env.DB.prepare("UPDATE users SET premium = 1, mc_name = ?, premium_note = '' WHERE id = ?").bind(mc.name, row.user_id)
    ]);
    return new Response(null, { status: 302, headers: h });
  }
  const { info, linkUser } = res, now = Date.now(), mcn = info.minecraft && info.minecraft.name ? info.minecraft : null, mcErr = info.minecraft && info.minecraft.error;
  const existing = await env.DB.prepare('SELECT user_id FROM oauth_accounts WHERE provider = ? AND sub = ?').bind(prov, info.sub).first();
  const premiumSql = (uid) => mcn ? [env.DB.prepare("UPDATE users SET premium = 1, mc_name = ?, premium_note = '' WHERE id = ?").bind(mcn.name, uid)]
    : prov === 'microsoft' ? [env.DB.prepare('UPDATE users SET premium_note = ? WHERE id = ? AND premium = 0').bind(mcErr || 'minecraft', uid)] : [];

  // Conectar a la cuenta ya abierta (desde Seguridad)
  if (linkUser) {
    if (existing && existing.user_id !== linkUser) return go(redirect(url.origin, 'ya-conectada', 'cuenta'));
    await env.DB.batch([
      env.DB.prepare('INSERT OR REPLACE INTO oauth_accounts (provider, sub, user_id, email, label, created_at) VALUES (?,?,?,?,?,?)').bind(prov, info.sub, linkUser, info.email, info.label.slice(0, 60), now),
      ...premiumSql(linkUser)
    ]);
    return go(redirect(url.origin, null, 'cuenta', mcn ? 'premium' : prov === 'microsoft' ? 'conectada-sin-premium' : 'conectada'));
  }

  let userId = existing && existing.user_id, created = false;
  if (!userId && info.email) {
    // Mismo correo verificado que una cuenta existente: se conecta a esa cuenta
    // Solo si esa cuenta tampoco tiene contraseña; si la tiene, debe entrar con ella y conectar el servicio desde Seguridad
    // (así nadie puede adueñarse de una cuenta registrando antes el correo de otra persona)
    const byEmail = await env.DB.prepare('SELECT id, pass_hash FROM users WHERE email = ?').bind(info.email.toLowerCase()).first();
    if (byEmail && byEmail.pass_hash) return go(redirect(url.origin, 'correo-existe', 'entrar'));
    if (byEmail) userId = byEmail.id;
  }
  if (!userId) {
    userId = newId(); created = true;
    const name = await uniqueName(env, mcn ? mcn.name : info.name || info.label);
    let code;
    for (let i = 0; i < 6; i++) { code = 'VX-' + randCode(4); if (!(await env.DB.prepare('SELECT 1 FROM users WHERE code = ?').bind(code).first())) break; }
    const email = (info.email || `${prov}.${info.sub}@oauth.voxel`).toLowerCase().slice(0, 254);
    await env.DB.prepare("INSERT INTO users (id, name, email, code, pass_hash, pass_salt, pass_iter, created_at, last_seen, status) VALUES (?,?,?,?,'','',0,?,?,'En la web')")
      .bind(userId, name, email, code, now, now).run();
  }
  await env.DB.batch([
    env.DB.prepare('INSERT OR REPLACE INTO oauth_accounts (provider, sub, user_id, email, label, created_at) VALUES (?,?,?,?,?,?)').bind(prov, info.sub, userId, info.email, info.label.slice(0, 60), now),
    ...premiumSql(userId)
  ]);
  const token = await createSession(env, userId, 'web');
  const r = redirect(url.origin, null, 'cuenta', mcn ? 'premium' : prov === 'microsoft' ? (created ? 'nueva-sin-premium' : 'login-sin-premium') : created ? 'nueva' : 'login');
  const h = new Headers(r.headers); h.append('Set-Cookie', sessionCookie(token, WEB_SESSION_DAYS, secure));
  return go(new Response(null, { status: 302, headers: h })); // go() devuelve al launcher si se entró desde ahí
}


// ---------- Notificaciones, anuncios y perfiles ----------
async function notify(env, userId, kind, text, data) {
  await env.DB.prepare('INSERT INTO notifications (id, user_id, kind, text, data, created_at) VALUES (?,?,?,?,?,?)')
    .bind(newId(), userId, kind, text.slice(0, 200), JSON.stringify(data || {}), Date.now()).run();
  // Se guardan las 100 más nuevas
  await env.DB.prepare('DELETE FROM notifications WHERE user_id = ? AND id NOT IN (SELECT id FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 100)').bind(userId, userId).run();
}
async function activeAnnouncement(env) {
  const a = await env.DB.prepare('SELECT id, text, level, created_at FROM announcements WHERE active = 1 ORDER BY created_at DESC LIMIT 1').first();
  return a ? { id: a.id, text: a.text, level: a.level, createdAt: a.created_at } : null;
}
const LOADERS = ['vanilla', 'fabric', 'forge', 'neoforge', 'quilt'];
// ---------- Versiones de Minecraft y cargadores ----------
// NeoForge: 21.1.77 → Minecraft 1.21.1 · 20.2.x → 1.20.2 · 21.0.x → 1.21 · desde 26.x: 26.4.1.5 → 26.4.1
export function neoMc(v) {
  const p = String(v).split('-')[0].split('.');
  if (Number(p[0]) >= 26) { const mc = p.slice(0, -1); if (mc.length === 3 && mc[2] === '0') mc.pop(); return mc.join('.'); }
  if (Number(p[0]) < 20 || p.length < 2) return '';
  return '1.' + p[0] + (p[1] !== '0' ? '.' + p[1] : '');
}
const vcmp = (a, b) => { const x = String(a).split(/[.-]/).map((n) => parseInt(n, 10) || 0), y = String(b).split(/[.-]/).map((n) => parseInt(n, 10) || 0); for (let i = 0; i < Math.max(x.length, y.length); i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); } return 0; };
async function allVersions(fresh) {
  const key = new Request('https://voxel.cache/versions/v3');
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  if (cache && !fresh) { const hit = await cache.match(key); if (hit) return hit.json(); }
  const get = async (u, kind = 'json') => { try { const r = await fetch(u, { headers: { 'User-Agent': 'VOXEL/1.0' } }); if (!r.ok) return null; return kind === 'json' ? await r.json() : await r.text(); } catch (_) { return null; } };
  const [man, fg, fl, qg, ql, forge, promos, neo] = await Promise.all([
    get('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json'),
    get('https://meta.fabricmc.net/v2/versions/game'), get('https://meta.fabricmc.net/v2/versions/loader'),
    get('https://meta.quiltmc.org/v3/versions/game'), get('https://meta.quiltmc.org/v3/versions/loader'),
    get('https://files.minecraftforge.net/net/minecraftforge/forge/maven-metadata.json'), get('https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json'),
    get('https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml', 'text')
  ]);
  const REL = /^\d+\.\d+(\.\d+)?$/;
  const out = { updated: Date.now(), releases: [], fabric: [], fabricLoaders: [], quilt: [], quiltLoaders: [], forge: {}, forgeRec: {}, neoforge: {} };
  if (man) out.releases = man.versions.filter((v) => v.type === 'release' && REL.test(v.id)).map((v) => ({ id: v.id, date: (v.releaseTime || '').slice(0, 10) }));
  if (fg) out.fabric = fg.filter((v) => v.stable && REL.test(v.version)).map((v) => v.version);
  if (fl) out.fabricLoaders = fl.slice(0, 40).map((v) => ({ v: v.version, stable: !!v.stable }));
  if (qg) out.quilt = qg.filter((v) => v.stable && REL.test(v.version)).map((v) => v.version);
  if (ql) out.quiltLoaders = ql.slice(0, 40).map((v) => ({ v: v.version, stable: !/beta|alpha|pre|rc/i.test(v.version) }));
  if (forge) for (const [mc, list] of Object.entries(forge)) if (REL.test(mc)) out.forge[mc] = list.map((x) => x.slice(mc.length + 1)).sort(vcmp).reverse().slice(0, 30);
  if (promos && promos.promos) for (const [k, v] of Object.entries(promos.promos)) { const mc = k.replace(/-(recommended|latest)$/, ''); if (REL.test(mc) && (k.endsWith('-recommended') || !out.forgeRec[mc])) out.forgeRec[mc] = v; }
  if (neo) for (const v of [...neo.matchAll(/<version>([^<]+)<\/version>/g)].map((x) => x[1])) { const mc = neoMc(v); if (!mc || !REL.test(mc)) continue; (out.neoforge[mc] = out.neoforge[mc] || []).push(v); }
  for (const mc of Object.keys(out.neoforge)) out.neoforge[mc] = out.neoforge[mc].sort(vcmp).reverse().slice(0, 30);
  if (cache && out.releases.length) await cache.put(key, new Response(JSON.stringify(out), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=21600' } }));
  return out;
}
// Quién puede entrar a una sala: amigos mutuos y, si es «solo invitados», con invitación del anfitrión
async function roomAccess(env, r, me) {
  const both = await env.DB.prepare('SELECT COUNT(*) AS c FROM friends WHERE (a = ?1 AND b = ?2) OR (a = ?2 AND b = ?1)').bind(me, r.host_id).first();
  if (both.c < 2) fail(403, 'Solo los amigos pueden entrar a este mundo.');
  if (r.access === 'invited') {
    const inv = await env.DB.prepare("SELECT 1 FROM invites WHERE from_id = ? AND to_id = ? AND address = ?").bind(r.host_id, me, 'voxel:' + r.id).first();
    if (!inv) fail(403, 'Este mundo es solo para invitados.');
  }
}
function cleanProfile(b) {
  const name = str(b.name, 40); if (!name) fail(400, 'Ponle un nombre al perfil.');
  const version = str(b.version, 20); if (!/^\d+\.\d+(\.\d+)?$/.test(version)) fail(400, 'Versión de Minecraft no válida.');
  const loader = LOADERS.includes(b.loader) ? b.loader : 'vanilla';
  const ram = Math.min(32768, Math.max(1024, parseInt(b.ram, 10) || 4096));
  const list = (a, n) => (Array.isArray(a) ? a : []).slice(0, n).map((x) => ({ id: str(x && x.id, 80), name: str(x && x.name, 80), slug: str(x && x.slug, 80), source: str(x && x.source, 20), version: str(x && x.version, 40), ...(x && x.off ? { off: true } : {}) })).filter((x) => x.id || x.name);
  return {
    name, version, loader, ram,
    icon: str(b.icon, 20) || 'grass', color: /^#[0-9A-Fa-f]{6}$/.test(b.color || '') ? b.color : '#A6F77B',
    mods: list(b.mods, 300), shaders: list(b.shaders, 30), packs: list(b.packs, 50),
    jvmArgs: str(b.jvmArgs, 300), resolution: str(b.resolution, 20), server: str(b.server, 120), notes: str(b.notes, 300),
    options: cleanOptions(b.options), configs: cleanConfigs(b.configs), ...cleanPack(b.pack),
    loaderVersion: loader !== 'vanilla' && /^[\w.+-]{1,40}$/.test(b.loaderVersion || '') ? b.loaderVersion : ''
  };
}
// Modpack del perfil (de dónde viene y qué versión)
function cleanPack(x) {
  if (!x || typeof x !== 'object' || !['modrinth', 'curseforge'].includes(x.src)) return {};
  const pk = { src: x.src, id: str(x.id, 40), ver: str(x.ver, 40), name: str(x.name, 80), verName: str(x.verName, 80), loaderVersion: /^[\w.+-]{1,40}$/.test(x.loaderVersion || '') ? x.loaderVersion : '', icon: /^https:\/\/[\w.-]+\/[\w./%+-]{1,300}$/.test(x.icon || '') ? x.icon : '' };
  if (x.src === 'modrinth') { pk.url = /^https:\/\/cdn\.modrinth\.com\/[\w./%+-]{1,300}$/.test(x.url || '') ? x.url : ''; pk.sha1 = /^[0-9a-f]{40}$/.test(x.sha1 || '') ? x.sha1 : ''; }
  if (!pk.id || !pk.ver || (x.src === 'modrinth' && !pk.url)) return {};
  return { pack: pk };
}
// Configuración fácil de mods: { mod: { clave: valor simple } }, máx. ~6 KB
function cleanConfigs(c) {
  const out = {};
  if (!c || typeof c !== 'object') return out;
  for (const [mod, vals] of Object.entries(c).slice(0, 60)) {
    if (!/^[\w-]{1,40}$/.test(mod) || !vals || typeof vals !== 'object') continue;
    const o = {};
    for (const [k, v] of Object.entries(vals).slice(0, 20)) {
      if (!/^[\w-]{1,40}$/.test(k)) continue;
      if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) o[k] = v;
      else if (typeof v === 'string') o[k] = v.slice(0, 40);
    }
    out[mod] = o;
  }
  return JSON.stringify(out).length > 6000 ? {} : out;
}
// Ajustes del juego (options.txt de Minecraft)
function cleanOptions(o) {
  o = o && typeof o === 'object' ? o : {};
  const num = (v, a, z, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(z, Math.max(a, Math.round(n))) : d; };
  const base = {
    renderDistance: num(o.renderDistance, 2, 32, 12), fov: num(o.fov, 30, 110, 70), guiScale: num(o.guiScale, 0, 4, 0),
    maxFps: num(o.maxFps, 30, 260, 120), lang: ['es_es', 'es_mx', 'es_cl', 'en_us', 'pt_br'].includes(o.lang) ? o.lang : 'es_es',
    vsync: !!o.vsync, graphics: ['fast', 'fancy'].includes(o.graphics) ? o.graphics : 'fancy'
  };
  // opciones extra: solo se guardan si el jugador las eligió
  const out = base;
  for (const [k, a, z] of [['simulationDistance', 5, 32], ['particles', 0, 2], ['gamma', 0, 100], ['volMaster', 0, 100], ['volMusic', 0, 100]]) if (o[k] !== undefined) out[k] = num(o[k], a, z, a);
  for (const k of ['entityShadows', 'autoJump', 'toggleSprint', 'toggleCrouch']) if (o[k] !== undefined) out[k] = !!o[k];
  if (o.keys && typeof o.keys === 'object') {
    const keys = {};
    for (const [id, code] of Object.entries(o.keys).slice(0, 300)) if (/^[\w.-]{3,100}$/.test(id) && /^key\.(keyboard|mouse)\.[\w.]{1,30}$/.test(String(code))) keys[id] = String(code);
    out.keys = keys;
  }
  return out;
}
function profileOut(r) { return { id: r.id, ...JSON.parse(r.data), createdAt: r.created_at, updatedAt: r.updated_at, lastPlayed: r.last_played }; }


// ---------- Moderación ----------
async function checkBan(env, u) {
  if (u.banned_until && u.banned_until <= Date.now()) {
    await env.DB.prepare("UPDATE users SET banned = 0, ban_reason = '', banned_until = 0 WHERE id = ?").bind(u.id).run();
    u.banned = 0; return;
  }
  const until = u.banned_until ? ' hasta el ' + new Date(u.banned_until).toLocaleDateString('es-CL', { timeZone: 'America/Santiago' }) : '';
  fail(403, `Tu cuenta está suspendida${until}${u.ban_reason ? ': ' + u.ban_reason : '.'}`);
}
const sanction = (env, userId, kind, reason, until, by) => env.DB.prepare('INSERT INTO sanctions (id, user_id, kind, reason, until, by_id, created_at) VALUES (?,?,?,?,?,?,?)').bind(newId(), userId, kind, reason || '', until || 0, by, Date.now());
const auditStmt = (env, adminId, action, targetId, detail) => env.DB.prepare('INSERT INTO audit (id, admin_id, action, target_id, detail, created_at) VALUES (?,?,?,?,?,?)').bind(newId(), adminId, action, targetId || null, String(detail || '').slice(0, 300), Date.now());
const markActive = (env, id) => env.DB.prepare('INSERT OR IGNORE INTO activity (user_id, day) VALUES (?, ?)').bind(id, Math.floor(Date.now() / DAY)).run();
async function launcherConfig(env) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'launcher'").first();
  let c = {}; try { c = JSON.parse(row ? row.value : '{}'); } catch (_) {}
  return { maintenance: c.maintenance || { on: false, msg: '' }, minVersion: c.minVersion || '', blockedMods: Array.isArray(c.blockedMods) ? c.blockedMods : [] };
}


// ---------- CurseForge ----------
const CF = 'https://api.curseforge.com/v1', CF_GAME = 432;
const CF_CLASS = { mod: 6, resourcepack: 12, shader: 6552, modpack: 4471 };
const CF_KIND = { 6: 'mod', 12: 'resourcepack', 6552: 'shader' };
const CF_LOADER = { forge: 1, fabric: 4, quilt: 5, neoforge: 6 };
async function cfPost(env, path, body) {
  const r = await fetch(CF + path, { method: 'POST', body: JSON.stringify(body), headers: { 'x-api-key': env.CURSEFORGE_API_KEY, Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'VOXEL/1.0' } });
  if (!r.ok) fail(502, 'CurseForge no respondió (' + r.status + ').');
  return (await r.json()).data || [];
}
async function cfGet(env, path) {
  const r = await fetch(CF + path, { headers: { 'x-api-key': env.CURSEFORGE_API_KEY, Accept: 'application/json', 'User-Agent': 'VOXEL/1.0' }, cf: { cacheTtl: 300, cacheEverything: true } });
  if (r.status === 403) fail(502, 'CurseForge rechazó la clave de API.');
  if (r.status === 404) fail(404, 'No existe en CurseForge.');
  if (!r.ok) fail(502, 'CurseForge no respondió (' + r.status + ').');
  return (await r.json()).data;
}
const cfMod = (x) => ({
  id: 'cf:' + x.id, cfId: x.id, source: 'curseforge', slug: x.slug, title: x.name, description: x.summary || '', downloads: Math.round(x.downloadCount || 0),
  author: (x.authors && x.authors[0] && x.authors[0].name) || '', icon: (x.logo && (x.logo.thumbnailUrl || x.logo.url)) || '', url: (x.links && x.links.websiteUrl) || '',
  updated: x.dateModified || x.dateReleased || '', source_url: (x.links && x.links.sourceUrl) || '', wiki_url: (x.links && x.links.wikiUrl) || '', issues_url: (x.links && x.links.issuesUrl) || '',
  allowed: x.allowModDistribution !== false, classId: x.classId, gallery: (x.screenshots || []).slice(0, 6).map((g) => ({ url: g.url, title: g.title || '' })),
  versions: [...new Set((x.latestFilesIndexes || []).map((f) => f.gameVersion))], loaders: [...new Set((x.latestFilesIndexes || []).map((f) => Object.keys(CF_LOADER).find((k) => CF_LOADER[k] === f.modLoader)).filter(Boolean))]
});
async function cfSign(env, path, exp) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode('cfdl:' + env.CURSEFORGE_API_KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(path + ':' + exp)))).slice(0, 40);
}
async function curseforge(req, env, url, p, m) {
  if (p === '/api/cf/status') return json({ enabled: !!env.CURSEFORGE_API_KEY });
  if (!env.CURSEFORGE_API_KEY) fail(503, 'CurseForge todavía no está conectado.');
  // Descarga firmada (el launcher la pide sin sesión, pero el enlace vence en 1 hora)
  const dl = p.match(/^\/api\/cf\/dl\/(\d{1,10})\/(\d{1,12})$/);
  if (dl && m === 'GET') {
    const exp = parseInt(url.searchParams.get('exp') || '0', 10), sig = url.searchParams.get('sig') || '';
    if (!exp || exp < Date.now() || !safeEqual(sig, await cfSign(env, `${dl[1]}/${dl[2]}`, exp))) fail(403, 'Enlace de descarga vencido.');
    const f = await cfGet(env, `/mods/${dl[1]}/files/${dl[2]}`);
    if (!f.downloadUrl) fail(403, 'El autor no permite descargar este mod desde otras apps.');
    const r = await fetch(f.downloadUrl, { headers: { 'x-api-key': env.CURSEFORGE_API_KEY, 'User-Agent': 'VOXEL/1.0' } });
    if (!r.ok) fail(502, 'No se pudo descargar desde CurseForge (' + r.status + ').');
    const h = new Headers({ 'Content-Type': 'application/java-archive', 'Cache-Control': 'private, max-age=0' });
    if (r.headers.get('content-length')) h.set('Content-Length', r.headers.get('content-length'));
    return new Response(r.body, { status: 200, headers: h });
  }
  const s = await auth(req, env);
  await limit(env, 'cf:' + s.user.id, 240, 60000);
  if (p === '/api/cf/search' && m === 'GET') {
    const type = CF_CLASS[url.searchParams.get('type')] ? url.searchParams.get('type') : 'mod';
    const qs = new URLSearchParams({ gameId: CF_GAME, classId: CF_CLASS[type], pageSize: '12', index: String(Math.min(9900, Math.max(0, parseInt(url.searchParams.get('page') || '0', 10) || 0) * 12)), sortField: url.searchParams.get('q') ? '1' : '2', sortOrder: 'desc' });
    const q = str(url.searchParams.get('q') || '', 80); if (q) qs.set('searchFilter', q);
    const v = str(url.searchParams.get('version') || '', 20); if (/^\d+\.\d+(\.\d+)?$/.test(v)) qs.set('gameVersion', v);
    const ld = CF_LOADER[url.searchParams.get('loader')]; if (ld && type === 'mod') qs.set('modLoaderType', String(ld));
    const r = await fetch(`${CF}/mods/search?${qs}`, { headers: { 'x-api-key': env.CURSEFORGE_API_KEY, Accept: 'application/json' } });
    if (!r.ok) fail(502, 'CurseForge no respondió (' + r.status + ').');
    const d = await r.json();
    return json({ hits: d.data.map(cfMod), total: Math.min((d.pagination && d.pagination.totalCount) || 0, 9900) });
  }
  // Modpacks de CurseForge: versiones, el .zip firmado y los mods que trae
  const pv = p.match(/^\/api\/cf\/packfiles\/(\d{1,10})$/);
  if (pv && m === 'GET') {
    const files = await cfGet(env, `/mods/${pv[1]}/files?pageSize=40`);
    return json({ files: files.filter((f) => f.isAvailable !== false && !f.isServerPack).map((f) => ({ fileId: f.id, name: f.displayName || f.fileName, fileName: f.fileName, size: f.fileLength, date: f.fileDate, release: f.releaseType, mc: (f.gameVersions || []).filter((v) => /^\d+\.\d+(\.\d+)?$/.test(v)), loader: (f.gameVersions || []).map((v) => v.toLowerCase()).find((v) => ['forge', 'neoforge', 'fabric', 'quilt'].includes(v)) || '' })) });
  }
  const pf = p.match(/^\/api\/cf\/packfile\/(\d{1,10})\/(\d{1,12})$/);
  if (pf && m === 'GET') {
    const f = await cfGet(env, `/mods/${pf[1]}/files/${pf[2]}`);
    if (!f.downloadUrl) fail(403, 'El autor de este modpack no permite bajarlo desde otras apps.');
    const exp = Date.now() + 3600000, path = `${pf[1]}/${pf[2]}`;
    return json({ url: `${url.origin}/api/cf/dl/${path}?exp=${exp}&sig=${await cfSign(env, path, exp)}`, fileName: f.fileName, size: f.fileLength, sha1: ((f.hashes || []).find((h) => h.algo === 1) || {}).value || '' });
  }
  if (p === '/api/cf/files' && m === 'POST') {
    const b = await body(req);
    const list = (Array.isArray(b.files) ? b.files : []).slice(0, 500).map((f) => ({ projectID: parseInt(f.projectID, 10), fileID: parseInt(f.fileID, 10) })).filter((f) => f.projectID > 0 && f.fileID > 0);
    if (!list.length) return json({ files: [] });
    const files = [], mods = [];
    for (let i = 0; i < list.length; i += 100) {
      files.push(...await cfPost(env, '/mods/files', { fileIds: list.slice(i, i + 100).map((f) => f.fileID) }));
      mods.push(...await cfPost(env, '/mods', { modIds: [...new Set(list.slice(i, i + 100).map((f) => f.projectID))], filterPcOnly: true }));
    }
    const exp = Date.now() + 3 * 3600000, byMod = new Map(mods.map((x) => [x.id, x])), byFile = new Map(files.map((f) => [f.id, f]));
    const out = [];
    for (const it of list) {
      const f = byFile.get(it.fileID), mod = byMod.get(it.projectID) || {};
      if (!f) { out.push({ ...it, missing: true, name: mod.name || 'Archivo ' + it.fileID, page: (mod.links && mod.links.websiteUrl) || '' }); continue; }
      const path = `${it.projectID}/${it.fileID}`;
      out.push({ ...it, name: mod.name || f.displayName, filename: f.fileName, size: f.fileLength, sha1: ((f.hashes || []).find((h) => h.algo === 1) || {}).value || '', kind: CF_KIND[mod.classId] || 'mod',
        allowed: mod.allowModDistribution !== false && !!f.downloadUrl, page: (mod.links && mod.links.websiteUrl) || '', url: `${url.origin}/api/cf/dl/${path}?exp=${exp}&sig=${await cfSign(env, path, exp)}` });
    }
    return json({ files: out });
  }
  const mm = p.match(/^\/api\/cf\/mod\/(\d{1,10})$/);
  if (mm && m === 'GET') {
    const x = await cfGet(env, `/mods/${mm[1]}`);
    return json(cfMod(x));
  }
  const bm = p.match(/^\/api\/cf\/best\/(\d{1,10})$/);
  if (bm && m === 'GET') {
    const v = str(url.searchParams.get('version') || '', 20), ld = CF_LOADER[url.searchParams.get('loader')];
    const qs = new URLSearchParams({ pageSize: '30' }); if (/^\d+\.\d+(\.\d+)?$/.test(v)) qs.set('gameVersion', v); if (ld) qs.set('modLoaderType', String(ld));
    const mod = await cfGet(env, `/mods/${bm[1]}`);
    const files = await cfGet(env, `/mods/${bm[1]}/files?${qs}`);
    const ok = files.filter((f) => f.isAvailable !== false);
    const f = ok.find((x) => x.releaseType === 1) || ok[0];
    if (!f) return json({ found: false });
    const exp = Date.now() + 3600000, path = `${bm[1]}/${f.id}`;
    const sha1 = ((f.hashes || []).find((h) => h.algo === 1) || {}).value || '';
    return json({
      found: true, fileId: f.id, fileName: f.fileName, size: f.fileLength, sha1, version: f.displayName, allowed: mod.allowModDistribution !== false && !!f.downloadUrl,
      url: `${url.origin}/api/cf/dl/${path}?exp=${exp}&sig=${await cfSign(env, path, exp)}`, page: (mod.links && mod.links.websiteUrl) || '',
      required: (f.dependencies || []).filter((d) => d.relationType === 3).map((d) => 'cf:' + d.modId),
      incompatible: (f.dependencies || []).filter((d) => d.relationType === 5).map((d) => 'cf:' + d.modId)
    });
  }
  fail(404, 'No encontrado.');
}
