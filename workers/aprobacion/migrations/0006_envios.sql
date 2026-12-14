-- Entrega de facturas por correo: registro de cada envío (destinatario, resultado, error, reintentos).
-- Reenviar crea un envío nuevo: nunca vuelve a facturar. Los envíos no se borran.
CREATE TABLE envios (
  id TEXT PRIMARY KEY,
  solicitud_id TEXT NOT NULL REFERENCES solicitudes(id),
  destinatario TEXT NOT NULL,
  motivo TEXT NOT NULL CHECK (motivo IN ('automatico','manual','reenvio')),
  estado TEXT NOT NULL CHECK (estado IN ('PENDIENTE','ENVIANDO','ENVIADO','ERROR')),
  intentos INTEGER NOT NULL DEFAULT 0,
  proximo_intento TEXT,
  ultimo_error TEXT,
  respuesta_servidor TEXT,
  creado_en TEXT NOT NULL,
  actualizado_en TEXT NOT NULL,
  enviado_en TEXT,
  actor TEXT NOT NULL
);
CREATE INDEX envios_solicitud ON envios (solicitud_id, creado_en);
CREATE INDEX envios_estado ON envios (estado, proximo_intento);
CREATE UNIQUE INDEX envios_automatico_unico ON envios (solicitud_id) WHERE motivo = 'automatico';
CREATE INDEX envios_actualizado ON envios (actualizado_en, id);
CREATE TRIGGER envios_sin_borrado BEFORE DELETE ON envios BEGIN SELECT RAISE(ABORT, 'Prohibido borrar envíos'); END;
CREATE TRIGGER envios_datos_fijos BEFORE UPDATE OF solicitud_id, destinatario, motivo, creado_en, actor ON envios
BEGIN SELECT RAISE(ABORT, 'Los datos de un envío no cambian'); END;
