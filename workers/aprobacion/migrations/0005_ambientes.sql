-- Registros de PRUEBAS y PRODUCCIÓN independientes (auditoría del 14/12/2026).
-- Cada solicitud guarda su ambiente (1 = pruebas, 2 = producción) y la numeración es única por ambiente y serie:
-- la serie 001-101 de producción empezará en 000000001 sin chocar con las facturas de prueba.
-- Además se conserva la respuesta ORIGINAL del SRI (evidencia), en una tabla de solo inserción.
PRAGMA defer_foreign_keys = true;

DROP VIEW historial_facturas;

CREATE TABLE solicitudes_nueva (
  id TEXT PRIMARY KEY,
  corrige_a TEXT REFERENCES solicitudes(id),
  identificacion TEXT NOT NULL REFERENCES clientes(identificacion),
  datos_json TEXT NOT NULL,
  version_hash TEXT NOT NULL,
  total_centavos INTEGER NOT NULL,
  campo_valor TEXT NOT NULL,
  estado TEXT NOT NULL,
  token_hash TEXT,
  token_expira TEXT,
  token_usado INTEGER NOT NULL DEFAULT 0,
  motivo TEXT,
  creado_en TEXT NOT NULL,
  actualizado_en TEXT NOT NULL,
  decidido_en TEXT,
  serie TEXT,
  secuencial INTEGER,
  codigo_numerico TEXT,
  clave_acceso TEXT UNIQUE,
  xml_firmado TEXT,
  intentos INTEGER NOT NULL DEFAULT 0,
  proximo_intento TEXT,
  ultimo_error TEXT,
  numero_autorizacion TEXT,
  fecha_autorizacion TEXT,
  lote_id TEXT,
  lote_orden INTEGER,
  ambiente TEXT NOT NULL DEFAULT '1' CHECK (ambiente IN ('1','2')),
  UNIQUE (ambiente, serie, secuencial)
);
INSERT INTO solicitudes_nueva (id, corrige_a, identificacion, datos_json, version_hash, total_centavos, campo_valor, estado,
  token_hash, token_expira, token_usado, motivo, creado_en, actualizado_en, decidido_en, serie, secuencial, codigo_numerico,
  clave_acceso, xml_firmado, intentos, proximo_intento, ultimo_error, numero_autorizacion, fecha_autorizacion, lote_id, lote_orden, ambiente)
SELECT id, NULL, identificacion, datos_json, version_hash, total_centavos, campo_valor, estado,
  token_hash, token_expira, token_usado, motivo, creado_en, actualizado_en, decidido_en, serie, secuencial, codigo_numerico,
  clave_acceso, xml_firmado, intentos, proximo_intento, ultimo_error, numero_autorizacion, fecha_autorizacion, lote_id, lote_orden, '1'
FROM solicitudes;
-- corrige_a se copia aparte y se repone después del cambio de nombre: si la tabla nueva apuntara a la antigua o la
-- antigua a sí misma, el borrado implícito de DROP TABLE dejaría una violación de clave foránea y no confirmaría.
CREATE TABLE migracion_corrige (id TEXT PRIMARY KEY, corrige_a TEXT NOT NULL);
INSERT INTO migracion_corrige SELECT id, corrige_a FROM solicitudes WHERE corrige_a IS NOT NULL;
DROP TRIGGER solicitudes_inmutables;
UPDATE solicitudes SET corrige_a = NULL WHERE corrige_a IS NOT NULL;
DROP TABLE solicitudes;
ALTER TABLE solicitudes_nueva RENAME TO solicitudes;
UPDATE solicitudes SET corrige_a = (SELECT m.corrige_a FROM migracion_corrige m WHERE m.id = solicitudes.id)
  WHERE id IN (SELECT id FROM migracion_corrige);
DROP TABLE migracion_corrige;

CREATE INDEX solicitudes_estado ON solicitudes (estado);
CREATE INDEX solicitudes_cliente ON solicitudes (identificacion);
CREATE INDEX solicitudes_actualizado ON solicitudes (actualizado_en, id);
CREATE INDEX solicitudes_lote ON solicitudes (lote_id, lote_orden);

