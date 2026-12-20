-- VOXEL · iniciar sesión con Microsoft, Google y Discord

-- Cuentas externas conectadas a una cuenta VOXEL
CREATE TABLE oauth_accounts (
  provider   TEXT NOT NULL,          -- microsoft | google | discord
  sub        TEXT NOT NULL,          -- id de la persona en ese servicio
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email      TEXT NOT NULL DEFAULT '',
  label      TEXT NOT NULL DEFAULT '',   -- nombre visible en ese servicio
  created_at INTEGER NOT NULL,
  PRIMARY KEY (provider, sub)
);
CREATE INDEX oauth_user ON oauth_accounts(user_id);

-- Estados temporales del inicio de sesión (duran 10 minutos)
CREATE TABLE oauth_states (
  state      TEXT PRIMARY KEY,
  provider   TEXT NOT NULL,
  verifier   TEXT NOT NULL DEFAULT '',
  link_user  TEXT,                   -- si se está conectando a una cuenta ya abierta
  created_at INTEGER NOT NULL
);
