-- Perfiles compartidos con un código: guardan una copia del perfil al momento de compartir
CREATE TABLE IF NOT EXISTS profile_shares (
  code TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  data TEXT NOT NULL,
  uses INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_shares_profile ON profile_shares(profile_id);
CREATE INDEX IF NOT EXISTS idx_shares_owner ON profile_shares(owner_id);
