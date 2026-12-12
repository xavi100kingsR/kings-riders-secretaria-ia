#!/usr/bin/env node
/**
 * Prueba de extremo a extremo en el motor real de Cloudflare Workers (workerd, vía `wrangler dev`),
 * con DATOS FICTICIOS y un simulador local del SRI. Ver docs/PRUEBAS.md para levantar los servicios.
 */
import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { writeFileSync, mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MCP = "http://127.0.0.1:8788";
const APR = "http://127.0.0.1:8787";
const SRI = "http://127.0.0.1:8799";
let fallos = 0;
const ok = (cond, msg) => { console.log(`${cond ? "✓" : "✗"} ${msg}`); if (!cond) fallos++; };
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 1. OAuth 2.1 como lo hace Claude ----
const reg = await (await fetch(`${MCP}/oauth/register`, { method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ client_name: "Prueba local", redirect_uris: ["http://127.0.0.1:9999/cb"], token_endpoint_auth_method: "none" }) })).json();
ok(!!reg.client_id, "registro dinámico del cliente OAuth");
const verificador = randomBytes(32).toString("base64url");
const reto = createHash("sha256").update(verificador).digest("base64url");
const authUrl = `${MCP}/authorize?response_type=code&client_id=${encodeURIComponent(reg.client_id)}&redirect_uri=${encodeURIComponent("http://127.0.0.1:9999/cb")}&scope=mcp&state=xyz&code_challenge=${reto}&code_challenge_method=S256&resource=${encodeURIComponent(MCP + "/mcp")}`;
const pag = await fetch(authUrl);
const html = await pag.text();
ok(html.includes("No podrá aprobar, firmar ni emitir"), "página de consentimiento explica que Claude no puede emitir");
const handle = /name="handle" value="([^"]+)"/.exec(html)?.[1];
const cookie = pag.headers.getSetCookie?.().map((c) => c.split(";")[0]).join("; ") ?? "";
const r2 = await fetch(`${MCP}/authorize`, { method: "POST", redirect: "manual", headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookie, Origin: MCP },
  body: new URLSearchParams({ handle, decision: "approve" }) });
const code = new URL(r2.headers.get("location")).searchParams.get("code");
ok(!!code, "autorización concedida");
const tok = await (await fetch(`${MCP}/oauth/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: "http://127.0.0.1:9999/cb", client_id: reg.client_id, code_verifier: verificador, resource: MCP + "/mcp" }) })).json();
ok(!!tok.access_token, "token de acceso emitido");

let rpcId = 0;
async function rpc(method, params) {
  const r = await fetch(`${MCP}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${tok.access_token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }) });
  return (await r.json()).result;
}
const tool = async (name, args = {}) => (await rpc("tools/call", { name, arguments: args })).content[0].text;

// ---- 2. Conector MCP ----
const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "1" } });
ok(init.serverInfo.title === "KINGS RIDERS — SECRETARÍA IA", "initialize");
const { tools } = await rpc("tools/list", {});
const nombres = tools.map((t) => t.name);
ok(!nombres.some((n) => /aprob|emit|firm|enviar|autoriz/i.test(n)), `ninguna herramienta permite aprobar/firmar/emitir (${nombres.join(", ")})`);
const sinToken = await fetch(`${MCP}/mcp`, { method: "POST", body: "{}" });
ok(sinToken.status === 401, "el conector rechaza peticiones sin token");

const estado = JSON.parse(await tool("estado_sistema"));
ok(estado.ambiente === "PRUEBAS" && estado.produccionHabilitada === false && estado.serie === "001-101", "ambiente PRUEBAS, producción deshabilitada, serie 001-101");

