// VOXEL · inicio de sesión con Microsoft, Google y Discord (OAuth 2.0)
// Las claves de cada servicio se guardan como secretos del Worker en Cloudflare:
//   MICROSOFT_CLIENT_ID / MICROSOFT_CLIENT_SECRET
//   GOOGLE_CLIENT_ID    / GOOGLE_CLIENT_SECRET
//   DISCORD_CLIENT_ID   / DISCORD_CLIENT_SECRET

export const PROVIDERS = {
  microsoft: {
    label: 'Microsoft',
    authorize: 'https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize',
    token: 'https://login.microsoftonline.com/consumers/oauth2/v2.0/token',
    // XboxLive.signin permite comprobar si la cuenta tiene Minecraft (premium)
    scope: 'openid profile email offline_access XboxLive.signin',
    pkce: true
  },
  google: {
    label: 'Google',
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scope: 'openid email profile',
    pkce: true
  },
  discord: {
    label: 'Discord',
    authorize: 'https://discord.com/oauth2/authorize',
    token: 'https://discord.com/api/oauth2/token',
    scope: 'identify email',
    pkce: false
  }
};

const envKey = (p) => p.toUpperCase();
export const isEnabled = (env, p) => !!(PROVIDERS[p] && env[envKey(p) + '_CLIENT_ID'] && env[envKey(p) + '_CLIENT_SECRET']);
export const enabledList = (env) => Object.keys(PROVIDERS).filter((p) => isEnabled(env, p));

const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randUrl = (n) => b64url(crypto.getRandomValues(new Uint8Array(n)));
const redirectUri = (origin, p) => `${origin}/api/auth/callback/${p}`;

// Paso 1: mandar a la persona a la página oficial del servicio
export async function start(env, p, origin, linkUser) {
  const cfg = PROVIDERS[p], state = randUrl(24), verifier = cfg.pkce ? randUrl(48) : '';
  await env.DB.prepare('DELETE FROM oauth_states WHERE created_at < ?').bind(Date.now() - 600000).run();
  await env.DB.prepare('INSERT INTO oauth_states (state, provider, verifier, link_user, created_at) VALUES (?,?,?,?,?)')
    .bind(state, p, verifier, linkUser || null, Date.now()).run();
  const q = new URLSearchParams({
    client_id: env[envKey(p) + '_CLIENT_ID'], redirect_uri: redirectUri(origin, p), response_type: 'code', scope: cfg.scope, state
  });
  if (cfg.pkce) {
    q.set('code_challenge', b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
    q.set('code_challenge_method', 'S256');
  }
  if (p === 'google' || p === 'microsoft') q.set('prompt', 'select_account');
  return { url: `${cfg.authorize}?${q}`, state };
}

// Paso 2: el servicio nos devuelve un código; lo cambiamos por los datos de la persona
export async function finish(env, p, origin, url, cookieState) {
  const code = url.searchParams.get('code'), state = url.searchParams.get('state');
  if (url.searchParams.get('error')) throw new OAuthError('cancelado');
  if (!code || !state || !cookieState || state !== cookieState) throw new OAuthError('estado');
  const st = await env.DB.prepare('SELECT * FROM oauth_states WHERE state = ? AND provider = ?').bind(state, p).first();
  await env.DB.prepare('DELETE FROM oauth_states WHERE state = ?').bind(state).run();
  if (!st || Date.now() - st.created_at > 600000) throw new OAuthError('estado');

  const cfg = PROVIDERS[p];
  const form = new URLSearchParams({
    client_id: env[envKey(p) + '_CLIENT_ID'], client_secret: env[envKey(p) + '_CLIENT_SECRET'],
    grant_type: 'authorization_code', code, redirect_uri: redirectUri(origin, p)
  });
  if (cfg.pkce) form.set('code_verifier', st.verifier);
  const tr = await fetch(cfg.token, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: form });
  const tok = await tr.json().catch(() => ({}));
  if (!tr.ok || !tok.access_token) { console.error('token', p, tr.status, JSON.stringify(tok).slice(0, 300)); throw new OAuthError('token'); }

  let info;
  if (p === 'google') {
    const r = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: `Bearer ${tok.access_token}` } });
    const u = await r.json();
    if (!u.sub) throw new OAuthError('perfil');
    info = { sub: u.sub, email: u.email_verified ? (u.email || '') : '', label: u.name || u.given_name || '', name: u.given_name || u.name || '' };
  } else if (p === 'discord') {
    const r = await fetch('https://discord.com/api/users/@me', { headers: { Authorization: `Bearer ${tok.access_token}` } });
    const u = await r.json();
    if (!u.id) throw new OAuthError('perfil');
    info = { sub: u.id, email: u.verified ? (u.email || '') : '', label: u.global_name || u.username || '', name: u.username || '' };
  } else {
    // Microsoft: los datos vienen en el id_token (lo entregó directamente Microsoft por HTTPS)
    const claims = tok.id_token ? JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(tok.id_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)))) : {};
    if (!claims.sub) throw new OAuthError('perfil');
    info = { sub: claims.oid || claims.sub, email: claims.email || '', label: claims.name || '', name: claims.preferred_username ? claims.preferred_username.split('@')[0] : (claims.name || '') };
    info.minecraft = await minecraftProfile(tok.access_token);   // null si no tiene Minecraft o si Mojang aún no aprueba la app
  }
  return { info, linkUser: st.link_user, refresh: tok.refresh_token || '' };
}

