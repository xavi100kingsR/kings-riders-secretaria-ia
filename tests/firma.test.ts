import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cargarFirma, obtenerCertificado, estadoFirma } from "../workers/aprobacion/src/firma";
import { firmarComprobante, construirFacturaXml } from "../packages/core/src";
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

describe("custodia de la firma", () => {
  const p12 = new Uint8Array(readFileSync(join(__dirname, ".cert", "heredado.p12")));
  it("no permite cargar la firma mientras esté deshabilitado", async () => {
    const DB = d1Falso();
    await expect(cargarFirma({ DB, FIRMA_KEK: "k".repeat(40) } as never, p12, "prueba123")).rejects.toThrow(/deshabilitada/);
    expect(DB.fila).toBeNull();
  });
  it("guarda la clave cifrada, descarta la contraseña y firma después", async () => {
    const DB = d1Falso();
    const env = { DB, FIRMA_KEK: "kek-ficticia-de-prueba-0123456789abcdef", PERMITIR_CARGA_FIRMA: "si" } as never;
    const r = await cargarFirma(env, p12, "prueba123");
    expect(r.titular).toBe("FIRMA FICTICIA KINGS RIDERS");
    const guardado = new TextDecoder("latin1").decode(Uint8Array.from(DB.fila!.material_cifrado as number[]));
    expect(guardado).not.toContain("prueba123");
    expect(guardado).not.toContain("FIRMA FICTICIA");
    const cert = await obtenerCertificado(env);
    const { xml } = construirFacturaXml(EMISOR_FICTICIO, FACTURA_FICTICIA, { secuencial: 1, codigoNumerico: "12345678" });
    expect(await firmarComprobante(xml, cert)).toContain("<ds:SignatureValue");
    expect((await estadoFirma(env)).cargada).toBe(true);
  });
});
