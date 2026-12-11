#!/usr/bin/env node
/**
 * Descifra un respaldo (.krs) de la Secretaría IA y lo convierte en JSON y/o SQL.
 * No depende de Cloudflare ni de Claude: solo de Node.js 20+.
 *
 * Uso:
 *   RESPALDO_CLAVE='...' node scripts/restaurar.mjs respaldo.krs --json salida.json --sql salida.sql
 * El SQL se puede cargar en SQLite o en una base D1 nueva (wrangler d1 execute <db> --file salida.sql).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { webcrypto as crypto } from "node:crypto";

const [archivo, ...resto] = process.argv.slice(2);
if (!archivo) {
  console.error("Uso: RESPALDO_CLAVE='...' node scripts/restaurar.mjs respaldo.krs [--json salida.json] [--sql salida.sql]");
  process.exit(1);
}
const opt = (n) => { const i = resto.indexOf(n); return i >= 0 ? resto[i + 1] : undefined; };
const secreto = process.env.RESPALDO_CLAVE;
if (!secreto || secreto.length < 32) { console.error("Define RESPALDO_CLAVE (mínimo 32 caracteres)."); process.exit(1); }

const datos = new Uint8Array(readFileSync(archivo));
if (new TextDecoder().decode(datos.slice(0, 4)) !== "KRS1") { console.error("Archivo no reconocido."); process.exit(1); }
const m = await crypto.subtle.importKey("raw", new TextEncoder().encode(secreto), "HKDF", false, ["deriveKey"]);
const k = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode("kings-riders-respaldo-v1"), info: new Uint8Array() }, m, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
const plano = await crypto.subtle.decrypt({ name: "AES-GCM", iv: datos.slice(4, 16) }, k, datos.slice(16));
const json = JSON.parse(gunzipSync(Buffer.from(plano)).toString("utf8"));

const resumen = Object.fromEntries(Object.entries(json.tablas).map(([t, f]) => [t, f.length]));
console.log(JSON.stringify({ formato: json.formato, version: json.version, exportado_en: json.exportado_en, filas: resumen }, null, 2));

if (opt("--json")) writeFileSync(opt("--json"), JSON.stringify(json, null, 1));
if (opt("--sql")) {
  const valor = (v) => {
    if (v === null || v === undefined) return "NULL";
    if (typeof v === "number") return String(v);
    if (typeof v === "object" && v.$base64 !== undefined) return `X'${Buffer.from(v.$base64, "base64").toString("hex")}'`;
    return `'${String(v).replace(/'/g, "''")}'`;
  };
  const orden = ["clientes", "clientes_versiones", "solicitudes", "secuenciales", "documentos", "auditoria"];
  const sql = [];
  for (const t of orden) {
    for (const fila of json.tablas[t] ?? []) {
      const cols = Object.keys(fila);
      sql.push(`INSERT INTO ${t} (${cols.join(",")}) VALUES (${cols.map((c) => valor(fila[c])).join(",")});`);
    }
  }
  writeFileSync(opt("--sql"), sql.join("\n") + "\n");
  console.log(`SQL escrito en ${opt("--sql")} (${sql.length} sentencias). Aplica primero las migraciones de workers/aprobacion/migrations.`);
}
