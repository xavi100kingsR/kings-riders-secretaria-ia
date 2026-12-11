# Puesta en marcha (todo desde el iPad, en el navegador)

Tiempo estimado: 30–40 minutos, una sola vez. Nada de esto emite facturas: la producción sigue bloqueada.

## 1. Cuenta de Cloudflare
**Opción recomendada:** cuenta nueva y exclusiva (gratis). Aislamiento total.

**Usar la cuenta actual es posible** sin afectar las otras aplicaciones (los nombres `kr-*`, la base D1, el KV y las
aplicaciones de Access son recursos nuevos e independientes), **siempre que antes** revises:
1. *Manage Account → Members*: solo tú como *Super Administrator*. Al diseñador y a cualquier otra persona,
   asígnales roles **por Worker** (Editor solo de sus propios Workers), disponibles desde septiembre de 2026.
2. *Account API Tokens*: ningún token existente con permiso de editar **todos** los Workers (por ejemplo, el de otra
   aplicación o del diseñador). Si existe, limítalo a *Specified Workers*.
Motivo: cualquiera que pueda desplegar `kr-aprobacion` podría publicar código que use la firma electrónica.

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
  Inicia sesión con Access y toca **Permitir**. El conector queda en tu cuenta y aparece también en la app de
  Claude del iPhone y del iPad (activable por conversación con el botón "+").

## Antes de producción (más adelante, con tu autorización expresa)
1. Validación tributaria del punto 001-101 y del Anexo 26 (RUC del proveedor; en principio no aplica a uso propio).
2. Autorización del ambiente de pruebas y luego de producción en SRI en línea.
3. Plan gratuito suficiente: firma ≈2 ms y RIDE 2–3,5 ms de CPU (límite 10 ms). El plan de USD 5 queda como opción si el volumen crece.
4. Habilitar `/firma` una sola vez, cargar el .p12, y volver a deshabilitarlo.
5. Cambio de código revisado para habilitar producción (hoy imposible por diseño).
