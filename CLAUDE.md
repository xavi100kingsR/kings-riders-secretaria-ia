# Reglas del repositorio

- Proyecto de **Xavier León** (BMX KINGS RIDERS ECUADOR). Responder en español.
- PRODUCCIÓN habilitada el 14/12/2026 por autorización expresa de Xavier, EXCLUSIVAMENTE en la serie 001-101.
  No volver a pruebas, no cambiar `AMBIENTE`/`PRODUCCION_HABILITADA` ni abrir otra serie sin su autorización expresa.
  Cada factura real (individual o por lotes) exige su aprobación expresa de esa versión.
- El conector MCP nunca debe tener herramientas, bindings ni secretos que permitan aprobar, firmar o emitir.
- Nunca usar el punto de emisión 001-100 (es del Facturador SRI).
- Nunca guardar datos tributarios reales, certificados, contraseñas ni `.dev.vars` en el repositorio.
- No modificar repositorios, bases ni despliegues de otras aplicaciones del club.
- Antes de entregar: `npm run typecheck`, `npm test` y `scripts/e2e.sh`.
- Procedimiento funcional de facturas: docs/OPERACION.md. Seguridad: docs/SEGURIDAD.md.
