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
