-- Inicio de sesión de Minecraft para abrir el juego directo desde el launcher (vive como máximo 5 minutos)
CREATE TABLE IF NOT EXISTS mc_tickets (
  ticket TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  result TEXT,
  error TEXT
);