CREATE TRIGGER solicitudes_inmutables BEFORE UPDATE OF datos_json, version_hash, identificacion, total_centavos, campo_valor, corrige_a, ambiente ON solicitudes
BEGIN SELECT RAISE(ABORT, 'Los datos aprobables de una solicitud son inmutables'); END;
CREATE TRIGGER solicitudes_numeracion_fija BEFORE UPDATE OF serie, secuencial, clave_acceso, codigo_numerico ON solicitudes
  WHEN (OLD.serie IS NOT NULL AND NEW.serie IS NOT OLD.serie)
    OR (OLD.secuencial IS NOT NULL AND NEW.secuencial IS NOT OLD.secuencial)
    OR (OLD.clave_acceso IS NOT NULL AND NEW.clave_acceso IS NOT OLD.clave_acceso)
    OR (OLD.codigo_numerico IS NOT NULL AND NEW.codigo_numerico IS NOT OLD.codigo_numerico)
BEGIN SELECT RAISE(ABORT, 'La numeración asignada no puede cambiar'); END;
CREATE TRIGGER solicitudes_firmado_fijo BEFORE UPDATE OF xml_firmado ON solicitudes WHEN OLD.xml_firmado IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'El XML firmado no puede cambiar'); END;
CREATE TRIGGER solicitudes_sin_borrado BEFORE DELETE ON solicitudes BEGIN SELECT RAISE(ABORT, 'Prohibido borrar solicitudes'); END;
CREATE TRIGGER solicitudes_lote_fijo BEFORE UPDATE OF lote_id, lote_orden ON solicitudes
  WHEN NEW.lote_id IS NOT OLD.lote_id OR NEW.lote_orden IS NOT OLD.lote_orden
BEGIN SELECT RAISE(ABORT, 'El lote de una solicitud no puede cambiar'); END;

CREATE VIEW historial_facturas AS
  SELECT s.id, s.serie || '-' || printf('%09d', s.secuencial) AS numero, s.identificacion, c.nombre AS cliente,
         s.total_centavos, s.campo_valor, json_extract(s.datos_json, '$.fechaEmision') AS fecha_emision,
         json_extract(s.datos_json, '$.formaPago') AS forma_pago,
         s.clave_acceso, s.numero_autorizacion, s.fecha_autorizacion, s.ambiente
  FROM solicitudes s JOIN clientes c USING (identificacion)
  WHERE s.estado = 'AUTORIZADA';

-- Contadores por ambiente y serie.
CREATE TABLE secuenciales_nueva (
  ambiente TEXT NOT NULL CHECK (ambiente IN ('1','2')),
  serie TEXT NOT NULL,
  siguiente INTEGER NOT NULL CHECK (siguiente >= 1),
  PRIMARY KEY (ambiente, serie)
);
INSERT INTO secuenciales_nueva (ambiente, serie, siguiente) SELECT '1', serie, siguiente FROM secuenciales;
DROP TABLE secuenciales;
ALTER TABLE secuenciales_nueva RENAME TO secuenciales;
CREATE TRIGGER secuenciales_no_retroceden BEFORE UPDATE OF siguiente ON secuenciales WHEN NEW.siguiente < OLD.siguiente
BEGIN SELECT RAISE(ABORT, 'Un contador de numeración nunca retrocede'); END;
CREATE TRIGGER secuenciales_sin_borrado BEFORE DELETE ON secuenciales BEGIN SELECT RAISE(ABORT, 'Prohibido borrar contadores'); END;

-- Respuestas originales del SRI (SOAP completo), como evidencia. Solo inserción.
CREATE TABLE respuestas_sri (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  clave_acceso TEXT NOT NULL,
  ambiente TEXT NOT NULL,
  operacion TEXT NOT NULL CHECK (operacion IN ('recepcion','autorizacion')),
  estado TEXT,
  respuesta TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  en TEXT NOT NULL
);
CREATE INDEX respuestas_sri_clave ON respuestas_sri (clave_acceso, id);
CREATE TRIGGER respuestas_sri_sin_cambios BEFORE UPDATE ON respuestas_sri BEGIN SELECT RAISE(ABORT, 'Evidencia inmutable'); END;
CREATE TRIGGER respuestas_sri_sin_borrado BEFORE DELETE ON respuestas_sri BEGIN SELECT RAISE(ABORT, 'Evidencia inmutable'); END;
