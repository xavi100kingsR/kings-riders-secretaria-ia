-- Configuración tributaria cargada por Xavier desde el panel protegido (/configuracion/emisor).
-- Nunca pasa por GitHub ni por el chat. Cada cambio queda en la auditoría.
CREATE TABLE configuracion (
  clave TEXT PRIMARY KEY,
  valor TEXT NOT NULL,
  actualizado_en TEXT NOT NULL,
  actualizado_por TEXT NOT NULL
);
