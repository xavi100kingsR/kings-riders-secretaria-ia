/**
 * Custodia de la firma electrónica. Al cargar el .p12 se extraen la clave privada y el certificado, se cifran
 * (AES-256-GCM) con FIRMA_KEK y la contraseña se descarta. FIRMA_KEK es
 * un secreto de Cloudflare que nunca se escribe en el repositorio ni en los registros.
 * Ninguna ruta permite leer o descargar la firma: solo cargarla y usarla para firmar.
 */
import { abrirP12, type Certificado } from "../../../packages/core/src";
import type { Env } from "./env";
import { aBytes, ahoraIso } from "./util";

async function claveMaestra(env: Env): Promise<CryptoKey> {
  if (!env.FIRMA_KEK || env.FIRMA_KEK.length < 32) throw new Error("Falta el secreto FIRMA_KEK (mínimo 32 caracteres).");
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.FIRMA_KEK), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode("kings-riders-firma-v1"), info: new Uint8Array() },
    material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
  );
}

async function cifrar(k: CryptoKey, datos: Uint8Array<ArrayBuffer>, contexto: string): Promise<Uint8Array<ArrayBuffer>> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const c = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(contexto) }, k, datos));
  const out = new Uint8Array(12 + c.length);
  out.set(iv);
  out.set(c, 12);
  return out;
}

async function descifrar(k: CryptoKey, datos: ArrayBuffer | Uint8Array<ArrayBuffer>, contexto: string): Promise<Uint8Array<ArrayBuffer>> {
  const b = datos instanceof Uint8Array ? datos : new Uint8Array(datos);
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: b.slice(0, 12), additionalData: new TextEncoder().encode(contexto) }, k, b.slice(12)));
}

type Material = Omit<Certificado, "pkcs8" | "validoDesde" | "validoHasta"> & { pkcs8: string; validoDesde: string; validoHasta: string };

export async function cargarFirma(env: Env, p12: Uint8Array, contrasena: string) {
  if (env.PERMITIR_CARGA_FIRMA !== "si") throw new Error("La carga de la firma está deshabilitada hasta que Xavier la autorice.");
  const cert = abrirP12(p12, contrasena); // valida contraseña y vigencia antes de guardar
  if (cert.validoHasta < new Date()) throw new Error("El certificado está caducado.");
  const material: Material = {
    ...cert,
    pkcs8: btoa(String.fromCharCode(...cert.pkcs8)),
    validoDesde: cert.validoDesde.toISOString(),
    validoHasta: cert.validoHasta.toISOString(),
  };
  const k = await claveMaestra(env);
  const cifrado = await cifrar(k, new TextEncoder().encode(JSON.stringify(material)), "firma-v1");
  // La contraseña y el .p12 original no se guardan.
  await env.DB.prepare(
    `INSERT INTO firma (id, material_cifrado, titular, valido_hasta, cargado_en) VALUES (1,?,?,?,?)
     ON CONFLICT (id) DO UPDATE SET material_cifrado=excluded.material_cifrado, titular=excluded.titular, valido_hasta=excluded.valido_hasta, cargado_en=excluded.cargado_en`,
  ).bind(cifrado, cert.titular, material.validoHasta, ahoraIso()).run();
  cache = undefined;
  return { titular: cert.titular, validoHasta: material.validoHasta };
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
