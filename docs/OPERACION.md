# Procedimiento de cada factura

1. Xavier pide la factura (voz o texto) en Claude.
2. La secretaría busca al cliente por cédula/RUC, nombre o deportista (`buscar_cliente`).
3. Si no existe: extrae los datos (texto, foto o documento), se los muestra a Xavier y solo con su confirmación
   llama a `registrar_cliente` (`confirmado_por_xavier: true`).
4. Verifica valor, descripción adicional exacta y forma de pago real. Nunca los inventa.
5. `preparar_factura` → previsualización completa con **PENDIENTE DE APROBACIÓN — FACTURA NO EMITIDA**, aviso
   de duplicados y enlace privado de un solo uso.
6. Xavier abre el enlace y elige **APROBAR Y EMITIR**, **SOLICITAR CORRECCIÓN** o **CANCELAR**.
7. Si hay corrección: nueva previsualización con `corrige_a` (la anterior queda invalidada).
8. Tras aprobar: numeración, firma, envío, autorización; estado visible en `/solicitud/:id`.
9. `consultar_factura` informa el estado real; solo si es `AUTORIZADA` se entregan número, clave de acceso,
   autorización, RIDE (PDF) y XML. Documentos organizados como `AAAA/MM/cédula-o-RUC/número`.
10. Si hubo corte de red (`INCIERTO`), el sistema consulta al SRI antes de cualquier reenvío y nunca usa otro número.

Parámetros fijos: establecimiento 001 · punto de emisión propio (propuesto 101) · 0001 ENSEÑANZA · cantidad 1 ·
IVA 0% · descuento 0 salvo instrucción · ICE 0 · sin propina · sin guía de remisión · campo adicional
"Enseñanza y clases de ciclismo" con el texto que indique Xavier.

Prohibido: emitir sin aprobación, anular, notas de crédito, cambiar configuración tributaria, borrar historial,
inventar datos, emitir facturas reales de prueba, pedir contraseñas por chat.

# Facturación por lotes (texto, voz o Excel)

Ejemplo: «Factura enero 2027 a los padres del grupo de los sábados: María Pérez $45, Juan Andrade $45, … todos por
transferencia» o «Factura lo de este Excel» (el archivo se adjunta en la app de Claude del iPhone o iPad).

1. La secretaría convierte la instrucción o el Excel en **una fila por factura** y llama a `analizar_lote`
   (no crea nada). El análisis indica, fila por fila:
   - `listo`: cliente registrado y datos completos.
   - `cliente_nuevo` / `no_encontrado`: hay que registrarlo (datos confirmados por Xavier, `registrar_cliente`).
   - `ambiguo`: el nombre coincide con varios clientes; Xavier indica cuál (por cédula o RUC).
   - `datos_incompletos` / `identificacion_invalida`: falta el valor, la forma de pago real o la descripción, o la
     cédula no pasa la verificación oficial. Nunca se inventan.
   - Posibles duplicados: con facturas existentes (mismo cliente, valor y descripción) o repetidos dentro del lote.
2. Resueltas las dudas, `preparar_lote` crea la **previsualización consolidada**: cantidad de facturas, total, datos
   comunes y el detalle individual de cada una, con **PENDIENTE DE APROBACIÓN — FACTURAS NO EMITIDAS** y **un solo
   enlace** privado. Si alguna factura tiene un error, no se crea nada (todo o nada). Máximo 100 facturas por lote.
3. Xavier abre el enlace (inicio de sesión con Cloudflare Access). Cada factura trae tres opciones: **Aprobar**,
   **Corregir** (con el motivo) o **Excluir**. Los posibles duplicados vienen marcados como «Excluir». Cada una tiene
   un enlace a su previsualización completa de 16 campos.
4. **APROBAR Y EMITIR LAS FACTURAS MARCADAS** → confirmación con la cantidad y el total → **SÍ, EMITIR AHORA**: una
   única autorización personal, de un solo uso y ligada a la versión exacta del lote. También existe **CANCELAR LOTE
   COMPLETO**.
5. Proceso: una factura a la vez, en el orden del lote; cada una recibe su propio número secuencial y su propio
   RIDE y XML. Si una factura es rechazada por el SRI, se continúa con las demás. Se detiene solo si **dos facturas
   seguidas** se rechazan con el **mismo motivo** (problema general: RUC, firma, establecimiento) y espera a que Xavier
   pulse **Reanudar**. Sin conexión con el SRI: pausa automática de 2 minutos y se sigue consultando primero al SRI.
6. Las facturas marcadas para corregir: la secretaría prepara cada corrección con `preparar_factura` y `corrige_a`;
   Xavier la aprueba con su enlace individual y queda dentro del mismo lote.
7. **Reintentar solo las fallidas** (botón en el resumen del lote o en cada factura): cada factura devuelta, no
   autorizada o incierta se consulta primero en el SRI; solo si el SRI no la tiene se reenvía el **mismo**
   comprobante con el **mismo** número.
8. Resumen final (`consultar_lote` o `/lotes/:id`): autorizadas, rechazadas, pendientes y no emitidas, total
   autorizado, número de cada factura y **ZIP** con todos los RIDE (PDF), los XML autorizados y un `resumen.csv`.

Plantilla de Excel sugerida (columnas): `cedula_ruc` (o `cliente`), `valor`, `forma_pago`, `descripcion`,
`descuento` (opcional). Formas de pago: 01 efectivo, 16 débito, 19 crédito, 20 transferencia / otros del sistema
financiero.

Ritmo (plan gratuito): con el resumen del lote abierto, ≈3 s por factura (50 facturas ≈ 2,5 min en las pruebas).
Con la página cerrada, el cron continúa cada 2 minutos (hasta 15 facturas por ronda).
