-- Motivo cuando no se pudo verificar Minecraft premium (para mostrarlo en la web)
ALTER TABLE users ADD COLUMN premium_note TEXT NOT NULL DEFAULT '';
