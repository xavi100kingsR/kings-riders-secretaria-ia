import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cargarFirma, obtenerCertificado, estadoFirma } from "../workers/aprobacion/src/firma";
import { abrirP12, firmarComprobante, construirFacturaXml } from "../packages/core/src";
import { EMISOR_FICTICIO, FACTURA_FICTICIA } from "./ficticios";

/** D1 mínimo en memoria para la tabla firma. */
function d1Falso() {
  let fila: Record<string, unknown> | null = null;
  return {
    get fila() { return fila; },
    prepare(sql: string) {
      return {
        bind(...v: unknown[]) {
          return {
            async run() { if (sql.includes("INSERT INTO firma")) fila = { material_cifrado: Array.from(v[0] as Uint8Array), titular: v[1], valido_hasta: v[2], cargado_en: v[3] }; return { meta: { changes: 1 } }; },
          };
        },
        async first() { return fila; },
      };
    },
  };
}

/** Lo que hace el navegador de Xavier (cliente/firma-cliente.ts): abre el .p12 localmente y envía solo esto. */
function materialDelNavegador(p12: Uint8Array, clave: string) {
  const c = abrirP12(p12, clave);
  return { ...c, pkcs8: Buffer.from(c.pkcs8).toString("base64"), validoDesde: c.validoDesde.toISOString(), validoHasta: c.validoHasta.toISOString() };
}

describe("custodia de la firma", () => {
  const p12 = new Uint8Array(readFileSync(join(__dirname, ".cert", "heredado.p12")));
  const material = materialDelNavegador(p12, "prueba123");
  const habilitado = () => ({ DB: d1Falso(), FIRMA_KEK: "kek-ficticia-de-prueba-0123456789abcdef", PERMITIR_CARGA_FIRMA: "si" });
  it("no permite cargar la firma mientras esté deshabilitado", async () => {
    const DB = d1Falso();
    await expect(cargarFirma({ DB, FIRMA_KEK: "k".repeat(40) } as never, material)).rejects.toThrow(/deshabilitada/);
    expect(DB.fila).toBeNull();
  });
  it("el material enviado no contiene el .p12 ni la contraseña", () => {
    const json = JSON.stringify(material);
    expect(json).not.toContain("prueba123");
    expect(json).not.toContain(Buffer.from(p12).toString("base64").slice(0, 40));
  });
  it("guarda la clave cifrada y firma después", async () => {
    const env = habilitado();
    const r = await cargarFirma(env as never, material);
    expect(r.titular).toBe("FIRMA FICTICIA KINGS RIDERS");
    const guardado = new TextDecoder("latin1").decode(Uint8Array.from(env.DB.fila!.material_cifrado as number[]));
    expect(guardado).not.toContain("FIRMA FICTICIA");
    const cert = await obtenerCertificado(env as never);
    const { xml } = construirFacturaXml(EMISOR_FICTICIO, FACTURA_FICTICIA, { secuencial: 1, codigoNumerico: "12345678" });
    expect(await firmarComprobante(xml, cert)).toContain("<ds:SignatureValue");
    expect((await estadoFirma(env as never)).cargada).toBe(true);
  });
  it("rechaza una clave privada que no corresponde al certificado", async () => {
    const otra = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-1" }, true, ["sign", "verify"]);
    const pkcs8 = Buffer.from(await crypto.subtle.exportKey("pkcs8", otra.privateKey)).toString("base64");
    const env = habilitado();
    await expect(cargarFirma(env as never, { ...material, pkcs8 })).rejects.toThrow(/no corresponde/);
    expect(env.DB.fila).toBeNull();
  });
  it("rechaza un certificado alterado, caducado o incompleto", async () => {
    await expect(cargarFirma(habilitado() as never, { ...material, certSha1Base64: "AAAA" })).rejects.toThrow(/huella/);
    await expect(cargarFirma(habilitado() as never, { ...material, validoHasta: "2020-01-01T00:00:00Z" })).rejects.toThrow(/caducado/);
    await expect(cargarFirma(habilitado() as never, { ...material, titular: undefined })).rejects.toThrow(/Falta/);
  });
});
