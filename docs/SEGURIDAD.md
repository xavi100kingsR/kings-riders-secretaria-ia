# Seguridad

## Claude no puede emitir
- El conector MCP solo tiene una *Service Binding* a la clase `SecretariaAPI`, que **no** expone aprobar, firmar,
  emitir, enviar al SRI, cargar la firma ni leer secretos. No tiene base de datos, firma ni secretos propios.
- La emisión solo ocurre en `POST /aprobar/:id` del servicio de aprobación, detrás de **Cloudflare Access**; además
  el Worker verifica la firma RS256 del JWT de Access, la audiencia, la caducidad y que el correo sea `ADMIN_EMAIL`.

## Aprobación
- Cada previsualización es una **versión inmutable** (`datos_json` + hash SHA-256; un *trigger* impide modificarla).
- Enlace con token aleatorio de 256 bits, guardado solo como hash; va en el fragmento `#t=` (no llega a registros).
- **Un solo uso**, caduca a las 12 h o al final del día de emisión (hora de Ecuador), lo que ocurra primero.
- Abrir el enlace (GET) **nunca** emite. Aprobar requiere dos toques ("APROBAR" y "SÍ, EMITIR AHORA").
- `POST` exige el mismo origen (anti-CSRF), el token y el hash de la versión vista.
- Una corrección crea otra versión y marca la anterior como `REEMPLAZADA`: la aprobación anterior queda inválida.
- **Lotes**: un único enlace por lote (mismas reglas: token de un solo uso guardado como hash, caducidad, mismo origen,
  dos toques). El hash de versión del lote cubre la lista exacta de facturas y la versión de cada una. La decisión
  (aprobar, corregir o excluir cada factura, o cancelar todo) se guarda en **una transacción**: si el enlace ya se usó,
  no cambia nada. Las facturas de un lote no tienen enlace propio y la secretaría no puede reemplazarlas antes de que
  Xavier revise el lote. El conector MCP solo puede analizar, preparar y consultar lotes.
- Reintentar fallidas y reanudar un lote detenido solo es posible desde la página privada (Access + mismo origen).

## Firma electrónica
- Se carga una sola vez desde `/firma` (`PERMITIR_CARGA_FIRMA`: habilitado el 14/12/2026 a pedido de Xavier para la carga única; se vuelve a `"no"` tras cargarla).
- Se extraen la clave privada y el certificado, se cifran con AES-256-GCM (clave derivada por HKDF de `FIRMA_KEK`)
  y **la contraseña del .p12 se descarta**. No hay ninguna ruta para leer o descargar la firma.
- Desde 12/12/2026 el .p12 se abre **en el navegador de Xavier** (iPad/iPhone): el archivo y la contraseña nunca llegan
  a Cloudflare. El servicio recibe solo la clave y el certificado, comprueba que la clave firme y corresponda al
  certificado (huella SHA-1, módulo, firma de prueba) y los cifra.
- `FIRMA_KEK` y `RESPALDO_CLAVE` son secretos de Cloudflare: nunca en GitHub, en el chat ni en registros.

## Numeración y duplicados
- Serie propia propuesta **001-101** (el 001-100 sigue siendo del Facturador SRI; el código rechaza el 100).
- Secuencial asignado en una transacción D1 (contador + solicitud a la vez); una vez asignados, serie, secuencial y
  clave de acceso no pueden cambiar (*trigger*).
- Antes de reenviar tras un error de red, se consulta la autorización por clave de acceso; se reenvía siempre el
  **mismo** XML firmado (código 43 "clave registrada" se trata como recibido). Nunca se genera otro número.
- Aviso de posible duplicado (mismo cliente, valor y descripción) en la previsualización y en la interfaz.
- En lotes: los duplicados (con facturas existentes o dentro del lote) vienen marcados como «Excluir»; los números se
  asignan en el orden del lote, uno por uno, con la misma transacción. Un lote no puede cambiar de facturas ni una
  factura de lote (*triggers*); los lotes no se pueden borrar.

## Datos
- Prohibido borrar clientes, solicitudes, versiones, documentos y auditoría (*triggers*).
- Auditoría de cada acción (quién, qué, cuándo). Respaldos cifrados incrementales cada 2 minutos, verificados (descifrado de prueba), y
  exportación completa en JSON. `scripts/restaurar.mjs` reconstruye todo sin Cloudflare ni Claude.
- No se guardan datos tributarios reales en GitHub: los datos del emisor van como variables del panel.

## Despliegue
- Dos Workers separados. Recomendado: cuenta de Cloudflare **exclusiva** para la secretaría, porque en una cuenta
  compartida cualquier persona con permiso de editar Workers podría desplegar código que use los secretos.
- Rama `main` protegida y despliegue solo desde `main` (Workers Builds).
