# Puesta en marcha (todo desde el iPad, en el navegador)

Tiempo estimado: 30–40 minutos, una sola vez. Nada de esto emite facturas: la producción sigue bloqueada.

## 1. Cuenta de Cloudflare
Recomendado: **cuenta nueva y exclusiva** (plan gratuito), con un correo que solo controles tú.
Motivo: en una cuenta compartida, cualquiera con permiso de editar Workers podría desplegar código que use la firma.

## 2. Desplegar los dos servicios (Workers Builds, sin computador)
Workers & Pages → Crear → Importar un repositorio → `kings-riders-secretaria-ia`. Crea **dos** proyectos:

| Proyecto | Comando de compilación | Comando de despliegue |
|---|---|---|
| `kr-aprobacion` (primero) | `npm ci && npx wrangler d1 migrations apply kr-secretaria --remote -c workers/aprobacion/wrangler.jsonc` | `npx wrangler deploy -c workers/aprobacion/wrangler.jsonc` |
| `kr-secretaria-mcp` | `npm ci` | `npx wrangler deploy -c workers/mcp/wrangler.jsonc` |

Rama de producción: `main`. La base D1 y el KV se crean solos en el primer despliegue.

## 3. Cloudflare Access (Zero Trust, gratis hasta 50 usuarios)
1. Zero Trust → crea tu equipo (anota el dominio `<equipo>.cloudflareaccess.com`).
2. Access → Aplicaciones → *Self-hosted*:
   - **Aprobación**: dominio de `kr-aprobacion` (todas las rutas). Política: *Allow* → *Emails* → tu correo.
   - **Conector**: dominio de `kr-secretaria-mcp`, **ruta `/authorize` solamente**. Misma política.
3. Copia el **AUD** de cada aplicación.

## 4. Variables y secretos (Worker → Configuración → Variables y secretos)
`kr-aprobacion`:
- Variables: `ADMIN_EMAIL`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `URL_PUBLICA` (https://kr-aprobacion…workers.dev),
  `EMISOR_JSON` (te lo preparo con tus datos del RUC; `ptoEmi` "101" solo tras validación tributaria).
- Secretos (tipo *Secret*): `FIRMA_KEK` y `RESPALDO_CLAVE`: genera cada uno con tu gestor de contraseñas
  (40+ caracteres). Guarda `RESPALDO_CLAVE` también fuera de Cloudflare: sin ella no se pueden abrir los respaldos.

`kr-secretaria-mcp`: `ADMIN_EMAIL`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` (el del conector), `URL_PUBLICA`.

## 5. Comprobar
- Abre `https://kr-aprobacion…/diagnostico/sri`: debe decir OK en recepción y autorización.
- En Claude: Ajustes → Conectores → Añadir conector personalizado → `https://kr-secretaria-mcp…/mcp`.
  Inicia sesión con Access y toca **Permitir**. Desde ese momento funciona también en la app del iPhone.

## Antes de producción (más adelante, con tu autorización expresa)
1. Validación tributaria del punto 001-101 y del Anexo 26 (RUC del proveedor; en principio no aplica a uso propio).
2. Autorización del ambiente de pruebas y luego de producción en SRI en línea.
3. Plan Workers Paid (USD 5/mes): el plan gratuito limita a 10 ms de CPU y generar el RIDE tarda 13–55 ms.
4. Habilitar `/firma` una sola vez, cargar el .p12, y volver a deshabilitarlo.
5. Cambio de código revisado para habilitar producción (hoy imposible por diseño).
