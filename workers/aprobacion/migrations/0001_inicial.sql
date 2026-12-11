-- Kings Riders Secretaría IA — esquema inicial.
-- Principios: nada se borra; los datos aprobados son inmutables; todo queda auditado.

CREATE TABLE clientes (
  identificacion TEXT PRIMARY KEY,              -- cédula o RUC: referencia única, evita duplicados
  tipo TEXT NOT NULL CHECK (tipo IN ('05','04','06')),
  nombre TEXT NOT NULL,
  direccion TEXT NOT NULL,
  correo TEXT NOT NULL,
  telefono TEXT,
  deportista TEXT,
  notas TEXT,
  busqueda TEXT NOT NULL DEFAULT '',            -- nombre, deportista y correo sin tildes y en minúsculas
  creado_en TEXT NOT NULL,
  actualizado_en TEXT NOT NULL
);
CREATE INDEX clientes_nombre ON clientes (nombre COLLATE NOCASE);

-- Cada alta o cambio de un cliente deja una copia completa.
CREATE TABLE clientes_versiones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  identificacion TEXT NOT NULL,
  datos_json TEXT NOT NULL,
  registrado_en TEXT NOT NULL,
  origen TEXT NOT NULL
);

CREATE TABLE solicitudes (
  id TEXT PRIMARY KEY,
  corrige_a TEXT REFERENCES solicitudes(id),
  identificacion TEXT NOT NULL REFERENCES clientes(identificacion),
  datos_json TEXT NOT NULL,                     -- versión inmutable que Xavier revisa
  version_hash TEXT NOT NULL,                   -- SHA-256 de datos_json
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
  UNIQUE (serie, secuencial)
);
CREATE INDEX solicitudes_estado ON solicitudes (estado);
CREATE INDEX solicitudes_cliente ON solicitudes (identificacion);

CREATE TABLE secuenciales (
  serie TEXT PRIMARY KEY,                       -- p. ej. 001-101
  siguiente INTEGER NOT NULL CHECK (siguiente >= 1)
);

CREATE TABLE documentos (
  clave_acceso TEXT NOT NULL,
  tipo TEXT NOT NULL CHECK (tipo IN ('xml','pdf')),
  ruta TEXT NOT NULL,                           -- AAAA/MM/identificacion/numero.ext
  contenido BLOB NOT NULL,
  sha256 TEXT NOT NULL,
  creado_en TEXT NOT NULL,
  PRIMARY KEY (clave_acceso, tipo)
);

CREATE TABLE auditoria (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  en TEXT NOT NULL,
  actor TEXT NOT NULL,
  accion TEXT NOT NULL,
  solicitud_id TEXT,
  detalle TEXT
);

-- Firma electrónica: clave privada y certificado extraídos del .p12 y cifrados con AES-256-GCM
-- usando FIRMA_KEK (secreto de Cloudflare). La contraseña del .p12 se descarta y nunca se guarda.
CREATE TABLE firma (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  material_cifrado BLOB NOT NULL,
  titular TEXT NOT NULL,
  valido_hasta TEXT NOT NULL,
  cargado_en TEXT NOT NULL
);

CREATE TABLE respaldos (
  id TEXT PRIMARY KEY,
  creado_en TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  contenido BLOB NOT NULL
);

CREATE VIEW historial_facturas AS
  SELECT s.id, s.serie || '-' || printf('%09d', s.secuencial) AS numero, s.identificacion, c.nombre AS cliente,
         s.total_centavos, s.campo_valor, json_extract(s.datos_json, '$.fechaEmision') AS fecha_emision,
         json_extract(s.datos_json, '$.formaPago') AS forma_pago,
         s.clave_acceso, s.numero_autorizacion, s.fecha_autorizacion
  FROM solicitudes s JOIN clientes c USING (identificacion)
  WHERE s.estado = 'AUTORIZADA';

-- Inmutabilidad y prohibición de borrado.
CREATE TRIGGER solicitudes_inmutables BEFORE UPDATE OF datos_json, version_hash, identificacion, total_centavos, campo_valor, corrige_a ON solicitudes
BEGIN SELECT RAISE(ABORT, 'Los datos aprobables de una solicitud son inmutables'); END;
-- Cada dato de numeración se puede asignar una sola vez y luego queda fijo.
CREATE TRIGGER solicitudes_numeracion_fija BEFORE UPDATE OF serie, secuencial, clave_acceso, codigo_numerico ON solicitudes
  WHEN (OLD.serie IS NOT NULL AND NEW.serie IS NOT OLD.serie)
    OR (OLD.secuencial IS NOT NULL AND NEW.secuencial IS NOT OLD.secuencial)
    OR (OLD.clave_acceso IS NOT NULL AND NEW.clave_acceso IS NOT OLD.clave_acceso)
    OR (OLD.codigo_numerico IS NOT NULL AND NEW.codigo_numerico IS NOT OLD.codigo_numerico)
BEGIN SELECT RAISE(ABORT, 'La numeración asignada no puede cambiar'); END;
CREATE TRIGGER solicitudes_firmado_fijo BEFORE UPDATE OF xml_firmado ON solicitudes WHEN OLD.xml_firmado IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'El XML firmado no puede cambiar'); END;
CREATE TRIGGER solicitudes_sin_borrado BEFORE DELETE ON solicitudes BEGIN SELECT RAISE(ABORT, 'Prohibido borrar solicitudes'); END;
CREATE TRIGGER clientes_sin_borrado BEFORE DELETE ON clientes BEGIN SELECT RAISE(ABORT, 'Prohibido borrar clientes'); END;
CREATE TRIGGER versiones_sin_cambios BEFORE UPDATE ON clientes_versiones BEGIN SELECT RAISE(ABORT, 'Historial inmutable'); END;
CREATE TRIGGER versiones_sin_borrado BEFORE DELETE ON clientes_versiones BEGIN SELECT RAISE(ABORT, 'Historial inmutable'); END;
CREATE TRIGGER documentos_sin_cambios BEFORE UPDATE ON documentos BEGIN SELECT RAISE(ABORT, 'Documentos inmutables'); END;
CREATE TRIGGER documentos_sin_borrado BEFORE DELETE ON documentos BEGIN SELECT RAISE(ABORT, 'Documentos inmutables'); END;
CREATE TRIGGER auditoria_sin_cambios BEFORE UPDATE ON auditoria BEGIN SELECT RAISE(ABORT, 'Auditoría inmutable'); END;
CREATE TRIGGER auditoria_sin_borrado BEFORE DELETE ON auditoria BEGIN SELECT RAISE(ABORT, 'Auditoría inmutable'); END;
