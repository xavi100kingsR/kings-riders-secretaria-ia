/** Simulador LOCAL de los servicios web del SRI (solo para pruebas automáticas; nunca se despliega). */
const recibidos = new Map<string, string>();
let fallarProximaRecepcion = false;
let devolverProxima = false;

function claveDe(xml: string) {
  return /<claveAcceso>(\d{49})<\/claveAcceso>/.exec(xml)?.[1];
}

export default {
  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/control/fallar") { fallarProximaRecepcion = true; return new Response("ok"); }
    if (url.pathname === "/control/devolver") { devolverProxima = true; return new Response("ok"); }
    if (url.pathname === "/control/recibidos") return Response.json([...recibidos.keys()]);
    const cuerpo = await req.text();
    if (url.pathname.endsWith("/RecepcionComprobantesOffline")) {
      const b64 = /<xml>([\s\S]*?)<\/xml>/.exec(cuerpo)?.[1] ?? "";
      const xml = new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
      const clave = claveDe(xml)!;
      if (fallarProximaRecepcion) {
        // Simula un corte de red DESPUÉS de que el SRI recibió el comprobante.
        fallarProximaRecepcion = false;
        recibidos.set(clave, xml);
        return new Response("Gateway Timeout", { status: 504 });
      }
      if (recibidos.has(clave)) {
        return new Response(`<soap:Envelope><soap:Body><ns2:validarComprobanteResponse><RespuestaRecepcionComprobante><estado>DEVUELTA</estado><comprobantes><comprobante><claveAcceso>${clave}</claveAcceso><mensajes><mensaje><identificador>43</identificador><mensaje>CLAVE ACCESO REGISTRADA</mensaje><tipo>ERROR</tipo></mensaje></mensajes></comprobante></comprobantes></RespuestaRecepcionComprobante></ns2:validarComprobanteResponse></soap:Body></soap:Envelope>`);
      }
      const valido = xml.includes("<ds:SignatureValue") && /<ambiente>[12]<\/ambiente>/.test(xml);
      if (!valido) {
        return new Response(`<soap:Envelope><RespuestaRecepcionComprobante><estado>DEVUELTA</estado><comprobantes><comprobante><mensajes><mensaje><identificador>39</identificador><mensaje>FIRMA INVALIDA</mensaje><tipo>ERROR</tipo></mensaje></mensajes></comprobante></comprobantes></RespuestaRecepcionComprobante></soap:Envelope>`);
      }
      if (devolverProxima) {
        // Simula un rechazo de UNA factura (el SRI no la registra; se puede reenviar después).
        devolverProxima = false;
        return new Response(`<soap:Envelope><soap:Body><ns2:validarComprobanteResponse><RespuestaRecepcionComprobante><estado>DEVUELTA</estado><comprobantes><comprobante><claveAcceso>${clave}</claveAcceso><mensajes><mensaje><identificador>65</identificador><mensaje>FECHA EMISION EXTEMPORANEA</mensaje><tipo>ERROR</tipo></mensaje></mensajes></comprobante></comprobantes></RespuestaRecepcionComprobante></ns2:validarComprobanteResponse></soap:Body></soap:Envelope>`);
      }
      recibidos.set(clave, xml);
      return new Response(`<soap:Envelope><soap:Body><ns2:validarComprobanteResponse><RespuestaRecepcionComprobante><estado>RECIBIDA</estado><comprobantes/></RespuestaRecepcionComprobante></ns2:validarComprobanteResponse></soap:Body></soap:Envelope>`);
    }
    if (url.pathname.endsWith("/AutorizacionComprobantesOffline")) {
      const clave = /<claveAccesoComprobante>(\d+)<\/claveAccesoComprobante>/.exec(cuerpo)?.[1] ?? "";
      const xml = recibidos.get(clave);
      if (!xml) return new Response(`<soap:Envelope><RespuestaAutorizacionComprobante><claveAccesoConsultada>${clave}</claveAccesoConsultada><numeroComprobantes>0</numeroComprobantes><autorizaciones></autorizaciones></RespuestaAutorizacionComprobante></soap:Envelope>`);
      return new Response(`<soap:Envelope><soap:Body><ns2:autorizacionComprobanteResponse><RespuestaAutorizacionComprobante><claveAccesoConsultada>${clave}</claveAccesoConsultada><numeroComprobantes>1</numeroComprobantes><autorizaciones><autorizacion><estado>AUTORIZADO</estado><numeroAutorizacion>${clave}</numeroAutorizacion><fechaAutorizacion>2026-12-11T10:00:00-05:00</fechaAutorizacion><ambiente>${xml.includes("<ambiente>2</ambiente>") ? "PRODUCCIÓN" : "PRUEBAS"}</ambiente><comprobante><![CDATA[${xml}]]></comprobante><mensajes/></autorizacion></autorizaciones></RespuestaAutorizacionComprobante></ns2:autorizacionComprobanteResponse></soap:Body></soap:Envelope>`);
    }
    return new Response("simulador SRI", { status: 404 });
  },
};
