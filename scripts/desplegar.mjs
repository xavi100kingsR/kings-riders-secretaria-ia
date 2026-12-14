#!/usr/bin/env node
/**
 * Despliegue automático de la Secretaría IA en la cuenta de Cloudflare de Xavier (plan gratuito).
 * Lo ejecuta GitHub Actions (.github/workflows/desplegar.yml) al integrar cambios en main.
 *
 * Aislamiento: solo crea o modifica recursos propios con nombres fijos:
 *   Workers kr-aprobacion y kr-secretaria-mcp · base D1 kr-secretaria · KV kr-secretaria-mcp-oauth
 *   Aplicaciones de Access "KR Secretaría — …" y la política "KR Secretaría — solo Xavier".
 * Nunca lista, lee ni modifica otros Workers, bases, dominios, DNS ni aplicaciones.
 *
 * Variables de entorno (secretos de GitHub, nunca en el repositorio ni en el chat):
 *   CLOUDFLARE_API_TOKEN (obligatorio) · ADMIN_EMAIL (obligatorio) · RESPALDO_CLAVE (obligatorio, 32+)
 *   EMISOR_JSON (opcional: datos tributarios reales; si falta se usa un emisor FICTICIO)
 *   CLOUDFLARE_ACCOUNT_ID (opcional si el token solo ve una cuenta)
 * Producción del SRI: imposible desde aquí (no existe en el código).
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
const API = process.env.CF_API_BASE ?? "https://api.cloudflare.com/client/v4";
const NOMBRES = {
  aprobacion: "kr-aprobacion",
  mcp: "kr-secretaria-mcp",
  d1: "kr-secretaria",
  kv: "kr-secretaria-mcp-oauth",
  appAprobacion: "KR Secretaría — Aprobación",
  appConector: "KR Secretaría — Conector Claude",
  politica: "KR Secretaría — solo Xavier",
};
const EMISOR_FICTICIO = {
  ruc: "0999999999001", razonSocial: "EMISOR FICTICIO DE PRUEBAS", nombreComercial: "BMX KINGS RIDERS ECUADOR",
  dirMatriz: "DIRECCIÓN FICTICIA DE PRUEBAS", dirEstablecimiento: "DIRECCIÓN FICTICIA DE PRUEBAS",
  estab: "001", ptoEmi: "101", obligadoContabilidad: "NO",
};

const informe = [];
const log = (s) => { console.log(s); informe.push(s); };
function fallar(msg) {
  log(`\n❌ ${msg}`);
  guardarInforme(false);
  process.exit(1);
}
function guardarInforme(ok) {
  mkdirSync(join(RAIZ, "salida"), { recursive: true });
  const texto = `${ok ? "✅ Despliegue correcto" : "❌ Despliegue con problemas"} — ${new Date().toISOString()}\n\n${informe.join("\n")}\n`;
  writeFileSync(join(RAIZ, "salida", "despliegue.md"), texto);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, texto);
}

// Cualquier error inesperado también queda en el informe (el issue "Estado del despliegue").
process.on("unhandledRejection", (e) => fallar(`Error inesperado: ${e?.message ?? e}`));
process.on("uncaughtException", (e) => fallar(`Error inesperado: ${e?.message ?? e}`));

const TOKEN = process.env.CLOUDFLARE_API_TOKEN;
if (process.argv.includes("--verificar-token")) await verificarToken();
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL ?? "").trim().toLowerCase();
const RESPALDO_CLAVE = process.env.RESPALDO_CLAVE ?? "";
if (!TOKEN) fallar("Falta el secreto CLOUDFLARE_API_TOKEN en GitHub.");
if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(ADMIN_EMAIL)) fallar("Falta o no es válido el secreto ADMIN_EMAIL en GitHub.");
if (RESPALDO_CLAVE.length < 32) fallar("Falta el secreto RESPALDO_CLAVE en GitHub (mínimo 32 caracteres).");
let emisorReal = null;
if (process.env.EMISOR_JSON) {
  try {
    emisorReal = JSON.parse(process.env.EMISOR_JSON);
  } catch {
    fallar("El secreto EMISOR_JSON no es JSON válido.");
  }
  if (emisorReal.ptoEmi === "100") fallar("El punto de emisión 100 pertenece al Facturador SRI: no se puede usar.");
}

/** Solo lecturas: confirma que el token sirve y ve una sola cuenta, sin crear ni cambiar nada. */
async function verificarToken() {
  log("## Verificación del token de Cloudflare (solo lectura)");
  if (!TOKEN) fallar("Falta el secreto CLOUDFLARE_API_TOKEN en GitHub.");
  let cuentas = [];
  try { cuentas = await cf("GET", "/accounts?per_page=50"); } catch (e) { fallar(`El token no es válido o no puede leer la cuenta: ${e.message}`); }
  log(`- ${cuentas.length === 1 ? "✅" : "❌"} Cuentas visibles: ${cuentas.length}${cuentas.length === 1 ? ` (${cuentas[0].name})` : " (debe ser solo la cuenta de la secretaría)"}`);
  if (cuentas.length !== 1) fallar("Limita el token a la cuenta independiente.");
  const A = `/accounts/${cuentas[0].id}`;
  const v = await cf("GET", `${A}/tokens/verify`).catch(() => cf("GET", "/user/tokens/verify")).catch(() => null);
  if (v) log(`- ✅ Token activo${v.expires_on ? `, vence ${v.expires_on}` : ""}`);
  const pruebas = [
    ["Workers (subdominio)", `${A}/workers/subdomain`, true],
    ["Workers (scripts)", `${A}/workers/scripts`],
    ["D1", `${A}/d1/database`],
    ["KV", `${A}/storage/kv/namespaces`],
    ["Access: organización (Zero Trust)", `${A}/access/organizations`, true],
    ["Access: aplicaciones", `${A}/access/apps`],
    ["Access: políticas", `${A}/access/policies`],
    ["Access: proveedores de identidad", `${A}/access/identity_providers`],
  ];
  let ok = true;
  for (const [nombre, ruta, opcional] of pruebas) {
    try { await cf("GET", ruta); log(`- ✅ ${nombre}`); }
    catch (e) {
      if (!opcional) ok = false;
      log(`- ${opcional ? "ℹ️" : "❌"} ${nombre}: ${opcional ? "no legible con este token; el despliegue lo resuelve sin este permiso" : e.message}`);
    }
  }
  log(ok ? "\nEl token tiene los permisos necesarios. Faltan solo los secretos ADMIN_EMAIL y RESPALDO_CLAVE." : "\nRevisa los permisos marcados con ❌ en el token.");
  guardarInforme(ok);
  process.exit(ok ? 0 : 1);
}

