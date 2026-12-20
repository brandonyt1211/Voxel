-- Verificación premium desde el mod (sistema de sesiones de Mojang, sin Azure)
ALTER TABLE users ADD COLUMN mc_uuid TEXT;
CREATE TABLE IF NOT EXISTS mc_challenges (
  user_id TEXT PRIMARY KEY,
  server_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
