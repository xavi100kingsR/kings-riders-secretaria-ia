/**
 * Cliente de los servicios web offline del SRI (recepción y autorización).
 * Usa SOLO el servicio del ambiente activo (AMBIENTE): nunca se mezclan pruebas y producción.
 */
import { desescapar, etiqueta, etiquetas } from "./xml";
import { AMBIENTE } from "./factura";

export const SRI_PRUEBAS = "https://celcer.sri.gob.ec/comprobantes-electronicos-ws";
export const SRI_PRODUCCION = "https://cel.sri.gob.ec/comprobantes-electronicos-ws";
/** Servicio del ambiente activo. */
export const SRI_ACTIVO = AMBIENTE === "2" ? SRI_PRODUCCION : SRI_PRUEBAS;

export interface MensajeSri {
  identificador: string;
  mensaje: string;
  informacionAdicional?: string;
  tipo: string;
}

/** `respuesta`: SOAP original devuelto por el SRI, sin modificar (evidencia). */
export type ResultadoRecepcion = { respuesta: string } & (
  | { estado: "RECIBIDA"; mensajes: MensajeSri[] }
  | { estado: "DEVUELTA"; mensajes: MensajeSri[]; claveYaRegistrada: boolean; enProcesamiento: boolean });

export type ResultadoAutorizacion = { respuesta: string } & (
  | { estado: "AUTORIZADO"; numeroAutorizacion: string; fechaAutorizacion: string; ambiente: string; comprobante: string; xmlAutorizado: string; mensajes: MensajeSri[] }
  | { estado: "NO AUTORIZADO"; fechaAutorizacion?: string; mensajes: MensajeSri[] }
  | { estado: "EN PROCESAMIENTO" | "SIN RESPUESTA"; mensajes: MensajeSri[] });

/** Error de red o respuesta ilegible: el estado del comprobante queda INCIERTO y se debe consultar antes de reenviar. */
export class ErrorConexionSri extends Error {}

export function resolverBaseUrl(opciones?: { baseUrl?: string; entorno?: string }): string {
  const url = opciones?.baseUrl;
  if (!url) return SRI_ACTIVO;
  const host = new URL(url).hostname;
  if (host.endsWith("sri.gob.ec")) {
    if (url.replace(/\/$/, "") !== SRI_ACTIVO) throw new Error(`Solo se permite el servicio del ambiente activo del SRI (${SRI_ACTIVO}).`);
    return SRI_ACTIVO;
  }
  if (opciones?.entorno !== "local" || !["localhost", "127.0.0.1"].includes(host)) {
    throw new Error("Solo se permite cambiar la URL del SRI hacia un simulador local.");
  }
  return url.replace(/\/$/, "");
}

function mensajes(xml: string): MensajeSri[] {
  // El SRI anida <mensaje> (texto) dentro de <mensaje> (bloque): se separa por <identificador>.
  const trozos = xml.split(/<(?:[A-Za-z0-9_]+:)?identificador>/).slice(1);
  return trozos.map((t) => {
    const campo = (n: string) => new RegExp(`<(?:[A-Za-z0-9_]+:)?${n}>([^<]*)</(?:[A-Za-z0-9_]+:)?${n}>`).exec(t)?.[1];
    const info = campo("informacionAdicional");
    return {
      identificador: (/^([^<]*)</.exec(t)?.[1] ?? "").trim(),
      mensaje: desescapar(campo("mensaje") ?? ""),
      informacionAdicional: info !== undefined ? desescapar(info) : undefined,
      tipo: campo("tipo") ?? "",
    };
  });
}

async function soap(url: string, cuerpo: string, fetcher: typeof fetch, timeoutMs: number): Promise<string> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetcher(url, {
      method: "POST",
      headers: { "Content-Type": "text/xml; charset=utf-8", SOAPAction: "" },
      body: cuerpo,
      signal: ctrl.signal,
    });
    const texto = await r.text();
    if (!r.ok && !texto.includes("Envelope")) throw new ErrorConexionSri(`SRI respondió HTTP ${r.status}`);
    return texto;
  } catch (e) {
    if (e instanceof ErrorConexionSri) throw e;
    throw new ErrorConexionSri(`Sin conexión con el SRI: ${(e as Error).message}`);
  } finally {
    clearTimeout(t);
  }
}

function base64Utf8(s: string): string {
  const b = new TextEncoder().encode(s);
  let bin = "";
  for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(bin);
}

export interface OpcionesSri {
  baseUrl?: string;
  entorno?: string;
  fetcher?: typeof fetch;
  timeoutMs?: number;
}

