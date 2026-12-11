/**
 * Respaldos cifrados y exportación completa.
 * Formato: "KRS1" + iv(12) + AES-256-GCM(gzip(JSON)). La clave se deriva de RESPALDO_CLAVE con HKDF-SHA256.
 * Se descifra con scripts/restaurar.mjs, sin depender de Cloudflare ni de Claude.
 */
import type { Env } from "./env";
import { ahoraIso, sha256Hex } from "./util";

const TABLAS = ["clientes", "clientes_versiones", "solicitudes", "secuenciales", "documentos", "auditoria"] as const;
export const VERSION_RESPALDO = 1;

function aBase64(b: ArrayBuffer | Uint8Array): string {
  const u = b instanceof Uint8Array ? b : new Uint8Array(b);
  let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function exportarTodo(env: Env) {
  const datos: Record<string, unknown[]> = {};
  for (const t of TABLAS) {
    const filas = (await env.DB.prepare(`SELECT * FROM ${t}`).all<Record<string, unknown>>()).results;
    datos[t] = filas.map((f) => {
      const o: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(f)) {
        o[k] = v instanceof ArrayBuffer || v instanceof Uint8Array ? { $base64: aBase64(v) } : Array.isArray(v) ? { $base64: aBase64(Uint8Array.from(v as number[])) } : v;
      }
      return o;
    });
  }
  return { formato: "kings-riders-secretaria-ia", version: VERSION_RESPALDO, exportado_en: ahoraIso(), tablas: datos };
}

async function claveRespaldo(secreto: string): Promise<CryptoKey> {
  if (!secreto || secreto.length < 32) throw new Error("Falta el secreto RESPALDO_CLAVE (mínimo 32 caracteres).");
  const m = await crypto.subtle.importKey("raw", new TextEncoder().encode(secreto), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode("kings-riders-respaldo-v1"), info: new Uint8Array() }, m, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

async function comprimir(b: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
}
async function descomprimir(b: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
}

export async function cifrarRespaldo(secreto: string, json: unknown): Promise<Uint8Array<ArrayBuffer>> {
  const k = await claveRespaldo(secreto);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cuerpo = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, k, await comprimir(new TextEncoder().encode(JSON.stringify(json)))));
  const out = new Uint8Array(4 + 12 + cuerpo.length);
  out.set(new TextEncoder().encode("KRS1"));
  out.set(iv, 4);
  out.set(cuerpo, 16);
  return out;
}

export async function descifrarRespaldo(secreto: string, datos: Uint8Array<ArrayBuffer>): Promise<unknown> {
  if (new TextDecoder().decode(datos.slice(0, 4)) !== "KRS1") throw new Error("Archivo de respaldo no reconocido.");
  const k = await claveRespaldo(secreto);
  const plano = await crypto.subtle.decrypt({ name: "AES-GCM", iv: datos.slice(4, 16) }, k, datos.slice(16));
  return JSON.parse(new TextDecoder().decode(await descomprimir(new Uint8Array(plano))));
}

/** Crea un respaldo cifrado, lo guarda y verifica que se pueda restaurar (recuperación comprobada). */
export async function crearRespaldo(env: Env) {
  const datos = await exportarTodo(env);
  const cifrado = await cifrarRespaldo(env.RESPALDO_CLAVE ?? "", datos);
  const verificado = (await descifrarRespaldo(env.RESPALDO_CLAVE ?? "", cifrado)) as typeof datos;
  for (const t of TABLAS) {
    if (verificado.tablas[t].length !== datos.tablas[t].length) throw new Error(`Verificación del respaldo fallida en ${t}`);
  }
  const id = `respaldo-${ahoraIso().replace(/[:.]/g, "-")}`;
  const hash = await sha256Hex(cifrado);
  await env.DB.prepare("INSERT INTO respaldos (id, creado_en, sha256, bytes, contenido) VALUES (?,?,?,?,?)").bind(id, ahoraIso(), hash, cifrado.length, cifrado).run();
  // Conserva los 30 respaldos más recientes (son copias; los datos originales nunca se borran).
  await env.DB.prepare("DELETE FROM respaldos WHERE id NOT IN (SELECT id FROM respaldos ORDER BY creado_en DESC LIMIT 30)").run();
  return { id, sha256: hash, bytes: cifrado.length, filas: Object.fromEntries(TABLAS.map((t) => [t, datos.tablas[t].length])) };
}
