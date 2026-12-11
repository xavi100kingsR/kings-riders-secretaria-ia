# Reglas del repositorio

- Proyecto de **Xavier León** (BMX KINGS RIDERS ECUADOR). Responder en español.
- Fase de PRUEBAS: no habilitar producción, no añadir la URL de producción del SRI, no cambiar `AMBIENTE` ni
  `PRODUCCION_HABILITADA` sin autorización expresa de Xavier para ese cambio.
- El conector MCP nunca debe tener herramientas, bindings ni secretos que permitan aprobar, firmar o emitir.
- Nunca usar el punto de emisión 001-100 (es del Facturador SRI).
- Nunca guardar datos tributarios reales, certificados, contraseñas ni `.dev.vars` en el repositorio.
- No modificar repositorios, bases ni despliegues de otras aplicaciones del club.
- Antes de entregar: `npm run typecheck`, `npm test` y `scripts/e2e.sh`.
- Procedimiento funcional de facturas: docs/OPERACION.md. Seguridad: docs/SEGURIDAD.md.