// Cadena oficial Microsoft → Xbox Live → Minecraft para saber si la cuenta es premium
async function minecraftProfile(msToken) {
  // Devuelve { uuid, name } si la cuenta tiene Minecraft, o { error } con el motivo
  try {
    const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) });
    const xr = await post('https://user.auth.xboxlive.com/user/authenticate', {
      Properties: { AuthMethod: 'RPS', SiteName: 'user.auth.xboxlive.com', RpsTicket: `d=${msToken}` }, RelyingParty: 'http://auth.xboxlive.com', TokenType: 'JWT'
    });
    const xbl = await xr.json().catch(() => ({}));
    const uhs = xbl.DisplayClaims?.xui?.[0]?.uhs;
    if (!xbl.Token || !uhs) { console.log('xbl', xr.status, JSON.stringify(xbl).slice(0, 200)); return { error: 'xbox' }; }
    const sr = await post('https://xsts.auth.xboxlive.com/xsts/authorize', {
      Properties: { SandboxId: 'RETAIL', UserTokens: [xbl.Token] }, RelyingParty: 'rp://api.minecraftservices.com/', TokenType: 'JWT'
    });
    const xsts = await sr.json().catch(() => ({}));
    if (!xsts.Token) {
      const x = String(xsts.XErr || '');
      console.log('xsts', sr.status, x);
      return { error: x === '2148916233' ? 'sin-xbox' : x === '2148916238' ? 'menor' : x === '2148916235' ? 'pais' : 'xbox' };
    }
    const mr = await post('https://api.minecraftservices.com/authentication/login_with_xbox', { identityToken: `XBL3.0 x=${uhs};${xsts.Token}` });
    const mc = await mr.json().catch(() => ({}));
    if (!mc.access_token) {
      console.log('minecraft login', mr.status, JSON.stringify(mc).slice(0, 200));
      return { error: mr.status === 403 || /app/i.test(JSON.stringify(mc)) ? 'app-no-aprobada' : 'minecraft', detail: `${mr.status} ${mc.errorMessage || mc.error || ''}`.trim().slice(0, 160) };
    }
    const prof = await fetch('https://api.minecraftservices.com/minecraft/profile', { headers: { Authorization: `Bearer ${mc.access_token}` } });
    if (prof.status === 404) return { error: 'sin-minecraft' };
    if (!prof.ok) return { error: 'minecraft', detail: 'profile ' + prof.status };
    const pr = await prof.json();
    return pr.id && pr.name ? { uuid: pr.id, name: pr.name, access: mc.access_token, expires: Date.now() + (Number(mc.expires_in) || 86400) * 1000 } : { error: 'sin-minecraft' };
  } catch (e) { console.log('minecraft', e && e.message); return { error: 'minecraft' }; }
}

// El launcher renueva su sesión de Minecraft con el refresh token de Microsoft (no se guarda en el servidor)
export async function refreshMinecraft(env, refresh) {
  const form = new URLSearchParams({ client_id: env.MICROSOFT_CLIENT_ID, client_secret: env.MICROSOFT_CLIENT_SECRET, grant_type: 'refresh_token', refresh_token: refresh, scope: PROVIDERS.microsoft.scope });
  const tr = await fetch(PROVIDERS.microsoft.token, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: form });
  const tok = await tr.json().catch(() => ({}));
  if (!tr.ok || !tok.access_token) return { error: 'sesion-vencida' };
  const mc = await minecraftProfile(tok.access_token);
  return mc.error ? mc : { ...mc, refresh: tok.refresh_token || refresh };
}

export class OAuthError extends Error { constructor(code) { super(code); this.code = code; } }
