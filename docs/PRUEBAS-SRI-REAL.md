# Pruebas reales con el ambiente de PRUEBAS del SRI — 11/12/2026

Servicios: `https://celcer.sri.gob.ec/comprobantes-electronicos-ws/` (RecepcionComprobantesOffline y
AutorizacionComprobantesOffline, esquema offline, ficha técnica v2.34). Desde una sesión en la nube del entorno
`kings-riders-secretaria-ia`. Datos y certificado **ficticios** (RUC 0999999999001 inexistente, certificado
autofirmado). Nada enviado tiene validez tributaria; producción sigue bloqueada en el código.

## Qué fue REAL (contra el SRI)
| # | Prueba | Resultado del SRI | Tiempo |
|---|---|---|---|
| 1 | WSDL de recepción | HTTP 200, 4 118 bytes, puerto `…/RecepcionComprobantesOffline`, operación `validarComprobante` | 0,7–1,6 s |
| 2 | WSDL de autorización | HTTP 200, 7 940 bytes, operaciones `autorizacionComprobante` y `…Lote` | 0,3–0,7 s |
| 3 | Factura ficticia **firmada** XAdES-BES → recepción | `DEVUELTA` · 35 ARCHIVO NO CUMPLE ESTRUCTURA XML · "No existe un contribuyente registrado con el RUC 0999999999001" | ≈1 s |
| 4 | La misma factura **sin firma** | Igual que 3 (el SRI valida el RUC antes que la firma) | 0,4 s |
| 5 | Factura con un campo obligatorio eliminado | Igual que 3 (el RUC se valida antes que el esquema) | 0,4 s |
| 6 | Contenido que no es XML | 35 · `ConversionArchivoXMLException` (sin `<estado>`) | 0,6 s |
| 7 | Consulta de autorización de la clave enviada | `numeroComprobantes 0` → SIN RESPUESTA (el SRI no guardó nada) | 0,5 s |
| 8 | Consulta con clave mal formada ("123") | `RECHAZADA` · 80 ERROR EN LA ESTRUCTURA DE LA CLAVE DE ACCESO | 0,5 s |
| 9 | `/diagnostico/sri` ejecutado en **workerd** (el motor de Cloudflare, en local) | WSDL OK + consulta SOAP OK (SIN RESPUESTA) | 0,3–0,6 s |

Conclusión: conectividad, TLS, disponibilidad, formato SOAP, codificación base64, recepción y consulta de
autorización funcionan contra el SRI real. El SRI **devuelve** el comprobante en el primer control (RUC), así que
con datos ficticios no es posible llegar a la validación de la firma ni del esquema XSD.

## Qué sigue SIMULADO
- Recepción `RECIBIDA` y autorización `AUTORIZADO` (solo con el simulador local, `tests/simulador-sri`).
- Validación de la firma electrónica por el SRI (la firma sí se valida con xmlsec1, herramienta independiente).
- Salida a internet desde la red real de Cloudflare (se comprobará con `/diagnostico/sri` tras el despliegue).

## Fallos encontrados gracias a las respuestas reales (corregidos)
1. El SRI anida `<mensaje>` dentro de `<mensaje>`: se perdían texto, información adicional y tipo del error
   (Xavier habría visto un error vacío). Corregido y probado con la respuesta literal (`tests/respuestas-sri.test.ts`).
2. Estado `RECHAZADA` en la consulta: se trataba como "en procesamiento". Ahora es un error visible.
3. `scripts/e2e.sh` siempre terminaba con código 1 aunque todo pasara. Corregido.

## Repetir
`SRI_REAL=1 npx vitest run tests/sri-real.test.ts --silent=false` (3 pruebas, ≈3 s).
