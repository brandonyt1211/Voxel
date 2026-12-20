-- Moderación, control del launcher, actividad y registro de acciones de admin
ALTER TABLE users ADD COLUMN banned_until INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS reports (
  id          TEXT PRIMARY KEY,
  reporter_id TEXT NOT NULL,
  target_id   TEXT NOT NULL,
  reason      TEXT NOT NULL,
  details     TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'abierto',
  note        TEXT NOT NULL DEFAULT '',
  handled_by  TEXT,
  handled_at  INTEGER,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS reports_status ON reports(status, created_at DESC);
CREATE INDEX IF NOT EXISTS reports_target ON reports(target_id);

CREATE TABLE IF NOT EXISTS sanctions (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  kind       TEXT NOT NULL,
  reason     TEXT NOT NULL DEFAULT '',
  until      INTEGER NOT NULL DEFAULT 0,
  by_id      TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sanctions_user ON sanctions(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS audit (
  id         TEXT PRIMARY KEY,
  admin_id   TEXT NOT NULL,
  action     TEXT NOT NULL,
  target_id  TEXT,
  detail     TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_time ON audit(created_at DESC);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS activity (
  user_id TEXT NOT NULL,
  day     INTEGER NOT NULL,
  PRIMARY KEY (user_id, day)
);
