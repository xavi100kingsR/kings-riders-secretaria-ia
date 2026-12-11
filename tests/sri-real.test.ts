/**
 * Pruebas REALES contra el ambiente de PRUEBAS del SRI (celcer). Solo corren con SRI_REAL=1.
 * Datos y certificado FICTICIOS (RUC 0999999999001 inexistente): el SRI debe DEVOLVER el comprobante.
 * No crea nada real ni tiene validez tributaria. Resultado observado el 11/12/2026: docs/PRUEBAS-SRI-REAL.md.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { abrirP12, claveValida, construirFacturaXml, firmarComprobante, enviarComprobante, consultarAutorizacion, SRI_PRUEBAS } from "../packages/core/src";
import { EMISOR_FICTICIO, FACTURA_FICTICIA } from "./ficticios";

describe.runIf(process.env.SRI_REAL === "1")("SRI pruebas (celcer) — REAL", () => {
  it("publica los WSDL con los puertos esperados", async () => {
    for (const s of ["RecepcionComprobantesOffline", "AutorizacionComprobantesOffline"]) {
      const t0 = Date.now();
      const r = await fetch(`${SRI_PRUEBAS}/${s}?wsdl`);
      const t = await r.text();
      console.log(s, r.status, t.length, "bytes", Date.now() - t0, "ms");
      expect(r.status).toBe(200);
      expect(t).toContain(`soap:address location="${SRI_PRUEBAS}/${s}"`);
    }
  }, 60000);

  it("recepción: recibe el comprobante firmado y lo DEVUELVE por RUC inexistente", async () => {
    const cert = abrirP12(new Uint8Array(readFileSync(join(__dirname, ".cert", "heredado.p12"))), "prueba123");
    const { xml, claveAcceso } = construirFacturaXml(EMISOR_FICTICIO, FACTURA_FICTICIA, { secuencial: Math.floor(Math.random() * 1e6) + 1, codigoNumerico: "12345678" });
    expect(claveValida(claveAcceso)).toBe(true);
    const r = await enviarComprobante(await firmarComprobante(xml, cert), { timeoutMs: 45000 });
    console.log("Recepción:", JSON.stringify(r));
    expect(r.estado).toBe("DEVUELTA");
    expect(r.mensajes[0]).toMatchObject({ identificador: "35", tipo: "ERROR" });
    expect(r.mensajes[0].informacionAdicional).toContain("RUC 0999999999001");

    const a = await consultarAutorizacion(claveAcceso, { timeoutMs: 45000 });
    console.log("Autorización:", JSON.stringify(a));
    expect(a.estado).toBe("SIN RESPUESTA");
  }, 120000);

  it("autorización: una consulta mal formada se informa como error (código 80)", async () => {
    await expect(consultarAutorizacion("123", { timeoutMs: 45000 })).rejects.toThrow(/80/);
  }, 60000);
});
