/**
 * Respaldos cifrados y exportación completa.
 * Formato: "KRS1" + iv(12) + AES-256-GCM(gzip(JSON)). La clave se deriva de RESPALDO_CLAVE con HKDF-SHA256.
 * Se descifra con scripts/restaurar.mjs, sin depender de Cloudflare ni de Claude.
 *
 * Respaldos INCREMENTALES (versión 2): cada lote contiene solo las filas nuevas o cambiadas desde el lote anterior,
 * con un tope de tamaño, para que cada lote quepa en los 10 ms de CPU del plan gratuito. Se crean cada 2 minutos
 * si hay cambios. La restauración aplica todos los lotes en orden (la última versión de cada fila prevalece).
 * Los RIDE (PDF) no se respaldan: se regeneran a partir de la factura autorizada.
 */
import type { Env } from "./env";
import { ahoraIso, sha256Hex } from "./util";

const TABLAS = ["clientes", "clientes_versiones", "lotes", "solicitudes", "secuenciales", "documentos", "respuestas_sri", "envios", "auditoria"] as const;
export const VERSION_RESPALDO = 2;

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

interface Fuente {
  tabla: (typeof TABLAS)[number];
  /** Columna de avance con índice: una marca de tiempo (con desempate por `id`) o un id autoincremental. */
  ts?: string;
  id: string;
  filtro?: string;
}
const FUENTES: Fuente[] = [
  { tabla: "clientes", ts: "actualizado_en", id: "identificacion" },
  { tabla: "clientes_versiones", id: "id" },
  { tabla: "lotes", ts: "actualizado_en", id: "id" },
  { tabla: "solicitudes", ts: "actualizado_en", id: "id" },
  { tabla: "documentos", ts: "creado_en", id: "clave_acceso", filtro: "tipo = 'xml'" },
  { tabla: "respuestas_sri", id: "id" },
  { tabla: "envios", ts: "actualizado_en", id: "id" },
  { tabla: "auditoria", id: "id" },
];

/** Consulta indexada de las filas posteriores a la marca (solo lee filas nuevas: cuida la cuota diaria de D1). */
function consultaNuevas(env: Env, f: Fuente, marca: string, marcaId: string, hasta: string) {
  const extra = f.filtro ? `AND ${f.filtro}` : "";
  if (!f.ts) {
    return env.DB.prepare(`SELECT * FROM ${f.tabla} WHERE ${f.id} > ? ${extra} ORDER BY ${f.id} LIMIT ${FILAS_POR_TABLA}`).bind(Number(marcaId || 0));
  }
  return env.DB.prepare(
    `SELECT * FROM ${f.tabla} WHERE (${f.ts}, ${f.id}) > (?, ?) AND ${f.ts} <= ? ${extra} ORDER BY ${f.ts}, ${f.id} LIMIT ${FILAS_POR_TABLA}`,
  ).bind(marca, marcaId, hasta);
}
const FILAS_POR_TABLA = 40;
const BYTES_POR_LOTE = 50_000; // ≈6 ms de CPU por lote (medido), bajo el límite de 10 ms

function serializar(f: Record<string, unknown>): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(f)) {
    o[k] = v instanceof ArrayBuffer || v instanceof Uint8Array ? { $base64: aBase64(v) } : Array.isArray(v) ? { $base64: aBase64(Uint8Array.from(v as number[])) } : v;
  }
  return o;
}

/**
 * Crea un lote de respaldo incremental cifrado y verificado, si hay cambios.
 * `margenSegundos` deja fuera lo escrito en los últimos segundos (puede estar en curso); el siguiente lote lo incluye.
 */
export async function crearRespaldo(env: Env, margenSegundos = 0) {
  const hasta = new Date(Date.now() - margenSegundos * 1000).toISOString();
  const marcas = new Map(
    (await env.DB.prepare("SELECT tabla, marca, marca_id FROM respaldo_marcas").all<{ tabla: string; marca: string; marca_id: string }>()).results.map((m) => [m.tabla, m]),
  );
  const tablas: Record<string, unknown[]> = {};
  const nuevas = new Map<string, { marca: string; marca_id: string }>();
  let bytes = 0;
  let filas = 0;
  for (const f of FUENTES) {
    if (bytes >= BYTES_POR_LOTE) break;
    const m = marcas.get(f.tabla) ?? { marca: "", marca_id: "" };
    const r = (await consultaNuevas(env, f, m.marca, m.marca_id, hasta).all<Record<string, unknown>>()).results;
    if (!r.length) continue;
    const lista: unknown[] = [];
    for (const fila of r) {
      const o = serializar(fila);
      lista.push(o);
      bytes += JSON.stringify(o).length;
      nuevas.set(f.tabla, { marca: f.ts ? String(fila[f.ts]) : "", marca_id: String(fila[f.id]) });
      if (bytes >= BYTES_POR_LOTE) break;
    }
    tablas[f.tabla] = lista;
    filas += lista.length;
  }
  if (!filas) return null; // nada nuevo

  // El contador de numeración es una sola fila por serie: va completo en cada lote.
  tablas.secuenciales = (await env.DB.prepare("SELECT * FROM secuenciales").all<Record<string, unknown>>()).results.map(serializar);
  const creado = ahoraIso();
  const datos = { formato: "kings-riders-secretaria-ia", version: VERSION_RESPALDO, tipo: "incremental", exportado_en: creado, tablas };
  const cifrado = await cifrarRespaldo(env.RESPALDO_CLAVE ?? "", datos);
  const verificado = (await descifrarRespaldo(env.RESPALDO_CLAVE ?? "", cifrado)) as typeof datos;
  for (const t of Object.keys(tablas)) {
    if (verificado.tablas[t].length !== tablas[t].length) throw new Error(`Verificación del respaldo fallida en ${t}`);
  }
  const id = `respaldo-${creado.replace(/[:.]/g, "-")}`;
  const hash = await sha256Hex(cifrado);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO respaldos (id, creado_en, sha256, bytes, contenido, filas) VALUES (?,?,?,?,?,?)").bind(id, creado, hash, cifrado.length, cifrado, filas),
    ...[...nuevas].map(([tabla, n]) =>
      env.DB.prepare("INSERT INTO respaldo_marcas (tabla, marca, marca_id) VALUES (?,?,?) ON CONFLICT (tabla) DO UPDATE SET marca=excluded.marca, marca_id=excluded.marca_id")
        .bind(tabla, n.marca, n.marca_id)),
  ]);
  // Los lotes no se borran: todos juntos forman el respaldo completo.
  return { id, sha256: hash, bytes: cifrado.length, filas: Object.fromEntries(Object.entries(tablas).map(([t, l]) => [t, l.length])) };
}
