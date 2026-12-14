/**
 * Custodia de la firma electrónica. El .p12 se abre en el navegador de Xavier (cliente/firma-cliente.ts); aquí solo
 * llegan la clave privada y el certificado, que se verifican y se cifran (AES-256-GCM) con FIRMA_KEK. FIRMA_KEK es
 * un secreto de Cloudflare que nunca se escribe en el repositorio ni en los registros.
 * Ninguna ruta permite leer o descargar la firma: solo cargarla y usarla para firmar.
 */
import { abrirP12, type Certificado } from "../../../packages/core/src";
import type { Env } from "./env";
import { aBytes, ahoraIso } from "./util";

export async function claveMaestra(env: Env): Promise<CryptoKey> {
  if (!env.FIRMA_KEK || env.FIRMA_KEK.length < 32) throw new Error("Falta el secreto FIRMA_KEK (mínimo 32 caracteres).");
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.FIRMA_KEK), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode("kings-riders-firma-v1"), info: new Uint8Array() },
    material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
  );
}

export async function cifrar(k: CryptoKey, datos: Uint8Array<ArrayBuffer>, contexto: string): Promise<Uint8Array<ArrayBuffer>> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const c = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(contexto) }, k, datos));
  const out = new Uint8Array(12 + c.length);
  out.set(iv);
  out.set(c, 12);
  return out;
}

export async function descifrar(k: CryptoKey, datos: ArrayBuffer | Uint8Array<ArrayBuffer>, contexto: string): Promise<Uint8Array<ArrayBuffer>> {
  const b = datos instanceof Uint8Array ? datos : new Uint8Array(datos);
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: b.slice(0, 12), additionalData: new TextEncoder().encode(contexto) }, k, b.slice(12)));
}

type Material = Omit<Certificado, "pkcs8" | "validoDesde" | "validoHasta"> & { pkcs8: string; validoDesde: string; validoHasta: string };

function deBase64(s: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

function contiene(grande: Uint8Array, aguja: Uint8Array): boolean {
  outer: for (let i = 0; i <= grande.length - aguja.length; i++) {
    for (let j = 0; j < aguja.length; j++) if (grande[i + j] !== aguja[j]) continue outer;
    return true;
  }
  return false;
}

const b64url = (s: string) => s.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/**
 * Guarda la firma que el navegador de Xavier abrió localmente (el .p12 y su contraseña nunca llegan aquí).
 * Solo usa operaciones nativas de WebCrypto (≈1 ms de CPU), compatible con el plan gratuito.
 * Verifica que la clave privada firme y que corresponda al certificado antes de cifrarla y guardarla.
 */
export async function cargarFirma(env: Env, entrada: unknown) {
  if (env.PERMITIR_CARGA_FIRMA !== "si") throw new Error("La carga de la firma está deshabilitada hasta que Xavier la autorice.");
  const m = entrada as Partial<Material>;
  const campos = ["pkcs8", "certDerBase64", "certSha1Base64", "issuerName", "serialDecimal", "modulusBase64", "exponentBase64", "titular", "validoDesde", "validoHasta"] as const;
  for (const c of campos) if (typeof m[c] !== "string" || !m[c]) throw new Error(`Falta el dato ${c} de la firma.`);
  const material = Object.fromEntries(campos.map((c) => [c, m[c]])) as Material;
  if (!/^\d+$/.test(material.serialDecimal)) throw new Error("Número de serie inválido.");
  const hasta = new Date(material.validoHasta);
  if (isNaN(hasta.getTime()) || hasta < new Date()) throw new Error("El certificado está caducado.");

  const certDer = deBase64(material.certDerBase64);
  const sha1 = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-1", certDer))));
  if (sha1 !== material.certSha1Base64) throw new Error("La huella del certificado no coincide.");
  if (!contiene(certDer, deBase64(material.modulusBase64))) throw new Error("La clave pública no pertenece al certificado.");
  // La clave privada debe firmar y su firma debe verificarse con la clave pública del certificado.
  const privada = await crypto.subtle.importKey("pkcs8", deBase64(material.pkcs8), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-1" }, false, ["sign"]);
  const publica = await crypto.subtle.importKey("jwk", { kty: "RSA", n: b64url(material.modulusBase64), e: b64url(material.exponentBase64), ext: true }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-1" }, false, ["verify"]);
  const prueba = crypto.getRandomValues(new Uint8Array(32));
  if (!(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", publica, await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privada, prueba), prueba))) {
    throw new Error("La clave privada no corresponde al certificado.");
  }

  const k = await claveMaestra(env);
  const cifrado = await cifrar(k, new TextEncoder().encode(JSON.stringify(material)), "firma-v1");
  await env.DB.prepare(
    `INSERT INTO firma (id, material_cifrado, titular, valido_hasta, cargado_en) VALUES (1,?,?,?,?)
     ON CONFLICT (id) DO UPDATE SET material_cifrado=excluded.material_cifrado, titular=excluded.titular, valido_hasta=excluded.valido_hasta, cargado_en=excluded.cargado_en`,
  ).bind(cifrado, material.titular, material.validoHasta, ahoraIso()).run();
  cache = undefined;
  return { titular: material.titular, validoHasta: material.validoHasta };
}

let cache: { cert: Certificado; en: number } | undefined;

export async function obtenerCertificado(env: Env): Promise<Certificado> {
  if (cache && Date.now() - cache.en < 10 * 60_000) return cache.cert;
  let cert: Certificado;
  if (env.ENTORNO === "local" && env.FIRMA_P12_B64_LOCAL && env.FIRMA_P12_CLAVE_LOCAL) {
    cert = abrirP12(Uint8Array.from(atob(env.FIRMA_P12_B64_LOCAL), (c) => c.charCodeAt(0)), env.FIRMA_P12_CLAVE_LOCAL);
  } else {
    const fila = await env.DB.prepare("SELECT material_cifrado FROM firma WHERE id = 1").first<{ material_cifrado: unknown }>();
    if (!fila) throw new Error("No hay firma electrónica cargada.");
    const k = await claveMaestra(env);
    const m = JSON.parse(new TextDecoder().decode(await descifrar(k, aBytes(fila.material_cifrado), "firma-v1"))) as Material;
    cert = { ...m, pkcs8: Uint8Array.from(atob(m.pkcs8), (c) => c.charCodeAt(0)), validoDesde: new Date(m.validoDesde), validoHasta: new Date(m.validoHasta) };
  }
  cache = { cert, en: Date.now() };
  return cert;
}

export async function estadoFirma(env: Env) {
  if (env.ENTORNO === "local" && env.FIRMA_P12_B64_LOCAL) return { cargada: true, titular: "CERTIFICADO FICTICIO (local)", validoHasta: null };
  const f = await env.DB.prepare("SELECT titular, valido_hasta, cargado_en FROM firma WHERE id = 1").first<{ titular: string; valido_hasta: string; cargado_en: string }>();
  return f ? { cargada: true, titular: f.titular, validoHasta: f.valido_hasta } : { cargada: false, titular: null, validoHasta: null };
}
