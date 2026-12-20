# VOXEL · Web, cuentas y amigos

Este repositorio publica en **Cloudflare**, con un solo despliegue:

- **La web** (`public/index.html`): portada, registro, inicio de sesión y panel de cuenta.
- **La API** (`src/index.js`), en `/api/...`: cuentas, amigos, fotos de perfil, privacidad, presencia, invitaciones y vinculación del launcher y del mod.
- **La base de datos D1** (`migrations/`), donde se guarda todo.

Cada vez que subes cambios a la rama `main`, GitHub lo publica solo.

## Puesta en marcha (una sola vez)

1. **Cuenta de Cloudflare** (gratis): crea una en dash.cloudflare.com. Entra en **Workers y Pages** una vez para elegir tu subdominio (por ejemplo `kenji.workers.dev`).
2. **Token de Cloudflare**: ve a **Mi perfil → API Tokens → Create Token**, usa la plantilla **«Edit Cloudflare Workers»** y añade el permiso **Account → D1 → Edit**. Copia el token (se muestra una sola vez).
3. **ID de cuenta**: está en el panel de Cloudflare, en **Workers y Pages**, a la derecha (*Account ID*).
4. **Secretos en GitHub**: en este repositorio, abre **Settings → Secrets and variables → Actions → New repository secret** y crea:
   - `CLOUDFLARE_API_TOKEN`: el token del paso 2.
   - `CLOUDFLARE_ACCOUNT_ID`: el ID del paso 3.
5. **Publicar**: abre la pestaña **Actions**, entra en «Publicar VOXEL en Cloudflare» y pulsa **Run workflow**. La primera vez también crea la base de datos.

Al terminar, la web queda en `https://voxel.TU-SUBDOMINIO.workers.dev`.

> No pegues el token en ningún otro lugar: solo va en los secretos de GitHub.

## Qué se guarda

| Tabla | Contenido |
|---|---|
| `users` | nombre, correo, contraseña cifrada (PBKDF2), código de amigo, perfil, privacidad, estado |
| `avatars` | foto de perfil (hasta 1,5 MB, GIF incluidos) |
| `sessions` | sesiones de la web, el launcher y el mod (solo el hash del token) |
| `friends` / `hidden` | amistades, solicitudes y solicitudes rechazadas |
| `invites` | invitaciones a mundos (se borran a los 7 días) |
| `device_codes` | códigos de 6 letras para vincular el launcher (duran 10 min) |
| `attempts` | límite de intentos contra ataques de fuerza bruta |

## API (para el launcher y el mod)

El launcher y el mod se autentican con `Authorization: Bearer <token>`.

- **Vincular**: `POST /api/devices/start` devuelve `deviceCode` y `userCode`. El launcher muestra `userCode`, la persona lo escribe en la web, y el launcher consulta `POST /api/devices/poll` cada 3 s hasta recibir `token`.
- **Iniciar sesión directo**: `POST /api/auth/login` con `{"email","password","device":"Launcher VOXEL"}` devuelve `token`.
- `GET /api/me`, `GET /api/friends`, `POST /api/friends/add|accept|remove`
- `POST /api/presence` con `{"status":"Jugando · Survival"}` cada minuto; devuelve las invitaciones pendientes.
- `POST /api/invites` con `{"to","address","world"}`, y `POST /api/invites/:id/accept|decline`.
- `GET /api/avatar/:id` (foto) y `GET /api/skin/:nombre` (skin premium desde Mojang).

## Probar en tu PC

```bash
npm install
npm run dev      # crea la base local y abre http://localhost:8787
```

## Entrar con Microsoft, Google y Discord

Crea una app en cada servicio con esta dirección de regreso (cambia el final según el servicio):

`https://voxel.TU-SUBDOMINIO.workers.dev/api/auth/callback/discord` (o `/google`, o `/microsoft`)

Después guarda sus claves como **secretos de este repositorio en GitHub** (igual que el token de Cloudflare). La publicación automática se las pasa a Cloudflare:

- `DISCORD_CLIENT_ID` y `DISCORD_CLIENT_SECRET`
- `GOOGLE_CLIENT_ID` y `GOOGLE_CLIENT_SECRET`
- `MICROSOFT_CLIENT_ID` y `MICROSOFT_CLIENT_SECRET`

Luego, en **Actions**, pulsa **Run workflow**. El registro del paso «Pasar las claves…» muestra cuáles quedaron listas.

## Pendiente

- Recuperar contraseña por correo (requiere un servicio de envío de correos).