async function cf(metodo, ruta, cuerpo, { permitir404 = false } = {}) {
  const r = await fetch(`${API}${ruta}`, {
    method: metodo,
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  if (permitir404 && r.status === 404) return null;
  const j = await r.json().catch(() => ({ success: false, errors: [{ message: `HTTP ${r.status}` }] }));
  if (!j.success) {
    const e = new Error(`${metodo} ${ruta.replace(/accounts\/[0-9a-f]+/, "accounts/…")}: ${(j.errors ?? []).map((x) => `${x.code ?? ""} ${x.message}`).join("; ")}`);
    e.status = r.status;
    throw e;
  }
  return j.result;
}

/** JSONC → objeto (quita comentarios fuera de las cadenas). */
function leerJsonc(ruta) {
  const t = readFileSync(ruta, "utf8");
  let out = "", enCadena = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (enCadena) {
      out += c;
      if (c === "\\") out += t[++i];
      else if (c === '"') enCadena = false;
    } else if (c === '"') { enCadena = true; out += c; }
    else if (c === "/" && t[i + 1] === "/") { while (i < t.length && t[i] !== "\n") i++; out += "\n"; }
    else if (c === "/" && t[i + 1] === "*") { i = t.indexOf("*/", i + 2) + 1; }
    else out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

function wrangler(args, entrada) {
  return execFileSync("npx", ["wrangler", ...args], {
    cwd: RAIZ, encoding: "utf8", input: entrada, stdio: [entrada ? "pipe" : "ignore", "pipe", "pipe"],
    env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: cuenta, WRANGLER_SEND_METRICS: "false", CI: "true" },
  });
}

async function esperar(url, prueba, intentos = Number(process.env.VERIFICAR_INTENTOS ?? 12), opciones = {}) {
  let ultimo = "";
  for (let i = 0; i < intentos; i++) {
    try {
      const r = await fetch(url, { redirect: "manual", ...opciones });
      const t = await r.text();
      ultimo = `HTTP ${r.status} ${r.headers.get("location") ?? ""} ${t.slice(0, 160)}`;
      if (prueba(r, t)) return { ok: true, detalle: ultimo, location: r.headers.get("location") ?? "" };
    } catch (e) { ultimo = e.message; }
    await new Promise((res) => setTimeout(res, 5000));
  }
  return { ok: false, detalle: ultimo };
}

// ---------- 1. Cuenta y subdominio ----------
let cuenta = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!cuenta) {
  const cuentas = await cf("GET", "/accounts?per_page=50").catch((e) => fallar(`El token no puede leer la cuenta: ${e.message}`));
  if (cuentas.length !== 1) fallar(`El token ve ${cuentas.length} cuentas; debe limitarse a la cuenta de Kings Riders.`);
  cuenta = cuentas[0].id;
}
const A = `/accounts/${cuenta}`;
log("## Despliegue de la Secretaría IA (plan gratuito, ambiente de PRUEBAS del SRI)");
// Cuenta nueva: si aún no tiene subdominio workers.dev, se crea uno propio.
let sub = (await cf("GET", `${A}/workers/subdomain`).catch(() => null))?.subdomain;
if (!sub) {
  for (const candidato of ["kingsriders-secretaria", `kingsriders-secretaria-${randomBytes(2).toString("hex")}`]) {
    sub = (await cf("PUT", `${A}/workers/subdomain`, { subdomain: candidato }).catch(() => null))?.subdomain;
    if (sub) { log(`- Subdominio workers.dev creado: ${sub}.workers.dev`); break; }
  }
  if (!sub) fallar("No se pudo crear el subdominio workers.dev. Ábrelo una vez en Workers & Pages del panel y vuelve a ejecutar.");
}
const host = (w) => `${w}.${sub}.workers.dev`;
const URL_APR = `https://${host(NOMBRES.aprobacion)}`;
const URL_MCP = `https://${host(NOMBRES.mcp)}`;

// ---------- 2. Base D1 y KV propios ----------
const bases = await cf("GET", `${A}/d1/database?name=${encodeURIComponent(NOMBRES.d1)}&per_page=100`);
let d1 = bases.find((b) => b.name === NOMBRES.d1)?.uuid;
if (!d1) { d1 = (await cf("POST", `${A}/d1/database`, { name: NOMBRES.d1 })).uuid; log(`- Base D1 \`${NOMBRES.d1}\`: creada`); }
else log(`- Base D1 \`${NOMBRES.d1}\`: ya existía (se conserva)`);

let kv;
for (let p = 1; !kv; p++) {
  const l = await cf("GET", `${A}/storage/kv/namespaces?per_page=100&page=${p}`);
  kv = l.find((n) => n.title === NOMBRES.kv)?.id;
  if (l.length < 100) break;
}
if (!kv) { kv = (await cf("POST", `${A}/storage/kv/namespaces`, { title: NOMBRES.kv })).id; log(`- KV \`${NOMBRES.kv}\`: creado`); }
else log(`- KV \`${NOMBRES.kv}\`: ya existía`);

// ---------- 3. Cloudflare Access (solo el correo de Xavier) ----------
const org = await cf("GET", `${A}/access/organizations`).catch(() => null);
// El dominio del equipo de Access se lee de la API si el token puede; si no, se descubre después del despliegue
// a partir de la redirección de inicio de sesión de Access (no requiere permisos adicionales).
let equipo = org?.auth_domain ?? "";
// Inicio de sesión con código de un solo uso enviado al correo (sin contraseñas nuevas).
const proveedores = await cf("GET", `${A}/access/identity_providers`).catch(() => []);
if (!proveedores.some((p) => p.type === "onetimepin")) {
  await cf("POST", `${A}/access/identity_providers`, { name: "Código por correo", type: "onetimepin", config: {} })
    .then(() => log("- Access: inicio de sesión con código por correo activado"))
    // Zero Trust ofrece el código por correo por defecto en cuentas nuevas; si no se puede crear aquí, se continúa
    // y la verificación final confirma que Access exige iniciar sesión.
    .catch((e) => log(`- ℹ️ Access: no se creó el proveedor "código por correo" (${e.message}); se usa el predeterminado de Zero Trust`));
}
const politicaCuerpo = { name: NOMBRES.politica, decision: "allow", include: [{ email: { email: ADMIN_EMAIL } }], session_duration: "24h" };
const politicas = await cf("GET", `${A}/access/policies?per_page=100`);
let politica = politicas.find((p) => p.name === NOMBRES.politica);
politica = politica
  ? await cf("PUT", `${A}/access/policies/${politica.id}`, politicaCuerpo)
  : await cf("POST", `${A}/access/policies`, politicaCuerpo);

const apps = await cf("GET", `${A}/access/apps?per_page=100`);
async function asegurarApp(nombre, dominio) {
  const cuerpo = { name: nombre, domain: dominio, type: "self_hosted", session_duration: "24h", app_launcher_visible: false, policies: [{ id: politica.id, precedence: 1 }] };
  const existente = apps.find((a) => a.name === nombre);
  if (existente && existente.domain !== dominio) fallar(`Ya existe una aplicación de Access llamada "${nombre}" con otro dominio (${existente.domain}). No la toco.`);
  const r = existente ? await cf("PUT", `${A}/access/apps/${existente.id}`, cuerpo) : await cf("POST", `${A}/access/apps`, cuerpo);
  log(`- Access "${nombre}" (${dominio}): ${existente ? "actualizada" : "creada"}, solo ${ADMIN_EMAIL.replace(/^(.).*@/, "$1…@")}`);
  return r.aud;
}
const audApr = await asegurarApp(NOMBRES.appAprobacion, host(NOMBRES.aprobacion));
const audMcp = await asegurarApp(NOMBRES.appConector, `${host(NOMBRES.mcp)}/authorize`);

// ---------- 4. Configuraciones de despliegue (temporales, no se versionan) ----------
const existe = async (w) => (await cf("GET", `${A}/workers/scripts/${w}/settings`, null, { permitir404: true })) !== null;
const aprExistia = await existe(NOMBRES.aprobacion);

const cfgApr = leerJsonc(join(RAIZ, "workers/aprobacion/wrangler.jsonc"));
cfgApr.d1_databases[0].database_id = d1;
cfgApr.vars = { ...cfgApr.vars, ADMIN_EMAIL, ACCESS_TEAM_DOMAIN: equipo, ACCESS_AUD: audApr, URL_PUBLICA: URL_APR };
const cfgMcp = leerJsonc(join(RAIZ, "workers/mcp/wrangler.jsonc"));
cfgMcp.kv_namespaces[0].id = kv;
cfgMcp.vars = { ...cfgMcp.vars, ADMIN_EMAIL, ACCESS_TEAM_DOMAIN: equipo, ACCESS_AUD: audMcp, URL_PUBLICA: URL_MCP };
const rutaApr = join(RAIZ, "workers/aprobacion/wrangler.desplegar.json");
const rutaMcp = join(RAIZ, "workers/mcp/wrangler.desplegar.json");
const escribir = (ruta, cfg) => writeFileSync(ruta, JSON.stringify(cfg, null, 1), { mode: 0o600 });

// ---------- 5. Migraciones y despliegue ----------
try {
  escribir(rutaApr, cfgApr);
  wrangler(["d1", "migrations", "apply", NOMBRES.d1, "--remote", "-c", rutaApr]);
  log("- Migraciones de la base aplicadas");

  if (!aprExistia) {
    // Primer despliegue: el enlace a sí mismo (MOTOR) requiere que el Worker ya exista.
    escribir(rutaApr, { ...cfgApr, services: [] });
    wrangler(["deploy", "-c", rutaApr]);
    escribir(rutaApr, cfgApr);
  }
  wrangler(["deploy", "-c", rutaApr]);
  if (!equipo) {
    const r = await esperar(`${URL_APR}/`, (res) => /[a-z0-9-]+\.cloudflareaccess\.com/.test(res.headers.get("location") ?? ""));
    equipo = /([a-z0-9-]+\.cloudflareaccess\.com)/.exec(r.detalle + " " + (r.location ?? ""))?.[1] ?? "";
    if (!equipo) fallar(`No se pudo determinar el dominio del equipo de Zero Trust (${r.detalle}). ¿Está activado Zero Trust en la cuenta?`);
    log(`- Dominio de Zero Trust detectado: ${equipo}`);
    cfgApr.vars.ACCESS_TEAM_DOMAIN = equipo;
    cfgMcp.vars.ACCESS_TEAM_DOMAIN = equipo;
    escribir(rutaApr, cfgApr);
    wrangler(["deploy", "-c", rutaApr]);
  }
  log(`- Worker \`${NOMBRES.aprobacion}\` desplegado: ${URL_APR}`);

  // Secretos: FIRMA_KEK se genera aquí una sola vez y nadie la ve; RESPALDO_CLAVE la guarda Xavier.
  const actuales = new Set(((await cf("GET", `${A}/workers/scripts/${NOMBRES.aprobacion}/secrets`).catch(() => [])) ?? []).map((s) => s.name));
  const secretos = { RESPALDO_CLAVE };
  if (!actuales.has("FIRMA_KEK")) secretos.FIRMA_KEK = randomBytes(48).toString("base64url");
  if (emisorReal) secretos.EMISOR_JSON = JSON.stringify(emisorReal);
  else if (!actuales.has("EMISOR_JSON")) secretos.EMISOR_JSON = JSON.stringify(EMISOR_FICTICIO);
  const tmp = join(RAIZ, "salida", "secretos.tmp.json");
  mkdirSync(dirname(tmp), { recursive: true });
  writeFileSync(tmp, JSON.stringify(secretos), { mode: 0o600 });
  try { wrangler(["secret", "bulk", tmp, "-c", rutaApr]); } finally { rmSync(tmp, { force: true }); }
  log(`- Secretos: ${Object.keys(secretos).join(", ")} guardados${actuales.has("FIRMA_KEK") ? " (FIRMA_KEK se conserva)" : ""}. Emisor: ${emisorReal ? "datos reales (secreto)" : actuales.has("EMISOR_JSON") && !emisorReal ? "se conserva el existente" : "FICTICIO de pruebas"}`);

  escribir(rutaMcp, cfgMcp);
  wrangler(["deploy", "-c", rutaMcp]);
  log(`- Worker \`${NOMBRES.mcp}\` desplegado: ${URL_MCP}/mcp`);
} catch (e) {
  fallar(`Error de wrangler: ${(e.stderr || e.stdout || e.message || "").toString().split("\n").filter((l) => /error|✘/i.test(l)).slice(0, 6).join(" | ") || e.message}`);
} finally {
  rmSync(rutaApr, { force: true });
  rmSync(rutaMcp, { force: true });
}

// ---------- 6. Verificación automática desde internet ----------
log("\n## Verificación automática");
const checks = [
  ["El SRI de pruebas responde desde la red de Cloudflare", `${URL_MCP}/salud`, (r, t) => r.ok && /"RecepcionComprobantesOffline":"OK"/.test(t) && /"AutorizacionComprobantesOffline":"OK"/.test(t) && /"produccion":false/.test(t)],
  ["La aprobación exige iniciar sesión (Access)", `${URL_APR}/`, (r) => [401, 403].includes(r.status) || (r.status === 302 && /cloudflareaccess\.com/.test(r.headers.get("location") ?? ""))],
  ["El conector publica su configuración OAuth", `${URL_MCP}/.well-known/oauth-authorization-server`, (r, t) => r.ok && t.includes("authorization_endpoint")],
  ["El inicio de sesión del conector exige Access", `${URL_MCP}/authorize?response_type=code&client_id=x`, (r) => [401, 403].includes(r.status) || (r.status === 302 && /cloudflareaccess\.com/.test(r.headers.get("location") ?? ""))],
];
let todo = true;
for (const [nombre, url, prueba] of checks) {
  const r = await esperar(url, prueba);
  todo &&= r.ok;
  log(`- ${r.ok ? "✅" : "❌"} ${nombre}${r.ok ? "" : ` — ${r.detalle}`}`);
}
// Un Worker recién creado puede responder 404 unos segundos en workers.dev: se reintenta como las demás.
const sinToken = await esperar(`${URL_MCP}/mcp`, (r) => r.status === 401, undefined, { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' });
todo &&= sinToken.ok;
log(`- ${sinToken.ok ? "✅" : "❌"} El conector rechaza peticiones sin autorización${sinToken.ok ? " (HTTP 401)" : ` — ${sinToken.detalle}`}`);

log(`\n## Para Claude\nURL del conector: ${URL_MCP}/mcp\nPanel de aprobación: ${URL_APR}`);
guardarInforme(todo);
process.exit(todo ? 0 : 1);
