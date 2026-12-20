-- VOXEL · esquema inicial de la base de datos (Cloudflare D1)

CREATE TABLE users (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL UNIQUE COLLATE NOCASE,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  code          TEXT NOT NULL UNIQUE,              -- código de amigo, ej. VX-7K2Q
  pass_hash     TEXT NOT NULL,
  pass_salt     TEXT NOT NULL,
  pass_iter     INTEGER NOT NULL,
  premium       INTEGER NOT NULL DEFAULT 0,
  mc_name       TEXT,                              -- nombre de Minecraft para tomar la skin
  bio           TEXT NOT NULL DEFAULT '',
  custom_status TEXT NOT NULL DEFAULT '',
  banner        TEXT NOT NULL DEFAULT '',
  frame         TEXT NOT NULL DEFAULT '',
  accent        TEXT NOT NULL DEFAULT '',
  privacy       TEXT NOT NULL DEFAULT '{}',        -- JSON
  status        TEXT NOT NULL DEFAULT '',          -- «Jugando · Survival…»
  last_seen     INTEGER NOT NULL DEFAULT 0,
  avatar_ver    INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL
);

-- Fotos de perfil (separadas para que la tabla de usuarios sea liviana)
CREATE TABLE avatars (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  data    BLOB NOT NULL,
  type    TEXT NOT NULL,      -- image/webp, image/png, image/gif…
  kind    TEXT NOT NULL       -- photo | skin | gif
);

-- Sesiones: web (cookie) y launcher/mod (token). Solo se guarda el hash del token.
CREATE TABLE sessions (
  token_hash  TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL,          -- web | device
  device_name TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL,
  last_used   INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

-- Amistad: una fila por dirección. Si existen A→B y B→A, son amigos.
CREATE TABLE friends (
  a          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  b          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (a, b)
);
CREATE INDEX friends_b ON friends(b);

-- Solicitudes rechazadas (para no volver a mostrarlas)
CREATE TABLE hidden (
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  other_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, other_id)
);

-- Invitaciones a mundos
CREATE TABLE invites (
  id         TEXT PRIMARY KEY,
  from_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  address    TEXT NOT NULL DEFAULT '',
  world      TEXT NOT NULL DEFAULT '',
  status     TEXT NOT NULL DEFAULT 'pending',   -- pending | accepted | declined
  created_at INTEGER NOT NULL
);
CREATE INDEX invites_to ON invites(to_id, status);

-- Vincular launcher/mod con la web (código de 6 letras)
CREATE TABLE device_codes (
  device_hash TEXT PRIMARY KEY,
  user_code   TEXT NOT NULL UNIQUE,
  device_name TEXT NOT NULL DEFAULT '',
  user_id     TEXT,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);

-- Límite de intentos (anti fuerza bruta)
CREATE TABLE attempts (
  key TEXT NOT NULL,
  at  INTEGER NOT NULL
);
CREATE INDEX attempts_key ON attempts(key, at);
