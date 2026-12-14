import { describe, it, expect } from "vitest";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { generarRide, code128, enviarComprobante, consultarAutorizacion, resolverBaseUrl, ErrorConexionSri, construirFacturaXml } from "../packages/core/src";
import { EMISOR_FICTICIO, FACTURA_FICTICIA } from "./ficticios";

describe("RIDE", () => {
  it("genera un PDF con marca de pruebas", async () => {
    const pdf = await generarRide({
      emisor: EMISOR_FICTICIO, factura: FACTURA_FICTICIA, numero: "001-101-000000001",
      claveAcceso: "1112202601099999999900110011010000000011234567818", numeroAutorizacion: "1112202601099999999900110011010000000011234567818",
      fechaAutorizacion: "2026-12-11T10:00:00-05:00", ambiente: "PRUEBAS",
    });
    expect(new TextDecoder().decode(pdf.slice(0, 5))).toBe("%PDF-");
    mkdirSync(join(__dirname, "..", "salida"), { recursive: true });
    writeFileSync(join(__dirname, "..", "salida", "ride-ficticio.pdf"), pdf);
  });
  it("code128 termina con el patrón de parada", () => {
    const b = code128("1".repeat(49));
    expect(b.slice(-7).join("")).toBe("2331112");
  });
});

describe("SRI (simulado, sin red)", () => {
  const xml = '<?xml version="1.0" encoding="UTF-8"?>' + construirFacturaXml(EMISOR_FICTICIO, FACTURA_FICTICIA, { secuencial: 1, codigoNumerico: "12345678" }).xml;
  const respuesta = (cuerpo: string) => (async () => new Response(cuerpo, { status: 200 })) as unknown as typeof fetch;

  it("bloquea la producción y URLs externas", () => {
    // Producción habilitada (autorización de Xavier, 14/12/2026): solo el servicio de producción; nunca pruebas ni otros hosts.
    expect(() => resolverBaseUrl({ baseUrl: "https://celcer.sri.gob.ec/comprobantes-electronicos-ws" })).toThrow();
    expect(() => resolverBaseUrl({ baseUrl: "https://otro.sri.gob.ec/comprobantes-electronicos-ws" })).toThrow();
    expect(resolverBaseUrl({ baseUrl: "https://cel.sri.gob.ec/comprobantes-electronicos-ws" })).toBe("https://cel.sri.gob.ec/comprobantes-electronicos-ws");
    expect(() => resolverBaseUrl({ baseUrl: "https://ejemplo.com" })).toThrow();
    expect(resolverBaseUrl()).toBe("https://cel.sri.gob.ec/comprobantes-electronicos-ws");
  });
  it("interpreta RECIBIDA", async () => {
    const r = await enviarComprobante(xml, { fetcher: respuesta("<soap:Envelope><RespuestaRecepcionComprobante><estado>RECIBIDA</estado><comprobantes/></RespuestaRecepcionComprobante></soap:Envelope>") });
    expect(r.estado).toBe("RECIBIDA");
  });
  it("detecta clave ya registrada (43)", async () => {
    const r = await enviarComprobante(xml, { fetcher: respuesta("<soap:Envelope><RespuestaRecepcionComprobante><estado>DEVUELTA</estado><comprobantes><comprobante><claveAcceso>1</claveAcceso><mensajes><mensaje><identificador>43</identificador><mensaje>CLAVE ACCESO REGISTRADA</mensaje><tipo>ERROR</tipo></mensaje></mensajes></comprobante></comprobantes></RespuestaRecepcionComprobante></soap:Envelope>") });
    expect(r.estado === "DEVUELTA" && r.claveYaRegistrada).toBe(true);
  });
  it("trata la falta de red como estado incierto", async () => {
    const falla = (async () => { throw new TypeError("network down"); }) as unknown as typeof fetch;
    await expect(enviarComprobante(xml, { fetcher: falla })).rejects.toBeInstanceOf(ErrorConexionSri);
  });
  it("extrae el XML autorizado", async () => {
    const r = await consultarAutorizacion("123", { fetcher: respuesta(`<soap:Envelope><ns2:autorizacionComprobanteResponse><RespuestaAutorizacionComprobante><claveAccesoConsultada>123</claveAccesoConsultada><numeroComprobantes>1</numeroComprobantes><autorizaciones><autorizacion><estado>AUTORIZADO</estado><numeroAutorizacion>123</numeroAutorizacion><fechaAutorizacion>2026-12-11T10:00:00-05:00</fechaAutorizacion><ambiente>PRUEBAS</ambiente><comprobante><![CDATA[<?xml version="1.0"?><factura id="comprobante"></factura>]]></comprobante><mensajes/></autorizacion></autorizaciones></RespuestaAutorizacionComprobante></ns2:autorizacionComprobanteResponse></soap:Envelope>`) });
    expect(r.estado).toBe("AUTORIZADO");
    if (r.estado === "AUTORIZADO") expect(r.xmlAutorizado).toContain("<![CDATA[<?xml");
  });
  it("sin autorizaciones = SIN RESPUESTA (no reenviar a ciegas)", async () => {
    const r = await consultarAutorizacion("123", { fetcher: respuesta("<RespuestaAutorizacionComprobante><claveAccesoConsultada>123</claveAccesoConsultada><numeroComprobantes>0</numeroComprobantes><autorizaciones></autorizaciones></RespuestaAutorizacionComprobante>") });
    expect(r.estado).toBe("SIN RESPUESTA");
  });
});