// Cédula ficticia con dígito verificador válido
const cedula = (() => { const b = "010000000"; let s = 0; for (let i = 0; i < 9; i++) { let d = +b[i] * (i % 2 ? 1 : 2); if (d > 9) d -= 9; s += d; } return b + ((10 - (s % 10)) % 10); })();
const cliente = { identificacion: cedula, nombre: "Cliente Ficticio De Prueba", direccion: "Calle Ficticia 123", correo: "ficticio@example.com", deportista: "Deportista Ficticio" };
ok((await tool("registrar_cliente", { ...cliente, confirmado_por_xavier: false })).includes("confirmación"), "no registra sin confirmación de Xavier");
ok(JSON.parse(await tool("registrar_cliente", { ...cliente, confirmado_por_xavier: true })).accion === "registrado", "cliente registrado tras confirmación");
ok(JSON.parse(await tool("registrar_cliente", { ...cliente, identificacion: "0100000001", confirmado_por_xavier: true })).ok === false, "rechaza una cédula con dígito verificador inválido");
ok(JSON.parse(await tool("buscar_cliente", { consulta: "ficticio" })).length === 1, "recupera al cliente por nombre sin pedir datos otra vez");
ok(JSON.parse(await tool("buscar_cliente", { consulta: "Deportista Ficticio" })).length === 1, "recupera al cliente por deportista");

