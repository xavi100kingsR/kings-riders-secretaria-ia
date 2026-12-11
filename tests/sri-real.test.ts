/**
 * Conectividad con el ambiente de PRUEBAS real del SRI (celcer). Solo corre con SRI_REAL=1.
 * Usa datos y certificado FICTICIOS: el SRI debe devolver el comprobante (RUC/firma no válidos). No crea nada real.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { abrirP12, construirFacturaXml, firmarComprobante, enviarComprobante, consultarAutorizacion, SRI_PRUEBAS } from "../packages/core/src";
import { EMISOR_FICTICIO, FACTURA_FICTICIA } from "./ficticios";

describe.runIf(process.env.SRI_REAL === "1")("SRI pruebas (celcer)", () => {
  it("publica los WSDL", async () => {
    for (const s of ["RecepcionComprobantesOffline", "AutorizacionComprobantesOffline"]) {
      const r = await fetch(`${SRI_PRUEBAS}/${s}?wsdl`);
      const t = await r.text();
      console.log(s, r.status, t.length);
      expect(t).toContain("definitions");
    }
  }, 60000);
  it("recibe y responde un comprobante ficticio", async () => {
    const cert = abrirP12(new Uint8Array(readFileSync(join(__dirname, ".cert", "heredado.p12"))), "prueba123");
    const { xml, claveAcceso } = construirFacturaXml(EMISOR_FICTICIO, FACTURA_FICTICIA, { secuencial: Math.floor(Math.random() * 1e6) + 1, codigoNumerico: "12345678" });
    const r = await enviarComprobante(await firmarComprobante(xml, cert), { timeoutMs: 45000 });
    console.log("Recepción:", JSON.stringify(r, null, 1));
    const a = await consultarAutorizacion(claveAcceso, { timeoutMs: 45000 });
    console.log("Autorización:", JSON.stringify(a, null, 1).slice(0, 1500));
    expect(["RECIBIDA", "DEVUELTA"]).toContain(r.estado);
  }, 120000);
});
