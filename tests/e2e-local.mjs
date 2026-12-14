#!/usr/bin/env node
/**
 * Prueba de extremo a extremo en el motor real de Cloudflare Workers (workerd, vía `wrangler dev`),
 * con DATOS FICTICIOS y un simulador local del SRI. Ver docs/PRUEBAS.md para levantar los servicios.
 */
import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { writeFileSync, mkdtempSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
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
const PROD = estado.produccionHabilitada === true;
const DIGITO_AMBIENTE = PROD ? "2" : "1";
ok(estado.ambiente === (PROD ? "PRODUCCIÓN" : "PRUEBAS") && estado.serie === "001-101", `ambiente ${estado.ambiente} coherente, serie 001-101`);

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
const postH = (h) => fetch(`${APR}/aprobar/${p1.id}`, { method: "POST", redirect: "manual", headers: { "Content-Type": "application/x-www-form-urlencoded", ...h }, body: new URLSearchParams({ token: "x".repeat(43), version: version1, decision: "aprobar" }) });
ok((await postH({ Origin: "null" })).status === 403, "rechaza Origin null sin Sec-Fetch-Site");
ok((await postH({ Origin: "https://otro.example", "Sec-Fetch-Site": "same-origin" })).status === 403, "rechaza un Origin ajeno aunque diga same-origin");
ok((await postH({ "Sec-Fetch-Site": "cross-site" })).status === 403, "rechaza envíos cross-site");
ok((await (await postH({ Origin: "null", "Sec-Fetch-Site": "same-origin" })).text()).includes("Enlace inválido"), "acepta el formulario propio de Safari (Origin null + same-origin)");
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
ok(/^\d{49}$/.test(f2.claveAcceso) && f2.claveAcceso[23] === DIGITO_AMBIENTE, `clave de acceso de 49 dígitos, dígito de ambiente ${DIGITO_AMBIENTE}`);
ok(f2.ambiente === estado.ambiente, "la factura queda registrada en el ambiente activo");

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
// ---- Envío por correo (servidor SMTP de prueba local) ----
const ADMIN = /^ADMIN_EMAIL=(.*)$/m.exec(readFileSync("workers/aprobacion/.dev.vars", "utf8"))[1].trim();
const formPost = (ruta, campos) => fetch(`${APR}${ruta}`, { method: "POST", redirect: "manual", headers: { Origin: APR, "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(campos) });
if (!PROD) {
  const bloqueado = await (await formPost(`/solicitud/${p2.id}/enviar`, { destinatario: "ficticio@example.com" })).text();
  ok(bloqueado.includes("PRUEBAS"), "en PRUEBAS no se envían facturas a clientes, solo a Xavier");
}
const cfg = { remitente: "club.ficticio@example.com", nombre: "BMX KINGS RIDERS ECUADOR", clave: "abcd efgh ijkl mnop", automatico: "si" };
ok((await (await formPost("/configuracion/correo", cfg)).text()).includes("guardada"), "configuración de correo guardada");
const vistaCfg = await (await fetch(`${APR}/configuracion/correo`)).text();
ok(vistaCfg.includes("Guardada (cifrada)") && !vistaCfg.includes("abcdefghijklmnop") && !vistaCfg.includes("abcd efgh"), "la contraseña de aplicación queda cifrada y nunca se muestra");
const esperarEnvio = async (n) => { let t = ""; for (let i = 0; i < 20; i++) { await esperar(500); t = await (await fetch(`${APR}/solicitud/${p2.id}`)).text(); if ((t.match(/<span class="chip">(ENVIADO|ERROR)<\/span>/g) ?? []).length >= n) break; } return t; };
ok((await formPost(`/solicitud/${p2.id}/enviar`, { destinatario: ADMIN })).status === 303, "envío solicitado");
let vistaEnv = await esperarEnvio(1);
ok(vistaEnv.includes(">ENVIADO<"), "el correo con RIDE y XML se envió y quedó registrado");
const emls = readdirSync("/tmp/kr/smtp").filter((f) => f.endsWith(".eml")).sort();
const eml = readFileSync(join("/tmp/kr/smtp", emls[emls.length - 1]), "latin1");
ok(eml.includes(`Subject: ${PROD ? "" : "[PRUEBAS - SIN VALIDEZ TRIBUTARIA] "}Factura 001-101-000000001`) && eml.includes(`To: <${ADMIN}>`), "asunto con el número de factura (marca de pruebas solo en PRUEBAS)");
const adj = (nombre) => Buffer.from(new RegExp(`filename="${nombre}"\\r\\n\\r\\n([A-Za-z0-9+/=\\r\\n]+?)\\r\\n--`).exec(eml)[1].replace(/\r\n/g, ""), "base64");
const pdfCorreo = adj("Factura-001-101-000000001.pdf");
const pdfPanel = Buffer.from(await (await fetch(f2.documentos.pdf.replace("http://localhost:8787", APR))).arrayBuffer());
ok(pdfCorreo.equals(pdfPanel), "el PDF adjunto es idéntico al RIDE guardado");
ok(adj("Factura-001-101-000000001.xml").toString().includes("<estado>AUTORIZADO</estado>"), "el XML autorizado va adjunto");
await formPost(`/solicitud/${p2.id}/enviar`, { destinatario: ADMIN });
vistaEnv = await esperarEnvio(2);
ok((vistaEnv.match(/>ENVIADO</g) ?? []).length === 2 && JSON.parse(await tool("consultar_factura", { solicitud_id: p2.id })).numero === "001-101-000000001", "reenvío registrado sin volver a facturar (mismo número)");
await formPost("/configuracion/correo", { ...cfg, clave: "clave-incorrecta-x" });
await formPost(`/solicitud/${p2.id}/enviar`, { destinatario: ADMIN });
vistaEnv = await esperarEnvio(3);
ok(vistaEnv.includes(">ERROR<") && vistaEnv.includes("535"), "un error de autenticación queda registrado con el motivo");
await formPost("/configuracion/correo", cfg);
const envMcp = JSON.parse(await tool("consultar_factura", { solicitud_id: p2.id })).envios;
ok(envMcp.length === 3 && envMcp.filter((x) => x.estado === "ENVIADO").length === 2, "la secretaría ve el estado de los envíos (solo lectura)");

const evid = await (await fetch(`${APR}/solicitud/${p2.id}/sri`)).text();
ok(evid.includes("AUTORIZADO") && evid.includes("SÍ, idéntico"), "evidencia: consulta directa al SRI confirma AUTORIZADO y el mismo XML firmado");
ok(evid.includes("Recepción: RECIBIDA") && evid.includes("Autorización: AUTORIZADO"), "evidencia: respuestas SOAP originales guardadas");
const idResp = /\/sri\/(\d+)"/.exec(evid)?.[1];
ok(!!idResp && (await (await fetch(`${APR}/solicitud/${p2.id}/sri/${idResp}`)).text()).includes("soap:Envelope"), "evidencia: respuesta original del SRI descargable");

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
  const migraciones = readdirSync("workers/aprobacion/migrations").filter((f) => f.endsWith(".sql")).sort().map((f) => readFileSync(`workers/aprobacion/migrations/${f}`, "utf8")).join("\n");
  execFileSync("sqlite3", [join(dir, "r.db")], { input: migraciones + "\n" + execFileSync("cat", [join(dir, "r.sql")]) });
  const n = execFileSync("sqlite3", [join(dir, "r.db"), "SELECT count(*) FROM historial_facturas"], { encoding: "utf8" }).trim();
  ok(n === "3", "el respaldo se reconstruye en una base SQLite independiente (migración fuera de Cloudflare)");
} catch (e) { ok(false, "reconstrucción en SQLite: " + e.message.slice(0, 120)); }

// El PDF no está en el respaldo: se regenera si falta (p. ej. tras restaurar).
const pdfR = await fetch(fm.documentos.pdf.replace(/^https?:\/\/[^/]+/, APR));
ok(pdfR.status === 200 && new TextDecoder().decode(new Uint8Array(await pdfR.arrayBuffer()).slice(0, 5)) === "%PDF-", "el RIDE se entrega (y se regenera si faltara)");


// ---- 7. Facturación por lotes (50 facturas, datos ficticios) ----
console.log("  … lote de 50 facturas (≈3 minutos)");
const ced = (n) => { const b = `18${String(n).padStart(7, "0")}`; let s = 0; for (let i = 0; i < 9; i++) { let d = +b[i] * (i % 2 ? 1 : 2); if (d > 9) d -= 9; s += d; } return b + ((10 - (s % 10)) % 10); };
for (let n = 1; n <= 10; n++) {
  await tool("registrar_cliente", { identificacion: ced(n), nombre: `Representante Ficticio ${String.fromCharCode(64 + n)}`, direccion: `Calle Ficticia ${n}`, correo: `rep${n}@example.com`, deportista: `Deportista Lote ${n}`, confirmado_por_xavier: true });
}
const an = JSON.parse(await tool("analizar_lote", { filas: [
  { cliente: "maria perez", valor: "$660", forma_pago: "01", descripcion: "Diciembre 2026 – noviembre 2027" },
  { cliente: ced(1), valor: "45", forma_pago: "20", descripcion: "Enero 2027" },
  { cliente: "Representante Ficticio", valor: "45", forma_pago: "20", descripcion: "Enero 2027" },
  { cliente: ced(99), valor: "45", forma_pago: "20", descripcion: "Enero 2027" },
  { cliente: ced(2), descripcion: "Enero 2027" },
  { cliente: cedula2, valor: "660", forma_pago: "01", descripcion: "Diciembre 2026 – noviembre 2027" },
] }));
ok(an.ok && an.filas.map((f) => f.estado).join() === "listo,listo,ambiguo,cliente_nuevo,datos_incompletos,listo", `analizar lote: detecta ambiguos, clientes nuevos y datos faltantes (${an.filas?.map((f) => f.estado).join()})`);
ok(an.filas[5].duplicadoDeFila === 1 && an.filas[0].posiblesDuplicados.length === 1, "analizar lote: duplicados dentro del lote y con facturas existentes");
ok(JSON.parse(await tool("listar_lotes")).length === 0, "analizar no crea nada");

const facturasLote = [];
for (let i = 0; i < 49; i++) facturasLote.push({ identificacion: ced((i % 10) + 1), precio_unitario: String(20 + i), forma_pago: i % 3 ? "20" : "01", descripcion_adicional: `Mensualidad ficticia ${i + 1}` });
facturasLote.push({ ...facturasLote[1] }); // duplicado intencional de la factura 2
const tLote = await tool("preparar_lote", { origen: "excel", nota: "lote-ficticio.xlsx", facturas: facturasLote });
const loteId = /Lote: (LOTE-\S+)/.exec(tLote)?.[1];
const tokLote = /#t=([A-Za-z0-9_-]+)/.exec(tLote)?.[1];
const totalEsperado = facturasLote.reduce((s, f) => s + Number(f.precio_unitario), 0);
ok(tLote.startsWith("PENDIENTE DE APROBACIÓN — FACTURAS NO EMITIDAS") && tLote.includes("50 facturas") && tLote.includes(`Total $${totalEsperado}.00`), `previsualización consolidada: 50 facturas, total $${totalEsperado}.00`);
ok(tLote.includes("POSIBLE DUPLICADO: repite la factura 2"), "el lote marca el duplicado");
ok(!/aprobar_lote|emitir/.test(JSON.stringify((await rpc("tools/list", {})).tools.map((t) => t.name))), "el conector sigue sin herramientas para aprobar o emitir lotes");
const vLote = await (await fetch(`${APR}/lotes/${loteId}`)).text();
ok(vLote.includes("APROBAR Y EMITIR LAS FACTURAS MARCADAS") && vLote.includes("CANCELAR LOTE COMPLETO") && vLote.includes("Excluir"), "página de aprobación del lote con opciones individuales");
ok(JSON.parse(await tool("consultar_lote", { lote_id: loteId })).estado === "PENDIENTE", "abrir el lote no emite nada");
const versionLote = /name="version" value="([0-9a-f]{64})"/.exec(vLote)[1];
const radios = [...vLote.matchAll(/name="d_(FAC-[^"]+)" value="(aprobar|excluir)"( checked)?/g)].filter((x) => x[3]).map((x) => [x[1], x[2]]);
ok(radios.length === 50 && radios.filter((r) => r[1] === "excluir").length === 1, "el duplicado viene marcado como «Excluir»");
const itemsLote = JSON.parse(await tool("consultar_lote", { lote_id: loteId })).facturas;
const redir = await fetch(`${APR}/aprobar/${itemsLote[0].solicitud}`, { redirect: "manual" });
ok(redir.status === 303 && redir.headers.get("location").includes(`/lotes/${loteId}`), "una factura del lote solo se decide desde el lote");
ok((await tool("preparar_factura", { identificacion: itemsLote[0].identificacion, precio_unitario: "1", forma_pago: "01", descripcion_adicional: "x", corrige_a: itemsLote[0].solicitud })).includes("Xavier aún no revisa"), "la secretaría no puede reemplazar una factura de un lote no revisado");

const decisionesLote = Object.fromEntries(radios.map(([id, d]) => [`d_${id}`, d]));
decisionesLote[`d_${itemsLote[4].solicitud}`] = "corregir";
decisionesLote[`m_${itemsLote[4].solicitud}`] = "El valor es 30";
decisionesLote[`d_${itemsLote[7].solicitud}`] = "excluir";
const postLote = (campos, origen = APR) => fetch(`${APR}/lotes/${loteId}`, { method: "POST", redirect: "manual",
  headers: { "Content-Type": "application/x-www-form-urlencoded", ...(origen ? { Origin: origen } : {}) }, body: new URLSearchParams(campos) });
ok((await postLote({ token: tokLote, version: versionLote, accion: "aprobar", ...decisionesLote }, null)).status === 403, "lote: rechaza envíos sin origen propio (CSRF)");
ok((await (await postLote({ token: "x".repeat(43), version: versionLote, accion: "aprobar", ...decisionesLote })).text()).includes("Enlace inválido"), "lote: rechaza un token incorrecto");
await fetch(`${SRI}/control/devolver`); // el SRI devolverá la PRIMERA factura que se envíe
const recibidosAntes = (await (await fetch(`${SRI}/control/recibidos`)).json()).length;
const t0 = Date.now();
ok((await postLote({ token: tokLote, version: versionLote, accion: "aprobar", ...decisionesLote })).status === 303, "Xavier aprueba el lote con UNA sola autorización (47 facturas)");
ok((await (await postLote({ token: tokLote, version: versionLote, accion: "aprobar", ...decisionesLote })).text()).includes("ya no está pendiente"), "el enlace del lote es de un solo uso");

let cl;
for (let i = 0; i < 150; i++) {
  await fetch(`${APR}/lotes/${loteId}`); // la página abierta continúa el proceso (como Xavier mirando el resumen)
  cl = JSON.parse(await tool("consultar_lote", { lote_id: loteId }));
  if (cl.resumen.enProceso === 0) break;
  await esperar(2000);
}
const seg = Math.round((Date.now() - t0) / 1000);
ok(cl.resumen.autorizadas === 46 && cl.resumen.rechazadas === 1 && cl.resumen.noEmitidas === 3, `lote procesado en ${seg} s: ${cl.resumen.autorizadas} autorizadas, ${cl.resumen.rechazadas} rechazada, ${cl.resumen.noEmitidas} no emitidas`);
const aprobadasOrden = cl.facturas.filter((f) => f.numero).sort((a, b) => a.n - b.n);
const numeros = aprobadasOrden.map((f) => Number(f.numero.slice(-9)));
ok(numeros.every((x, i) => i === 0 || x === numeros[i - 1] + 1) && new Set(numeros).size === numeros.length && numeros[0] === 4, `numeración secuencial sin saltos ni duplicados, en el orden del lote (${aprobadasOrden[0].numero} … ${aprobadasOrden.at(-1).numero})`);
ok(cl.facturas.find((f) => f.estado === "DEVUELTA")?.n === 1 && cl.facturas.find((f) => f.n === 2).estado === "AUTORIZADA", "una factura rechazada no detiene las demás");

// Corrección individual de una factura del lote
const fCorr = cl.facturas.find((f) => f.estado === "CORRECCION_SOLICITADA");
ok(fCorr?.motivo === "El valor es 30", "la secretaría ve el motivo de corrección de la factura del lote");
const pc = await prep({ identificacion: fCorr.identificacion, precio_unitario: "30", descripcion_adicional: fCorr.descripcion, forma_pago: "01", corrige_a: fCorr.solicitud });
const vc = /name="version" value="([0-9a-f]{64})"/.exec(await (await fetch(`${APR}/aprobar/${pc.id}`)).text())[1];
await post(pc.id, { token: pc.token, version: vc, decision: "aprobar" });
for (let i = 0; i < 20; i++) { await esperar(1000); if (JSON.parse(await tool("consultar_factura", { solicitud_id: pc.id })).estado === "AUTORIZADA") break; }

// Reintentar solo la fallida (consultando primero al SRI)
const antesRe = (await (await fetch(`${SRI}/control/recibidos`)).json()).length;
ok((await fetch(`${APR}/lotes/${loteId}/reintentar`, { method: "POST", redirect: "manual", headers: { Origin: APR } })).status === 303, "Xavier pide reintentar solo las fallidas");
for (let i = 0; i < 30; i++) {
  await fetch(`${APR}/lotes/${loteId}`);
  cl = JSON.parse(await tool("consultar_lote", { lote_id: loteId }));
  if (cl.resumen.rechazadas === 0 && cl.resumen.enProceso === 0) break;
  await esperar(1500);
}
ok(cl.resumen.autorizadas === 48 && cl.resumen.rechazadas === 0 && cl.resumen.pendientes === 0 && cl.estado === "TERMINADO", `resumen final: ${cl.resumen.autorizadas} autorizadas, ${cl.resumen.rechazadas} rechazadas, ${cl.resumen.pendientes} pendientes, ${cl.resumen.noEmitidas} no emitidas (${cl.resumen.totalAutorizado})`);
const fRe = cl.facturas.find((f) => f.n === 1);
ok(fRe.estado === "AUTORIZADA" && fRe.numero === aprobadasOrden[0].numero, `la factura reintentada conserva su número (${fRe.numero})`);
const recibidosDespues = (await (await fetch(`${SRI}/control/recibidos`)).json()).length;
ok(recibidosDespues - recibidosAntes === 48 && recibidosDespues - antesRe === 1, `el SRI registró exactamente una vez cada factura (${recibidosDespues - recibidosAntes})`);

// ZIP con todos los comprobantes
const zr = await fetch(`${APR}/lotes/${loteId}/zip`);
const zipBytes = new Uint8Array(await zr.arrayBuffer());
writeFileSync(join(dir, "lote.zip"), zipBytes);
let listaZip = [];
try {
  execFileSync("unzip", ["-t", join(dir, "lote.zip")], { stdio: "pipe" });
  listaZip = execFileSync("unzip", ["-Z1", join(dir, "lote.zip")], { encoding: "utf8" }).trim().split("\n");
} catch (e) { ok(false, "ZIP inválido: " + e.message.slice(0, 120)); }
ok(zr.headers.get("content-type") === "application/zip" && listaZip.filter((n) => n.endsWith(".pdf")).length === 48 && listaZip.filter((n) => n.endsWith(".xml")).length === 48 && listaZip.includes("resumen.csv"), `ZIP del lote: ${listaZip.length} archivos (48 RIDE + 48 XML + resumen), ${Math.round(zipBytes.length / 1024)} KB`);
const unXml = execFileSync("unzip", ["-p", join(dir, "lote.zip"), listaZip.find((n) => n.endsWith(".xml"))], { encoding: "utf8" });
writeFileSync(join(dir, "z.xml"), /<!\[CDATA\[([\s\S]*)\]\]>/.exec(unXml)[1]);
try {
  execFileSync("xmlsec1", ["--verify", "--trusted-pem", "tests/.cert/cert.pem", "--id-attr:id", "factura", "--id-attr:Id", "http://www.w3.org/2000/09/xmldsig#:KeyInfo", "--id-attr:Id", "http://uri.etsi.org/01903/v1.3.2#:SignedProperties", join(dir, "z.xml")], { stdio: "pipe" });
  ok(true, "los XML del ZIP tienen firma válida");
} catch (e) { ok(false, "firma del XML del ZIP: " + e.stderr); }
const pz = execFileSync("unzip", ["-p", join(dir, "lote.zip"), listaZip.find((n) => n.endsWith(".pdf"))]);
ok(pz.subarray(0, 5).toString() === "%PDF-", "los RIDE del ZIP son PDF");

// El lote queda en los respaldos cifrados
// Lotes incrementales de 50 KB: se crean hasta que solo quede la auditoría del propio respaldo.
for (let i = 0; i < 120; i++) {
  await fetch(`${APR}/respaldos`, { method: "POST", redirect: "manual", headers: { Origin: APR } });
  const cambios = Number(/<span class="v">(\d+) cambios/.exec(await (await fetch(`${APR}/respaldos`)).text())?.[1] ?? 0);
  if (cambios <= 3) break;
}
await descargarLotes(join(dir, "lotes3"));
const s3 = execFileSync("node", ["scripts/restaurar.mjs", join(dir, "lotes3"), "--sql", join(dir, "r3.sql")], { env: RC, encoding: "utf8" });
const f3 = JSON.parse(s3.slice(0, s3.lastIndexOf("}") + 1)).filas;
try {
  const migraciones = readdirSync("workers/aprobacion/migrations").filter((f) => f.endsWith(".sql")).sort().map((f) => readFileSync(`workers/aprobacion/migrations/${f}`, "utf8")).join("\n");
  writeFileSync(join(dir, "r3-todo.sql"), migraciones + "\n" + readFileSync(join(dir, "r3.sql"), "utf8"));
  execFileSync("sqlite3", [join(dir, "r3.db"), `.read ${join(dir, "r3-todo.sql")}`], { maxBuffer: 1 << 26 });
  const n = execFileSync("sqlite3", [join(dir, "r3.db"), `SELECT count(*) FROM historial_facturas; SELECT estado FROM lotes WHERE id='${loteId}';`], { encoding: "utf8" }).trim().split("\n");
  ok(f3.lotes === 1 && n[0] === "51" && n[1] === "TERMINADO", `el lote y sus facturas están en el respaldo y se restauran (${n[0]} facturas autorizadas en total)`);
} catch (e) { ok(false, "restauración del lote: " + e.message.slice(0, 160)); }

// ---- Datos del emisor: solo desde el panel protegido (nunca GitHub ni chat) ----
const pe = await (await fetch(`${APR}/configuracion/emisor`)).text();
ok(pe.includes("FICTICIO") && pe.includes('name="ruc"'), "el panel muestra el emisor ficticio y el formulario del emisor");
const formEmisor = (extra) => new URLSearchParams({ ruc: "0999999999001", razonSocial: "Emisor Ficticio de Pruebas", nombreComercial: "BMX KINGS RIDERS ECUADOR", dirMatriz: "Dirección ficticia", dirEstablecimiento: "Dirección ficticia", estab: "001", ptoEmi: "101", obligadoContabilidad: "NO", regimen: "RIMPE_NEGOCIO_POPULAR", ...extra });
const enviarEmisor = async (extra) => (await fetch(`${APR}/configuracion/emisor`, { method: "POST", headers: { Origin: APR, "Content-Type": "application/x-www-form-urlencoded" }, body: formEmisor(extra) })).text();
ok((await enviarEmisor({})).includes("Marca la confirmación"), "exige confirmar los datos del emisor");
ok((await enviarEmisor({ confirmo: "si", regimen: "" })).includes("régimen"), "exige elegir el régimen tributario");
ok((await enviarEmisor({ confirmo: "si", regimen: "RIMPE - NEGOCIO POPULAR" })).includes("régimen"), "rechaza un régimen que no está en la lista");
ok((await enviarEmisor({ confirmo: "si", ptoEmi: "100" })).includes("Facturador SRI"), "rechaza el punto de emisión 100");
ok((await enviarEmisor({ confirmo: "si", ruc: "0999999999002" })).includes("RUC"), "rechaza un RUC inválido");
ok((await fetch(`${APR}/configuracion/emisor`, { method: "POST", headers: { Origin: "https://evil.example", "Content-Type": "application/x-www-form-urlencoded" }, body: formEmisor({ confirmo: "si" }) })).status === 403, "anti-CSRF en los datos del emisor");
const rEmisor = await enviarEmisor({ confirmo: "si" });
ok(rEmisor.includes("Datos del emisor guardados") || rEmisor.includes("pendientes o en proceso"), `guardar emisor: ${rEmisor.includes("guardados") ? "guardado" : "bloqueado mientras hay facturas pendientes"}`);
if (rEmisor.includes("guardados")) ok(rEmisor.includes("CONTRIBUYENTE NEGOCIO POPULAR - RÉGIMEN RIMPE"), "el panel muestra la leyenda RIMPE que irá en el XML y el RIDE");

console.log(fallos ? `\n${fallos} verificación(es) fallaron` : "\nTodas las verificaciones pasaron");
process.exit(fallos ? 1 : 0);
