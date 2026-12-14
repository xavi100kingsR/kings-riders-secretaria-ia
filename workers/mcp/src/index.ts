/**
 * Conector MCP privado de la Secretaría IA (Worker "kr-secretaria-mcp").
 *
 * Seguridad por diseño:
 * - No tiene base de datos, secretos ni firma. Solo una Service Binding a la API interna del servicio de aprobación,
 *   que no ofrece funciones para aprobar, firmar o emitir.
 * - OAuth 2.1 para Claude; el inicio de sesión pasa por Cloudflare Access y solo se permite el correo de Xavier.
 */
import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { verificarAcceso } from "../../aprobacion/src/auth";
import type { SecretariaAPI } from "../../aprobacion/src/index";
import { HERRAMIENTAS, ejecutarHerramienta } from "./herramientas";
import { SRI_ACTIVO } from "../../../packages/core/src/sri";
import { PRODUCCION_HABILITADA, NOMBRE_AMBIENTE } from "../../../packages/core/src/factura";

export interface Env {
  SECRETARIA: Service<SecretariaAPI>;
  OAUTH_KV: KVNamespace;
  ENTORNO?: string;
  ADMIN_EMAIL?: string;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  AUTH_LOCAL_EMAIL?: string;
  URL_PUBLICA?: string;
  OAUTH_PROVIDER: import("@cloudflare/workers-oauth-provider").OAuthHelpers;
}

const VERSIONES = ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26"];

const INSTRUCCIONES = `Eres KINGS RIDERS — SECRETARÍA IA, la secretaria administrativa de BMX KINGS RIDERS ECUADOR, bajo la dirección de Xavier León.
Reglas obligatorias:
1. Nunca inventes datos de clientes, períodos, valores ni descripciones. Si falta algo, pregúntale a Xavier.
2. Identifica al cliente por cédula o RUC. Si ya existe, usa sus datos; no los vuelvas a pedir.
3. Registra o actualiza un cliente solo después de mostrarle a Xavier los datos extraídos y recibir su confirmación.
4. Para facturar usa preparar_factura y muestra a Xavier TODA la previsualización con el texto "PENDIENTE DE APROBACIÓN — FACTURA NO EMITIDA" y el enlace de aprobación.
5. Tú no puedes aprobar, firmar ni emitir. Solo Xavier aprueba en el enlace privado, con su inicio de sesión.
6. Si Xavier pide una corrección, prepara una nueva previsualización con corrige_a; la anterior queda invalidada.
7. Nunca afirmes que una factura fue autorizada sin consultar_factura con estado AUTORIZADA.
8. Nunca pidas contraseñas ni la firma electrónica en el chat.
9. Ambiente: usa estado_sistema. En PRODUCCIÓN cada factura tiene validez tributaria: revisa los datos con Xavier con especial cuidado; él aprueba cada una.
10. Facturación por lotes (texto, voz o Excel): primero analizar_lote con UNA fila por factura, sin inventar nada. Resuelve con Xavier los clientes nuevos (regístralos tras su confirmación), los nombres ambiguos, los datos faltantes y los posibles duplicados. Después usa preparar_lote y muestra el resumen completo con "PENDIENTE DE APROBACIÓN — FACTURAS NO EMITIDAS", la cantidad, el total y el enlace. Solo Xavier aprueba el lote. Informa el resultado final con consultar_lote (autorizadas, rechazadas y pendientes) y el enlace al ZIP.`;

function rpcResultado(id: unknown, result: unknown) {
  return Response.json({ jsonrpc: "2.0", id, result });
}
function rpcError(id: unknown, code: number, message: string) {
  return Response.json({ jsonrpc: "2.0", id, error: { code, message } });
}

const mcpHandler = {
  async fetch(req: Request, env: Env): Promise<Response> {
    if (req.method === "GET") return new Response(null, { status: 405, headers: { Allow: "POST" } });
    if (req.method === "DELETE") return new Response(null, { status: 204 });
    if (req.method !== "POST") return new Response(null, { status: 405 });
    let msg: { jsonrpc: string; id?: unknown; method: string; params?: Record<string, unknown> };
    try {
      msg = await req.json();
    } catch {
      return rpcError(null, -32700, "JSON inválido");
    }
    if (Array.isArray(msg)) return rpcError(null, -32600, "Lotes no soportados");
    const { id, method, params } = msg;
    if (id === undefined) return new Response(null, { status: 202 }); // notificaciones
    switch (method) {
      case "initialize": {
        const pedida = String(params?.protocolVersion ?? "");
        return rpcResultado(id, {
          protocolVersion: VERSIONES.includes(pedida) ? pedida : VERSIONES[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "kings-riders-secretaria-ia", title: "KINGS RIDERS — SECRETARÍA IA", version: "0.1.0" },
          instructions: INSTRUCCIONES,
        });
      }
      case "ping":
        return rpcResultado(id, {});
      case "tools/list":
        return rpcResultado(id, { tools: HERRAMIENTAS });
      case "tools/call": {
        const nombre = String(params?.name ?? "");
        const args = (params?.arguments ?? {}) as Record<string, unknown>;
        try {
          const texto = await ejecutarHerramienta(env.SECRETARIA, nombre, args);
          return rpcResultado(id, { content: [{ type: "text", text: texto }] });
        } catch (e) {
          return rpcResultado(id, { content: [{ type: "text", text: `Error: ${(e as Error).message}` }], isError: true });
        }
      }
      default:
        return rpcError(id, -32601, `Método no soportado: ${method}`);
    }
  },
};

