#!/usr/bin/env node
/**
 * Descifra los respaldos (.krs) de la Secretaría IA y los convierte en JSON y/o SQL.
 * No depende de Cloudflare ni de Claude: solo de Node.js 20+.
 *
 * Los respaldos son INCREMENTALES: pasa todos los lotes (o la carpeta que los contiene). Se aplican en orden y la
 * última versión de cada fila prevalece. También acepta respaldos completos antiguos (versión 1).
 *
 * Uso:
 *   RESPALDO_CLAVE='...' node scripts/restaurar.mjs <carpeta-o-archivos.krs...> --json salida.json --sql salida.sql
 * El SQL se carga en SQLite o en una base D1 nueva después de aplicar las migraciones de workers/aprobacion/migrations.
 * Los RIDE (PDF) no se respaldan: el servicio los regenera al abrir cada factura autorizada.
 */
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { webcrypto as crypto } from "node:crypto";

const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const entradas = args.filter((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"));
if (!entradas.length) {
  console.error("Uso: RESPALDO_CLAVE='...' node scripts/restaurar.mjs <carpeta-o-archivos.krs...> [--json salida.json] [--sql salida.sql]");
  process.exit(1);
}
const secreto = process.env.RESPALDO_CLAVE;
if (!secreto || secreto.length < 32) { console.error("Define RESPALDO_CLAVE (mínimo 32 caracteres)."); process.exit(1); }

const archivos = entradas.flatMap((e) => statSync(e).isDirectory() ? readdirSync(e).filter((f) => f.endsWith(".krs")).map((f) => join(e, f)) : [e]);
const m = await crypto.subtle.importKey("raw", new TextEncoder().encode(secreto), "HKDF", false, ["deriveKey"]);
const k = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode("kings-riders-respaldo-v1"), info: new Uint8Array() }, m, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);

const lotes = [];
for (const a of archivos) {
  const datos = new Uint8Array(readFileSync(a));
  if (new TextDecoder().decode(datos.slice(0, 4)) !== "KRS1") { console.error(`Archivo no reconocido: ${a}`); process.exit(1); }
  let plano;
  try { plano = await crypto.subtle.decrypt({ name: "AES-GCM", iv: datos.slice(4, 16) }, k, datos.slice(16)); }
  catch { console.error(`No se pudo descifrar ${a}: clave incorrecta o archivo dañado.`); process.exit(1); }
  lotes.push(JSON.parse(gunzipSync(Buffer.from(plano)).toString("utf8")));
}
lotes.sort((x, y) => String(x.exportado_en).localeCompare(String(y.exportado_en)));

const CLAVES = { clientes: ["identificacion"], clientes_versiones: ["id"], lotes: ["id"], solicitudes: ["id"], secuenciales: ["ambiente", "serie"], respuestas_sri: ["id"], envios: ["id"], documentos: ["clave_acceso", "tipo"], auditoria: ["id"] };
const orden = Object.keys(CLAVES);
const final = Object.fromEntries(orden.map((t) => [t, new Map()]));
for (const l of lotes) {
  for (const t of orden) for (const fila of l.tablas[t] ?? []) final[t].set(CLAVES[t].map((c) => fila[c]).join("\u0000"), fila);
}
const tablas = Object.fromEntries(orden.map((t) => [t, [...final[t].values()]]));
const json = { formato: "kings-riders-secretaria-ia", lotes: lotes.length, desde: lotes[0]?.exportado_en, hasta: lotes.at(-1)?.exportado_en, tablas };
console.log(JSON.stringify({ formato: json.formato, lotes: json.lotes, desde: json.desde, hasta: json.hasta, filas: Object.fromEntries(orden.map((t) => [t, tablas[t].length])) }, null, 2));

if (opt("--json")) writeFileSync(opt("--json"), JSON.stringify(json, null, 1));
if (opt("--sql")) {
  const valor = (v) => {
    if (v === null || v === undefined) return "NULL";
    if (typeof v === "number") return String(v);
    if (typeof v === "object" && v.$base64 !== undefined) return `X'${Buffer.from(v.$base64, "base64").toString("hex")}'`;
    return `'${String(v).replace(/'/g, "''")}'`;
  };
  const sql = [];
  for (const t of orden) {
    for (const fila of tablas[t]) {
      const cols = Object.keys(fila);
      sql.push(`INSERT INTO ${t} (${cols.join(",")}) VALUES (${cols.map((c) => valor(fila[c])).join(",")});`);
    }
  }
  writeFileSync(opt("--sql"), sql.join("\n") + "\n");
  console.log(`SQL escrito en ${opt("--sql")} (${sql.length} sentencias). Aplica primero las migraciones de workers/aprobacion/migrations.`);
}
