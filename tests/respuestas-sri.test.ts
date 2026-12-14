/** Respuestas copiadas literalmente del ambiente de PRUEBAS real del SRI (celcer, 11/12/2026), con datos ficticios. */
import { describe, it, expect } from "vitest";
import { AMBIENTE, enviarComprobante, consultarAutorizacion } from "../packages/core/src";

const RECEPCION_RUC_INEXISTENTE =
  `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><ns2:validarComprobanteResponse xmlns:ns2="http://ec.gob.sri.ws.recepcion"><RespuestaRecepcionComprobante><estado>DEVUELTA</estado><comprobantes><comprobante><claveAcceso>N/A</claveAcceso><mensajes><mensaje><identificador>35</identificador><mensaje>ARCHIVO NO CUMPLE ESTRUCTURA XML</mensaje><informacionAdicional>No existe un contribuyente registrado con el RUC 0999999999001</informacionAdicional><tipo>ERROR</tipo></mensaje></mensajes></comprobante></comprobantes></RespuestaRecepcionComprobante></ns2:validarComprobanteResponse></soap:Body></soap:Envelope>`;

const fake = (cuerpo: string) => (async () => new Response(cuerpo, { status: 200 })) as unknown as typeof fetch;

describe("respuestas reales del SRI de pruebas", () => {
  it("lee el mensaje anidado de una recepción DEVUELTA", async () => {
    const r = await enviarComprobante(`<factura><ambiente>${AMBIENTE}</ambiente></factura>`, { fetcher: fake(RECEPCION_RUC_INEXISTENTE) });
    expect(r.estado).toBe("DEVUELTA");
    expect(r.mensajes).toEqual([
      { identificador: "35", mensaje: "ARCHIVO NO CUMPLE ESTRUCTURA XML", informacionAdicional: "No existe un contribuyente registrado con el RUC 0999999999001", tipo: "ERROR" },
    ]);
    if (r.estado === "DEVUELTA") expect(r.claveYaRegistrada).toBe(false);
  });
  it("lee varios mensajes y detecta la clave ya registrada", async () => {
    const dos = RECEPCION_RUC_INEXISTENTE.replace("</mensajes>", "<mensaje><identificador>43</identificador><mensaje>CLAVE ACCESO REGISTRADA</mensaje><tipo>ERROR</tipo></mensaje></mensajes>");
    const r = await enviarComprobante(`<factura><ambiente>${AMBIENTE}</ambiente></factura>`, { fetcher: fake(dos) });
    expect(r.mensajes.map((m) => [m.identificador, m.mensaje, m.tipo])).toEqual([["35", "ARCHIVO NO CUMPLE ESTRUCTURA XML", "ERROR"], ["43", "CLAVE ACCESO REGISTRADA", "ERROR"]]);
    if (r.estado === "DEVUELTA") expect(r.claveYaRegistrada).toBe(true);
  });
});

const AUTORIZACION_SIN_COMPROBANTES = `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><ns2:autorizacionComprobanteResponse xmlns:ns2="http://ec.gob.sri.ws.autorizacion"><RespuestaAutorizacionComprobante><claveAccesoConsultada>1112202601099999999900110011010007770021234567814</claveAccesoConsultada><numeroComprobantes>0</numeroComprobantes><autorizaciones/></RespuestaAutorizacionComprobante></ns2:autorizacionComprobanteResponse></soap:Body></soap:Envelope>`;
const AUTORIZACION_RECHAZADA = `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><ns2:autorizacionComprobanteResponse xmlns:ns2="http://ec.gob.sri.ws.autorizacion"><RespuestaAutorizacionComprobante><claveAccesoConsultada>123</claveAccesoConsultada><autorizaciones><autorizacion><estado>RECHAZADA</estado><mensajes><mensaje><identificador>80</identificador><mensaje>ERROR EN LA ESTRUCTURA DE LA CLAVE DE ACCESO</mensaje><informacionAdicional>Error al consultar la clave acceso. Error longitud clave acceso no valida.</informacionAdicional></mensaje></mensajes></autorizacion></autorizaciones></RespuestaAutorizacionComprobante></ns2:autorizacionComprobanteResponse></soap:Body></soap:Envelope>`;

describe("autorización: respuestas reales", () => {
  it("clave desconocida: SIN RESPUESTA (se puede reenviar el mismo XML)", async () => {
    expect((await consultarAutorizacion("1112202601099999999900110011010007770021234567814", { fetcher: fake(AUTORIZACION_SIN_COMPROBANTES) })).estado).toBe("SIN RESPUESTA");
  });
  it("consulta RECHAZADA: error visible, nunca 'en procesamiento'", async () => {
    await expect(consultarAutorizacion("123", { fetcher: fake(AUTORIZACION_RECHAZADA) })).rejects.toThrow(/80 ERROR EN LA ESTRUCTURA DE LA CLAVE/);
  });
});
