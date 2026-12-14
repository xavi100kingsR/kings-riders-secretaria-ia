# Auditoría de seguridad — 11/12/2026 (fase de pruebas)

Alcance: código de `packages/core`, `workers/aprobacion`, `workers/mcp`, migraciones D1 y configuración de despliegue.
Método: revisión manual + pruebas automáticas (33 unitarias, 47 verificaciones de extremo a extremo en workerd) +
`npm audit` (0 vulnerabilidades en dependencias de producción).

## Pruebas: simuladas vs. reales
| Tipo | Estado |
|---|---|
| Firma XAdES-BES validada por xmlsec1 (herramienta independiente), incluso la producida dentro de workerd | ✅ real (criptografía) |
| Recepción/autorización con el **simulador** del SRI | ✅ simulado |
| Recepción/autorización con **celcer.sri.gob.ec** (pruebas del SRI) | ✅ real (11/12/2026): conectividad, WSDL, recepción SOAP (DEVUELTA por RUC ficticio) y consulta de autorización. Ver [PRUEBAS-SRI-REAL.md](PRUEBAS-SRI-REAL.md) |
| Validación de la firma y del esquema por el SRI | ⏳ no alcanzable con datos ficticios: el SRI rechaza antes por RUC |
| `/diagnostico/sri` desde la red real de Cloudflare | ⏳ tras el despliegue (probado en workerd local: OK) |

## Claude no puede aprobar, firmar ni emitir
| Control | Verificación |
|---|---|
| El conector MCP no tiene herramientas de aprobar/firmar/emitir | e2e: lista de herramientas |
| El MCP no tiene base de datos, secretos ni firma; solo RPC a `SecretariaAPI`, que no expone esas funciones | revisión de código |
| La emisión solo existe en `POST /aprobar/:id` tras Cloudflare Access + JWT RS256 + correo de Xavier | unitarias `acceso.test.ts` (9 casos: sin JWT, otro correo, otra audiencia, caducado, firma falsa, alg=none, modo local fuera de localhost, configuración incompleta) |
| Claude conoce el enlace, pero el token solo no basta: sin la sesión de Xavier en Access, la respuesta es 403 | idem |
| Token de un solo uso, ligado al hash de la versión, con caducidad; abrir el enlace no emite; doble confirmación | e2e |
| Anti-CSRF (Origin), CSP con nonce, `X-Frame-Options: DENY`, `no-store` | e2e + revisión |
| Registrar clientes exige `confirmado_por_xavier`; es una regla de procedimiento para Claude, **no** un control criptográfico (un cliente mal registrado no puede emitirse sin la aprobación de Xavier, que muestra todos los datos) | e2e |

## Firma y secretos
- El .p12 y su contraseña se abren en el navegador de Xavier y **no llegan a Cloudflare**; se guarda la clave privada cifrada (AES-256-GCM, HKDF desde `FIRMA_KEK`). Ninguna ruta la devuelve. Carga deshabilitada (`PERMITIR_CARGA_FIRMA=no`). Prueba unitaria: el material guardado no contiene la contraseña ni texto legible.
- Ningún secreto en el repositorio (`.gitignore` cubre `.dev.vars`, `.p12`, `.pem`). Revisado el historial de git.

## Numeración y duplicados
- Secuencial transaccional; serie/secuencial/clave inmutables (trigger); 001-100 rechazado en código.
- Corte de red tras el envío: estado `INCIERTO` → consulta de autorización → mismo XML y misma clave. e2e: el SRI recibió exactamente un comprobante por factura.

## Datos
- Prohibido borrar (triggers). Auditoría inmutable. Respaldos cifrados incrementales (cada 2 min) con verificación; restauración probada en SQLite (fuera de Cloudflare y de Claude). D1 Time Travel adicional (7 días en plan gratuito).

## Hallazgos y mejoras aplicadas en esta revisión
1. **Corregido**: `offline_access` añadido al OAuth para que Claude (iPhone/iPad) no pierda la sesión del conector.
2. **Corregido**: búsqueda de clientes sin tildes ni mayúsculas ("Maria Perez" → "MARÍA FERNANDA PÉREZ LÓPEZ").
3. **Corregido**: el PDF se genera con un motor propio en 2–3,5 ms (antes 13–55 ms), dentro del límite de 10 ms del plan gratuito. Ver [PLAN-GRATUITO.md](PLAN-GRATUITO.md).
4. **Riesgo residual**: quien tenga permiso de desplegar Workers en la cuenta de Cloudflare podría publicar código que use la firma. Mitigación: cuenta exclusiva o roles por Worker (ver PUESTA-EN-MARCHA) y rama `main` protegida.
5. **Riesgo residual**: el correo de Xavier en Access es la llave maestra. Activar 2FA/passkey en ese correo y en Cloudflare.
6. **Corregido (11/12/2026, con respuestas reales del SRI)**: el SRI anida `<mensaje>` dentro de `<mensaje>`; se perdían el texto, la información adicional y el tipo del error. Ahora se leen completos.
7. **Corregido**: la consulta de autorización puede venir `RECHAZADA` (código 80); antes se trataba como "en procesamiento" y quedaba esperando sin aviso. Ahora se registra como error visible.
8. **Pendiente** (antes de producción): validación tributaria del punto 001-101 y del Anexo 26; prueba de firma y esquema con el RUC real en el ambiente de pruebas.
