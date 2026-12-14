# Compatibilidad con el plan gratuito de Cloudflare — 12/12/2026

Objetivo: operar 24 h sin costo mensual. Ningún servicio de pago es necesario (sin R2, sin Queues, sin plan de USD 5).

## Límite crítico: 10 ms de CPU por invocación
Esperar al SRI o a la base de datos **no** cuenta; solo el cálculo. Mediciones en frío (proceso nuevo, V8, como un
Worker recién arrancado), antes y después de los cambios de esta fase:

| Operación | Antes | Ahora | Cómo |
|---|---|---|---|
| Cargar la firma (.p12) | 30–77 ms ❌ | 5,4 ms ✅ | El .p12 se abre **en Safari del iPad**; el servidor solo verifica y cifra |
| Aprobar y emitir (todo junto) | ≈15–30 ms ❌ | — | Separado en pasos, cada uno en su propia invocación (enlace `MOTOR`) |
| · Numeración | — | <1 ms ✅ | |
| · Firma XAdES-BES | — | 4,7–5,6 ms ✅ | |
| · Envío y autorización SRI | — | 1,7 ms ✅ | |
| · RIDE (PDF) | — | 3,6–5,7 ms ✅ | |
| Respaldo completo diario | 66–219 ms ❌ (y >2 MB con el tiempo) | — | Reemplazado por lotes incrementales |
| · Lote incremental (máx. 50 KB) | — | ≈5–6 ms ✅ | Cada 2 min si hubo cambios; PDF fuera (se regeneran) |
| **Facturación por lotes** (14/12/2026) | | | |
| · Preparar 100 facturas | ≈14–15 ms ❌ (todo junto) | ≈3 ms por parte ✅ | Partes de 20 facturas, cada una en su propia invocación (`MOTOR.versiones`) |
| · Página de aprobación de 100 facturas | — | 2–4 ms ✅ | Duplicados en una sola consulta |
| · Emitir el lote | — | igual que una factura ✅ | Cada factura en su propia invocación (`MOTOR.procesar`), ≤5 por ronda en la página y ≤15 por ronda del cron |
| · ZIP de 100 facturas (≈2 MB) | — | 2–4 ms ✅ + ≈1 ms por archivo aparte | Sin compresión; cada archivo se lee y su CRC se calcula en su propia invocación (`MOTOR.archivo`) |

El margen restante es de ≈40 %. Al desplegar, el panel de Cloudflare muestra el *CPU time* real de cada invocación
(Workers → kr-aprobacion → Métricas); lo revisaremos con las primeras facturas de prueba.

Pendiente: `/exportar` (exportación completa en un solo JSON) crece con los datos y superará los 10 ms con unos cientos
de facturas. La exportación completa equivale a descargar todos los lotes de `/respaldos` y procesarlos con `restaurar.mjs`.

## Cuotas diarias y de cuenta (plan gratuito)
| Recurso | Uso estimado | Límite gratuito |
|---|---|---|
| Peticiones a Workers | <3 000/día (cron cada 2 min + uso) | 100 000/día |
| Cron Triggers | **1** (antes 2) | limitado por cuenta y compartido con tus otras apps: revisar al desplegar |
| D1 lecturas | <20 000 filas/día (consultas indexadas; el cron ya no recorre facturas autorizadas) | 5 000 000/día |
| D1 escrituras | <2 000 filas/día | 100 000/día |
| D1 almacenamiento | ≈50 KB por factura (≈100 000 facturas) | 5 GB |
| KV (sesión OAuth de Claude) | decenas de operaciones/día | 100 000 lecturas, 1 000 escrituras/día |
| Tamaño del Worker | 223 KB (gzip) aprobación, 59 KB conector | 3 MB |
| Subpeticiones por invocación | ≤6 pasos + 3 llamadas al SRI; un ZIP de 100 facturas: 200 llamadas internas | 50 externas · 1 000 a servicios de Cloudflare |
| Cloudflare Access | 1 usuario | 50 usuarios |
| Workers Builds (despliegue desde GitHub) | minutos por cambio | cuota mensual gratuita |

Cifras de límites según la documentación pública de Cloudflare conocida; el sitio de documentación no fue accesible
desde esta sesión, así que se confirmarán en el panel durante el despliegue.

## Respaldos sin costo
- Lotes cifrados (AES-256-GCM) en la misma base D1, nunca se borran; todos juntos son el respaldo completo.
- D1 Time Travel (incluido) permite volver a cualquier minuto de los últimos días.
- Copia fuera de Cloudflare: descarga los lotes desde `/respaldos` a Archivos/iCloud del iPad cuando quieras.
