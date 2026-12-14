-- Respaldos incrementales (plan gratuito: cada lote pequeño cabe en 10 ms de CPU y lee pocas filas).
-- Marca de avance por tabla: hasta dónde se respaldó. Índices para leer solo lo nuevo.
CREATE TABLE respaldo_marcas (
  tabla TEXT PRIMARY KEY,
  marca TEXT NOT NULL,        -- marca de tiempo (o id) de la última fila respaldada
  marca_id TEXT NOT NULL      -- desempate por clave primaria
);
ALTER TABLE respaldos ADD COLUMN filas INTEGER NOT NULL DEFAULT 0;
CREATE INDEX clientes_actualizado ON clientes (actualizado_en, identificacion);
CREATE INDEX solicitudes_actualizado ON solicitudes (actualizado_en, id);
CREATE INDEX documentos_creado ON documentos (creado_en, clave_acceso, tipo);
CREATE INDEX respaldos_creado ON respaldos (creado_en);