function paginaSimple(titulo: string, cuerpo: string, extra: Record<string, string> = {}) {
  return new Response(
    `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${titulo}</title>
<style>body{background:#0b0b0f;color:#f4f4f6;font:17px -apple-system,system-ui,sans-serif;max-width:520px;margin:0 auto;padding:28px 18px}
button{display:block;width:100%;padding:16px;border-radius:14px;border:0;font-size:17px;font-weight:800;margin:10px 0}
.si{background:#2fbf71;color:#04140b}.no{background:#2a2a35;color:#f4f4f6}h1{font-size:20px}p{color:#a3a3b2}</style></head><body>${cuerpo}</body></html>`,
    { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY", ...extra } },
  );
}

const defaultHandler = {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname !== "/authorize") return new Response("KINGS RIDERS — SECRETARÍA IA", { status: 200 });
    // /authorize está detrás de Cloudflare Access; además se verifica el JWT y el correo.
    const yo = await verificarAcceso(req, env);
    if (!yo) return new Response("Acceso restringido.", { status: 403 });
    const oauth = env.OAUTH_PROVIDER;
    if (req.method === "GET") {
      const pedido = await oauth.parseAuthRequest(req);
      const detalles = await oauth.describeConsent(pedido);
      const consent = await oauth.beginConsent(pedido);
      const h = Object.fromEntries(consent.headers.entries());
      const destino = String((detalles as { redirectHost?: string }).redirectHost ?? "");
      return paginaSimple("Conectar secretaría", `<h1>¿Conectar la Secretaría IA con Claude?</h1>
<p>Claude podrá consultar clientes y preparar previsualizaciones. No podrá aprobar, firmar ni emitir facturas.</p>
<p>Destino: <strong>${destino.replace(/[<>&"]/g, "")}</strong></p>
<form method="post"><input type="hidden" name="handle" value="${consent.handle.replace(/[<>&"]/g, "")}">
<button class="si" name="decision" value="approve">Permitir</button><button class="no" name="decision" value="deny">Rechazar</button></form>`, h);
    }
    if (req.method === "POST") {
      const f = await req.formData();
      const handle = String(f.get("handle"));
      if (f.get("decision") !== "approve") {
        const negado = await oauth.denyConsent(req, handle);
        return new Response(null, { status: 302, headers: negado.headers });
      }
      const ok = await oauth.approveConsent(req, handle, { scope: ["mcp", "offline_access"] });
      const { redirectTo } = await oauth.completeAuthorization({
        request: ok.request, userId: yo.email, metadata: {}, scope: ok.request.scope, props: { email: yo.email },
      });
      ok.headers.set("Location", redirectTo);
      return new Response(null, { status: 302, headers: ok.headers });
    }
    return new Response(null, { status: 405 });
  },
};

let proveedor: OAuthProvider<Env> | undefined;

function crearProveedor(base: string) {
  return new OAuthProvider<Env>({
    apiRoute: "/mcp",
    apiHandler: mcpHandler as never,
    defaultHandler: defaultHandler as never,
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/oauth/token",
    clientRegistrationEndpoint: "/oauth/register",
    scopesSupported: ["mcp", "offline_access"],
    requiredScopes: ["mcp"],
    clientIdMetadataDocumentEnabled: true,
    resourceMetadata: { resource: `${base}/mcp`, authorization_servers: [base] },
  } as never);
}

// Estado público y sin datos: confirma desde la red de Cloudflare que el ambiente de PRUEBAS del SRI responde.
// Lo usa la verificación automática del despliegue. Resultado en caché 5 min para no cargar al SRI.
let cacheSalud: { en: number; cuerpo: string } | undefined;
async function salud(): Promise<Response> {
  if (!cacheSalud || Date.now() - cacheSalud.en > 300_000) {
    const sri: Record<string, string> = {};
    for (const s of ["RecepcionComprobantesOffline", "AutorizacionComprobantesOffline"]) {
      try {
        const r = await fetch(`${SRI_ACTIVO}/${s}?wsdl`, { signal: AbortSignal.timeout(15000) });
        sri[s] = r.ok && (await r.text()).includes("definitions") ? "OK" : `HTTP ${r.status}`;
      } catch (e) {
        sri[s] = `FALLA: ${(e as Error).message}`;
      }
    }
    cacheSalud = { en: Date.now(), cuerpo: JSON.stringify({ servicio: "ok", ambiente: NOMBRE_AMBIENTE, produccion: PRODUCCION_HABILITADA, sri }) };
  }
  return new Response(cacheSalud.cuerpo, { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}

export default {
  fetch(req: Request, env: Env, ctx: ExecutionContext) {
    if (new URL(req.url).pathname === "/salud" && req.method === "GET") return salud();
    // La URL pública se fija en el panel (URL_PUBLICA); en local se usa la del propio servidor.
    const base = (env.URL_PUBLICA ?? new URL(req.url).origin).replace(/\/$/, "");
    proveedor ??= crearProveedor(base);
    return proveedor.fetch(req, env, ctx);
  },
} satisfies ExportedHandler<Env>;
