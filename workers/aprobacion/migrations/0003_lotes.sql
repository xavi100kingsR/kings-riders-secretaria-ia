-- Facturación por lotes. Cada factura del lote sigue siendo una solicitud independiente (su propia versión inmutable,
-- su propio número y su propio estado ante el SRI); el lote solo agrupa la revisión, la aprobación y el seguimiento.
CREATE TABLE lotes (
  id TEXT PRIMARY KEY,
  origen TEXT NOT NULL,                         -- texto, voz o excel
  nota TEXT,
  estado TEXT NOT NULL,                         -- PENDIENTE, EN_PROCESO, TERMINADO, CANCELADO, CADUCADO
  cantidad INTEGER NOT NULL,
  total_centavos INTEGER NOT NULL,
  version_hash TEXT NOT NULL,                   -- SHA-256 de la lista (id, versión) de todas sus facturas
  token_hash TEXT,
  token_expira TEXT,
  token_usado INTEGER NOT NULL DEFAULT 0,
  decision_id TEXT,
  decidido_en TEXT,
  proceso_hasta TEXT,                           -- reserva: un solo proceso trabaja el lote a la vez
  pausa_hasta TEXT,                             -- pausa automática (p. ej. sin conexión con el SRI)
  pausa_motivo TEXT,                            -- pausa que solo Xavier levanta (rechazos repetidos del SRI)
  creado_en TEXT NOT NULL,
  actualizado_en TEXT NOT NULL
);
CREATE INDEX lotes_estado ON lotes (estado);
CREATE INDEX lotes_actualizado ON lotes (actualizado_en, id);

ALTER TABLE solicitudes ADD COLUMN lote_id TEXT;
ALTER TABLE solicitudes ADD COLUMN lote_orden INTEGER;
CREATE INDEX solicitudes_lote ON solicitudes (lote_id, lote_orden);

CREATE TRIGGER solicitudes_lote_fijo BEFORE UPDATE OF lote_id, lote_orden ON solicitudes
  WHEN NEW.lote_id IS NOT OLD.lote_id OR NEW.lote_orden IS NOT OLD.lote_orden
BEGIN SELECT RAISE(ABORT, 'El lote de una solicitud no puede cambiar'); END;
CREATE TRIGGER lotes_inmutables BEFORE UPDATE OF version_hash, cantidad, total_centavos, origen, creado_en ON lotes
BEGIN SELECT RAISE(ABORT, 'Los datos aprobables de un lote son inmutables'); END;
CREATE TRIGGER lotes_sin_borrado BEFORE DELETE ON lotes BEGIN SELECT RAISE(ABORT, 'Prohibido borrar lotes'); END;
