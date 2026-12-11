/** D1 devuelve los BLOB como arreglo de números; esto los normaliza a bytes. */
export function aBytes(v: unknown): Uint8Array<ArrayBuffer> {
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  if (v instanceof Uint8Array) return new Uint8Array(v);
  if (Array.isArray(v)) return Uint8Array.from(v as number[]);
  throw new Error("Contenido binario inesperado");
}

export function ahoraIso(): string {
  return new Date().toISOString();
}

/** dd/mm/aaaa en hora de Ecuador (UTC-05:00, sin horario de verano). */
export function fechaEcuador(d = new Date()): string {
  const l = new Date(d.getTime() - 5 * 3600_000);
  return `${String(l.getUTCDate()).padStart(2, "0")}/${String(l.getUTCMonth() + 1).padStart(2, "0")}/${l.getUTCFullYear()}`;
}

/** Fin del día de Ecuador para una fecha dd/mm/aaaa, en ISO UTC. */
export function finDelDiaEcuador(fecha: string): Date {
  const [dd, mm, aaaa] = fecha.split("/").map(Number);
  return new Date(Date.UTC(aaaa, mm - 1, dd, 23 + 5, 59, 59));
}

export function horaLegible(iso: string): string {
  const l = new Date(new Date(iso).getTime() - 5 * 3600_000);
  return `${String(l.getUTCDate()).padStart(2, "0")}/${String(l.getUTCMonth() + 1).padStart(2, "0")}/${l.getUTCFullYear()} ${String(l.getUTCHours()).padStart(2, "0")}:${String(l.getUTCMinutes()).padStart(2, "0")}`;
}

export function hex(buf: ArrayBuffer | Uint8Array): string {
  return [...(buf instanceof Uint8Array ? buf : new Uint8Array(buf))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  return hex(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
}

export function aleatorioBase64Url(n = 32): string {
  const b = crypto.getRandomValues(new Uint8Array(n));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function nuevoId(): string {
  const fecha = fechaEcuador().split("/").reverse().join("");
  return `FAC-${fecha}-${aleatorioBase64Url(6).replace(/[-_]/g, "x").toUpperCase()}`;
}

/** Comparación en tiempo constante. */
export function iguales(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

/** JSON con claves ordenadas: base del hash de versión. */
export function jsonCanonico(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(jsonCanonico).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v as object).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${jsonCanonico((v as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
}

export function escaparHtml(s: unknown): string {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
