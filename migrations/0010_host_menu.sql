-- Menú de VOXEL dentro de Minecraft: quién puede entrar a tu mundo y «unirme» desde el juego
ALTER TABLE rooms ADD COLUMN access TEXT NOT NULL DEFAULT 'friends';
CREATE TABLE IF NOT EXISTS host_prefs (
  user_id TEXT PRIMARY KEY,
  access TEXT NOT NULL DEFAULT 'friends',
  name TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS room_joins (
  user_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, room_id)
);