// ---- 3. Previsualización, corrección y aprobación ----
const prep = async (args) => {
  const t = await tool("preparar_factura", { identificacion: cedula, forma_pago: "01", ...args });
  return { texto: t, id: /Solicitud: (\S+)/.exec(t)?.[1], token: /#t=([A-Za-z0-9_-]+)/.exec(t)?.[1] };
};
const p1 = await prep({ precio_unitario: "45", descripcion_adicional: "Diciembre 2026 – noviembre 2027" });
ok(p1.texto.startsWith("PENDIENTE DE APROBACIÓN — FACTURA NO EMITIDA"), "previsualización marcada como pendiente");
for (const campo of ["Fecha de emisión", "Cliente", "Cédula", "Dirección", "Correo electrónico", "Establecimiento", "Punto de emisión", "Código y descripción", "Cantidad", "Precio unitario", "Descuento", "Impuestos", "Forma de pago", "Campo adicional", "Descripción adicional", "Valor total"]) {
  if (!p1.texto.includes(`• ${campo}:`)) ok(false, `falta ${campo} en la previsualización`);
}
ok(true, "la previsualización incluye los 16 campos obligatorios");
if (process.env.SOLO_PREVISUALIZACION) { console.log(`URL ${APR}/aprobar/${p1.id}#t=${p1.token}`); process.exit(0); }

const vista = await (await fetch(`${APR}/aprobar/${p1.id}`)).text();
ok(vista.includes("APROBAR Y EMITIR FACTURA") && vista.includes("SOLICITAR CORRECCIÓN") && vista.includes("CANCELAR SOLICITUD"), "interfaz con las tres opciones");
ok(JSON.parse(await tool("consultar_factura", { solicitud_id: p1.id })).estado === "PENDIENTE", "abrir el enlace no emite nada");
const version1 = /name="version" value="([0-9a-f]{64})"/.exec(vista)[1];

const post = (id, campos, origen = APR) => fetch(`${APR}/aprobar/${id}`, { method: "POST", redirect: "manual",
  headers: { "Content-Type": "application/x-www-form-urlencoded", ...(origen ? { Origin: origen } : {}) }, body: new URLSearchParams(campos) });
ok((await post(p1.id, { token: p1.token, version: version1, decision: "aprobar" }, null)).status === 403, "rechaza envíos sin origen propio (CSRF)");
ok((await (await post(p1.id, { token: "x".repeat(43), version: version1, decision: "aprobar" })).text()).includes("Enlace inválido"), "rechaza un token incorrecto");
ok((await (await post(p1.id, { token: p1.token, version: "0".repeat(64), decision: "aprobar" })).text()).includes("cambió"), "rechaza una versión distinta");

ok((await post(p1.id, { token: p1.token, version: version1, decision: "corregir", motivo: "El valor es 50" })).status === 303, "Xavier solicita corrección");
const c1 = JSON.parse(await tool("consultar_factura", { solicitud_id: p1.id }));
ok(c1.estado === "CORRECCION_SOLICITADA" && c1.motivoCorreccion === "El valor es 50", "la secretaría ve el motivo de corrección");
ok((await (await post(p1.id, { token: p1.token, version: version1, decision: "aprobar" })).text()).includes("ya no está pendiente"), "la aprobación anterior queda invalidada (un solo uso)");

const p2 = await prep({ precio_unitario: "50", descripcion_adicional: "Diciembre 2026 – noviembre 2027", corrige_a: p1.id });
ok(JSON.parse(await tool("consultar_factura", { solicitud_id: p1.id })).estado === "REEMPLAZADA", "la corrección reemplaza a la solicitud anterior");
const version2 = /name="version" value="([0-9a-f]{64})"/.exec(await (await fetch(`${APR}/aprobar/${p2.id}`)).text())[1];
ok((await post(p2.id, { token: p2.token, version: version2, decision: "aprobar" })).status === 303, "Xavier aprueba la nueva versión");

let f2;
for (let i = 0; i < 20; i++) { await esperar(1000); f2 = JSON.parse(await tool("consultar_factura", { solicitud_id: p2.id })); if (f2.estado === "AUTORIZADA") break; }
ok(f2.estado === "AUTORIZADA" && f2.numero === "001-101-000000001", `factura autorizada por el simulador: ${f2.numero}`);
ok(/^\d{49}$/.test(f2.claveAcceso) && f2.claveAcceso[23] === "1", "clave de acceso de 49 dígitos, ambiente pruebas");

const pdf = await fetch(f2.documentos.pdf.replace("http://localhost:8787", APR));
ok(pdf.headers.get("content-type") === "application/pdf" && (await pdf.arrayBuffer()).byteLength > 1000, "RIDE PDF disponible");
const xmlAut = await (await fetch(f2.documentos.xml.replace("http://localhost:8787", APR))).text();
ok(xmlAut.includes("<estado>AUTORIZADO</estado>"), "XML autorizado disponible");
const comprobante = /<!\[CDATA\[([\s\S]*)\]\]>/.exec(xmlAut)[1];
const dir = mkdtempSync(join(tmpdir(), "e2e-"));
writeFileSync(join(dir, "f.xml"), comprobante);
try {
  execFileSync("xmlsec1", ["--verify", "--trusted-pem", "tests/.cert/cert.pem", "--id-attr:id", "factura", "--id-attr:Id", "http://www.w3.org/2000/09/xmldsig#:KeyInfo", "--id-attr:Id", "http://uri.etsi.org/01903/v1.3.2#:SignedProperties", join(dir, "f.xml")], { stdio: "pipe" });
  ok(true, "la firma producida DENTRO de workerd es válida para xmlsec1");
} catch (e) { ok(false, "firma producida en workerd inválida: " + e.stderr); }
ok(comprobante.includes("<ptoEmi>101</ptoEmi>") && comprobante.includes("<precioUnitario>50.00</precioUnitario>") && comprobante.includes('nombre="Enseñanza y clases de ciclismo"'), "XML con los parámetros aprobados");
ok(JSON.parse(await tool("historial_cliente", { identificacion: cedula })).length === 1, "historial del cliente actualizado");

// ---- 4. Duplicados ----
const p3 = await prep({ precio_unitario: "50", descripcion_adicional: "Diciembre 2026 – noviembre 2027" });
ok(p3.texto.includes("POSIBLE DUPLICADO"), "detecta una posible factura duplicada");
const v3 = /name="version" value="([0-9a-f]{64})"/.exec(await (await fetch(`${APR}/aprobar/${p3.id}`)).text())[1];
ok((await post(p3.id, { token: p3.token, version: v3, decision: "cancelar" })).status === 303, "Xavier cancela el duplicado");
ok(JSON.parse(await tool("consultar_factura", { solicitud_id: p3.id })).estado === "CANCELADA", "solicitud cancelada sin emitir");

// ---- 4b. Caso real de uso: «Factura $660 a María Pérez … de diciembre 2026 a noviembre 2027» (datos ficticios) ----
const cedula2 = (() => { const b = "170000001"; let s = 0; for (let i = 0; i < 9; i++) { let d = +b[i] * (i % 2 ? 1 : 2); if (d > 9) d -= 9; s += d; } return b + ((10 - (s % 10)) % 10); })();
await tool("registrar_cliente", { identificacion: cedula2, nombre: "María Fernanda Pérez López", direccion: "Av. Ficticia N12-34, Quito", correo: "maria.ficticia@example.com", deportista: "Mateo Ficticio", confirmado_por_xavier: true });
const halladas = JSON.parse(await tool("buscar_cliente", { consulta: "Maria Perez" }));
ok(halladas.length === 1 && halladas[0].identificacion === cedula2, "«María Pérez» se encuentra sin tildes ni nombre completo");
const pm = await prep({ identificacion: cedula2, precio_unitario: "660", descripcion_adicional: "Diciembre 2026 – noviembre 2027" });
ok(pm.texto.includes("Valor total: $660.00") && pm.texto.includes("MARÍA FERNANDA PÉREZ LÓPEZ"), "previsualización de $660 para María Pérez");
const vm = /name="version" value="([0-9a-f]{64})"/.exec(await (await fetch(`${APR}/aprobar/${pm.id}`)).text())[1];
await post(pm.id, { token: pm.token, version: vm, decision: "aprobar" });
let fm;
for (let i = 0; i < 20; i++) { await esperar(1000); fm = JSON.parse(await tool("consultar_factura", { solicitud_id: pm.id })); if (fm.estado === "AUTORIZADA") break; }
ok(fm.estado === "AUTORIZADA" && fm.numero === "001-101-000000002" && !!fm.documentos, `factura de María Pérez autorizada (simulador) y documentos entregados: ${fm.numero}`);

const pagCli = await (await fetch(`${APR}/clientes?q=maria%20perez`)).text();
ok(pagCli.includes("MARÍA FERNANDA PÉREZ LÓPEZ"), "el panel privado permite consultar clientes sin Claude");
const ficha = await (await fetch(`${APR}/clientes/${cedula2}`)).text();
ok(ficha.includes("001-101-000000002"), "la ficha del cliente muestra su historial de facturas");

// ---- 5. Corte de red después de enviar ----
await fetch(`${SRI}/control/fallar`);
const p4 = await prep({ precio_unitario: "30", descripcion_adicional: "Enero 2027" });
const v4 = /name="version" value="([0-9a-f]{64})"/.exec(await (await fetch(`${APR}/aprobar/${p4.id}`)).text())[1];
await post(p4.id, { token: p4.token, version: v4, decision: "aprobar" });
let f4;
for (let i = 0; i < 10; i++) { await esperar(1000); f4 = JSON.parse(await tool("consultar_factura", { solicitud_id: p4.id })); if (f4.estado === "INCIERTO") break; }
ok(f4.estado === "INCIERTO", "corte de red: estado INCIERTO, sin reintento ciego");
console.log("  … esperando la reanudación programada (≈2 minutos)");
await esperar(125_000);
await fetch(`${APR}/__scheduled?cron=${encodeURIComponent("*/2 * * * *")}`);
for (let i = 0; i < 15; i++) { await esperar(1000); f4 = JSON.parse(await tool("consultar_factura", { solicitud_id: p4.id })); if (f4.estado === "AUTORIZADA") break; }
ok(f4.estado === "AUTORIZADA" && f4.numero === "001-101-000000003", `tras consultar al SRI se recupera la autorización sin duplicar: ${f4.numero}`);
const recibidos = await (await fetch(`${SRI}/control/recibidos`)).json();
ok(recibidos.length === 3, `el SRI recibió exactamente 3 comprobantes (${recibidos.length})`);

// ---- 6. Respaldo cifrado ----
ok((await fetch(`${APR}/respaldos`, { method: "POST", redirect: "manual", headers: { Origin: APR } })).status === 303, "respaldo cifrado creado");
const RC = { ...process.env, RESPALDO_CLAVE: "clave-de-respaldo-ficticia-solo-para-pruebas-locales" };
async function descargarLotes(carpeta) {
  const ids = [...(await (await fetch(`${APR}/respaldos`)).text()).matchAll(/href="\/respaldos\/(respaldo-[^"]+)"/g)].map((x) => x[1]);
  mkdirSync(carpeta, { recursive: true });
  for (const i of ids) writeFileSync(join(carpeta, `${i}.krs`), new Uint8Array(await (await fetch(`${APR}/respaldos/${i}`)).arrayBuffer()));
  return ids;
}
const ids1 = await descargarLotes(join(dir, "lotes1"));
const bin = new Uint8Array(await (await fetch(`${APR}/respaldos/${ids1[0]}`)).arrayBuffer());
ok(new TextDecoder().decode(bin.slice(0, 4)) === "KRS1" && !new TextDecoder().decode(bin).includes("Ficticio"), "el respaldo está cifrado");
const salida = execFileSync("node", ["scripts/restaurar.mjs", join(dir, "lotes1")], { env: RC, encoding: "utf8" });
const filas = JSON.parse(salida.slice(0, salida.lastIndexOf("}") + 1)).filas;
ok(filas.clientes === 2 && filas.solicitudes === 5 && filas.documentos === 3, `restauración de ${ids1.length} lote(s): XML autorizados sí, PDF se regeneran (${JSON.stringify(filas)})`);
// Incremental: el siguiente lote trae solo lo nuevo (la auditoría del respaldo anterior).
await fetch(`${APR}/respaldos`, { method: "POST", redirect: "manual", headers: { Origin: APR } });
const ids2 = await descargarLotes(join(dir, "lotes2"));
const nuevo = execFileSync("node", ["scripts/restaurar.mjs", join(dir, "lotes2", `${ids2[0]}.krs`)], { env: RC, encoding: "utf8" });
const fNuevo = JSON.parse(nuevo.slice(0, nuevo.lastIndexOf("}") + 1)).filas;
ok(ids2.length === ids1.length + 1 && fNuevo.solicitudes === 0 && fNuevo.auditoria >= 1, `el lote nuevo solo incluye lo nuevo (${JSON.stringify(fNuevo)})`);
const salida2 = execFileSync("node", ["scripts/restaurar.mjs", join(dir, "lotes2"), "--sql", join(dir, "r.sql")], { env: RC, encoding: "utf8" });
const res2 = JSON.parse(salida2.slice(0, salida2.lastIndexOf("}") + 1));
ok(res2.lotes === ids2.length && res2.filas.solicitudes === 5 && res2.filas.auditoria > filas.auditoria, `restauración de todos los lotes (${res2.lotes} lotes, ${JSON.stringify(res2.filas)})`);
try {
  const migraciones = ["0001_inicial.sql", "0002_respaldo_incremental.sql"].map((f) => execFileSync("cat", [`workers/aprobacion/migrations/${f}`])).join("\n");
  execFileSync("sqlite3", [join(dir, "r.db")], { input: migraciones + "\n" + execFileSync("cat", [join(dir, "r.sql")]) });
  const n = execFileSync("sqlite3", [join(dir, "r.db"), "SELECT count(*) FROM historial_facturas"], { encoding: "utf8" }).trim();
  ok(n === "3", "el respaldo se reconstruye en una base SQLite independiente (migración fuera de Cloudflare)");
} catch (e) { ok(false, "reconstrucción en SQLite: " + e.message.slice(0, 120)); }

// El PDF no está en el respaldo: se regenera si falta (p. ej. tras restaurar).
const pdfR = await fetch(fm.documentos.pdf.replace(/^https?:\/\/[^/]+/, APR));
ok(pdfR.status === 200 && new TextDecoder().decode(new Uint8Array(await pdfR.arrayBuffer()).slice(0, 5)) === "%PDF-", "el RIDE se entrega (y se regenera si faltara)");

console.log(fallos ? `\n${fallos} verificación(es) fallaron` : "\nTodas las verificaciones pasaron");
process.exit(fallos ? 1 : 0);
