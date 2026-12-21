-- Jugar con amigos: salas abiertas (mundo LAN o servidor del launcher) y señalización P2P
CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  host_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'lan',
  version TEXT NOT NULL DEFAULT '',
  loader TEXT NOT NULL DEFAULT '',
  share_code TEXT NOT NULL DEFAULT '',
  players INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_rooms_host ON rooms(host_id);
CREATE TABLE IF NOT EXISTS room_signals (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  sid TEXT NOT NULL,
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_signals_to ON room_signals(to_id, kind);