export async function enviarComprobante(xmlFirmado: string, o: OpcionesSri = {}): Promise<ResultadoRecepcion> {
  const base = resolverBaseUrl(o);
  if (!xmlFirmado.includes(`<ambiente>${AMBIENTE}</ambiente>`)) throw new Error("El comprobante no corresponde al ambiente activo del SRI.");
  const cuerpo =
    `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ec="http://ec.gob.sri.ws.recepcion">` +
    `<soapenv:Header/><soapenv:Body><ec:validarComprobante><xml>${base64Utf8(xmlFirmado)}</xml></ec:validarComprobante></soapenv:Body></soapenv:Envelope>`;
  const resp = await soap(`${base}/RecepcionComprobantesOffline`, cuerpo, o.fetcher ?? fetch, o.timeoutMs ?? 20000);
  const estado = etiqueta(resp, "estado");
  const msgs = mensajes(resp);
  if (estado === "RECIBIDA") return { estado, mensajes: msgs, respuesta: resp };
  if (estado === "DEVUELTA") {
    return {
      estado,
      mensajes: msgs,
      claveYaRegistrada: msgs.some((m) => m.identificador === "43"),
      enProcesamiento: msgs.some((m) => m.identificador === "70"),
      respuesta: resp,
    };
  }
  throw new ErrorConexionSri("Respuesta de recepción ilegible.");
}

export async function consultarAutorizacion(claveAcceso: string, o: OpcionesSri = {}): Promise<ResultadoAutorizacion> {
  const base = resolverBaseUrl(o);
  const cuerpo =
    `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ec="http://ec.gob.sri.ws.autorizacion">` +
    `<soapenv:Header/><soapenv:Body><ec:autorizacionComprobante><claveAccesoComprobante>${claveAcceso}</claveAccesoComprobante>` +
    `</ec:autorizacionComprobante></soapenv:Body></soapenv:Envelope>`;
  const resp = await soap(`${base}/AutorizacionComprobantesOffline`, cuerpo, o.fetcher ?? fetch, o.timeoutMs ?? 20000);
  if (!resp.includes("RespuestaAutorizacionComprobante")) throw new ErrorConexionSri("Respuesta de autorización ilegible.");
  const autorizaciones = etiquetas(resp, "autorizacion");
  if (!autorizaciones.length) return { estado: "SIN RESPUESTA", mensajes: [], respuesta: resp };
  // Si hay varias, prevalece una AUTORIZADO.
  const a = autorizaciones.find((x) => etiqueta(x, "estado") === "AUTORIZADO") ?? autorizaciones[0];
  const estado = etiqueta(a, "estado") ?? "";
  const msgs = mensajes(a);
  if (estado === "AUTORIZADO") {
    let comprobante = etiqueta(a, "comprobante") ?? "";
    const cdata = /^\s*<!\[CDATA\[([\s\S]*)\]\]>\s*$/.exec(comprobante);
    comprobante = cdata ? cdata[1] : desescapar(comprobante);
    const numeroAutorizacion = etiqueta(a, "numeroAutorizacion") ?? claveAcceso;
    const fechaAutorizacion = etiqueta(a, "fechaAutorizacion") ?? "";
    const ambiente = etiqueta(a, "ambiente") ?? "";
    const xmlAutorizado =
      `<?xml version="1.0" encoding="UTF-8"?><autorizacion><estado>AUTORIZADO</estado>` +
      `<numeroAutorizacion>${numeroAutorizacion}</numeroAutorizacion><fechaAutorizacion>${fechaAutorizacion}</fechaAutorizacion>` +
      `<ambiente>${ambiente}</ambiente><comprobante><![CDATA[${comprobante}]]></comprobante><mensajes></mensajes></autorizacion>`;
    return { estado, numeroAutorizacion, fechaAutorizacion, ambiente, comprobante, xmlAutorizado, mensajes: msgs, respuesta: resp };
  }
  if (estado === "NO AUTORIZADO") return { estado, fechaAutorizacion: etiqueta(a, "fechaAutorizacion"), mensajes: msgs, respuesta: resp };
  if (estado === "RECHAZADA") {
    // Observado en celcer: la CONSULTA (no el comprobante) fue rechazada, p. ej. código 80 por clave mal formada.
    // No dice nada del comprobante: se registra como error y no como "en procesamiento".
    throw new Error(`El SRI rechazó la consulta de autorización: ${msgs.map((m) => `${m.identificador} ${m.mensaje} ${m.informacionAdicional ?? ""}`.trim()).join("; ")}`);
  }
  return { estado: "EN PROCESAMIENTO", mensajes: msgs, respuesta: resp };
}
