/**
 * RIDE (Representación Impresa del Documento Electrónico) de factura, siguiendo el modelo del Anexo 2 de la
 * Ficha técnica SRI offline: emisor, recuadro con RUC/FACTURA/No./autorización/ambiente/emisión/clave de acceso,
 * comprador, detalle, información adicional, forma de pago y totales. Código de barras de la clave (opcional, 9.20).
 * Identidad Kings Riders: negro, amarillo y blanco.
 */
import { code128 } from "./code128";
import { calcularTotales, FORMAS_PAGO, SERVICIO_ENSENANZA, type DatosFactura, type Emisor } from "./factura";
import { formato } from "./dinero";
import { NOMBRE_TIPO, detectarTipo, normalizarIdentificacion } from "./identificacion";
import { PdfSimple, type Color } from "./pdf";

export interface DatosRide {
  emisor: Emisor;
  factura: DatosFactura;
  numero: string; // 001-101-000000001
  claveAcceso: string;
  numeroAutorizacion: string;
  fechaAutorizacion: string;
  ambiente: "PRUEBAS" | "PRODUCCIÓN";
}

const NEGRO: Color = [0.04, 0.04, 0.05];
const AMARILLO: Color = [1, 0.82, 0];
const BLANCO: Color = [1, 1, 1];
const GRIS: Color = [0.42, 0.42, 0.46];
const LINEA: Color = [0.82, 0.82, 0.85];
const FONDO: Color = [0.965, 0.965, 0.97];

function fechaHoraLegible(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(iso);
  return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}:${m[6]}` : iso;
}

export async function generarRide(d: DatosRide): Promise<Uint8Array> {
  return generarRideSync(d);
}

export function generarRideSync(d: DatosRide): Uint8Array {
  const pdf = new PdfSimple();
  const M = 32;
  const W = pdf.ancho - 2 * M;
  const t = calcularTotales(d.factura);

  if (d.ambiente === "PRUEBAS") {
    pdf.texto("AMBIENTE DE PRUEBAS - SIN VALIDEZ TRIBUTARIA", 70, 70, 28, { negrita: true, color: [0.96, 0.9, 0.9], rotar: 35 });
  }

  // Encabezado de marca
  pdf.rect(0, 772, pdf.ancho, 70, { relleno: NEGRO });
  pdf.rect(0, 768, pdf.ancho, 4, { relleno: AMARILLO });
  pdf.poligono([[M, 794], [M - 2, 814], [M + 8, 806], [M + 15, 818], [M + 22, 806], [M + 32, 814], [M + 30, 794]], AMARILLO);
  pdf.rect(M - 1, 788, 32, 3.5, { relleno: AMARILLO });
  pdf.texto(d.emisor.nombreComercial, M + 42, 804, 16, { negrita: true, color: BLANCO });
  pdf.texto("FACTURA ELECTRÓNICA", M + 42, 789, 8.5, { negrita: true, color: AMARILLO });
  pdf.texto("FACTURA", pdf.ancho - M, 806, 18, { negrita: true, color: AMARILLO, alinear: "der" });
  pdf.texto(`No. ${d.numero}`, pdf.ancho - M, 789, 11, { negrita: true, color: BLANCO, alinear: "der" });

  // Recuadro del emisor (izquierda)
  const altoCaja = 200;
  const yCaja = 552;
  const wIzq = W * 0.47;
  pdf.rect(M, yCaja, wIzq, altoCaja, { borde: LINEA, radio: 6 });
  let y = yCaja + altoCaja - 22;
  for (const l of pdf.envolver(d.emisor.razonSocial, 10.5, wIzq - 24, true)) { pdf.texto(l, M + 12, y, 10.5, { negrita: true }); y -= 13; }
  if (d.emisor.nombreComercial) { pdf.texto(d.emisor.nombreComercial, M + 12, y, 9, { color: GRIS }); y -= 16; }
  const filaE = (et: string, val: string) => {
    pdf.texto(et, M + 12, y, 7, { negrita: true, color: GRIS }); y -= 10;
    for (const l of pdf.envolver(val, 8.5, wIzq - 24)) { pdf.texto(l, M + 12, y, 8.5); y -= 10.5; }
    y -= 4;
  };
  filaE("DIRECCIÓN MATRIZ", d.emisor.dirMatriz);
  filaE("DIRECCIÓN ESTABLECIMIENTO", d.emisor.dirEstablecimiento);
  if (d.emisor.contribuyenteEspecial) filaE("CONTRIBUYENTE ESPECIAL NRO.", d.emisor.contribuyenteEspecial);
  filaE("OBLIGADO A LLEVAR CONTABILIDAD", d.emisor.obligadoContabilidad);
  if (d.emisor.contribuyenteRimpe) filaE("RÉGIMEN", d.emisor.contribuyenteRimpe);
  if (d.emisor.agenteRetencion) filaE("AGENTE DE RETENCIÓN RESOLUCIÓN NO.", d.emisor.agenteRetencion);

  // Recuadro tributario (derecha)
  const xd = M + wIzq + 10;
  const wd = W - wIzq - 10;
  pdf.rect(xd, yCaja, wd, altoCaja, { borde: LINEA, radio: 6 });
  pdf.rect(xd + 6, yCaja + altoCaja - 3, wd - 12, 3, { relleno: AMARILLO });
  y = yCaja + altoCaja - 22;
  pdf.texto("R.U.C.:", xd + 12, y, 9, { negrita: true, color: GRIS });
  pdf.texto(d.emisor.ruc, xd + 48, y, 11, { negrita: true });
  y -= 18;
  pdf.texto("FACTURA", xd + 12, y, 13, { negrita: true });
  pdf.texto(`No. ${d.numero}`, xd + wd - 12, y, 11, { negrita: true, alinear: "der" });
  y -= 18;
  const filaD = (et: string, val: string, tam = 8.5) => {
    pdf.texto(et, xd + 12, y, 7, { negrita: true, color: GRIS }); y -= 10;
    pdf.texto(val, xd + 12, y, tam); y -= 13;
  };
  filaD("NÚMERO DE AUTORIZACIÓN", d.numeroAutorizacion, 7.4);
  filaD("FECHA Y HORA DE AUTORIZACIÓN", fechaHoraLegible(d.fechaAutorizacion));
  pdf.texto("AMBIENTE:", xd + 12, y, 7, { negrita: true, color: GRIS });
  pdf.texto(d.ambiente, xd + 56, y, 8.5, { negrita: true });
  pdf.texto("EMISIÓN:", xd + 140, y, 7, { negrita: true, color: GRIS });
  pdf.texto("NORMAL", xd + 178, y, 8.5, { negrita: true });
  y -= 16;
  pdf.texto("CLAVE DE ACCESO", xd + 12, y, 7, { negrita: true, color: GRIS });
  y -= 34;
  const barras = code128(d.claveAcceso);
  const modulos = barras.reduce((a, b) => a + b, 0);
  const mod = (wd - 24) / modulos;
  let bx = xd + 12;
  barras.forEach((w, i) => {
    if (i % 2 === 0) pdf.rect(bx, y, w * mod, 30, { relleno: NEGRO });
    bx += w * mod;
  });
  y -= 10;
  pdf.texto(d.claveAcceso, xd + wd / 2, y, 7.2, { alinear: "centro" });

  // Comprador
  const id = normalizarIdentificacion(d.factura.comprador.identificacion);
  const tipo = d.factura.comprador.tipo ?? detectarTipo(id) ?? "05";
  const yComp = 470;
  pdf.rect(M, yComp, W, 70, { relleno: FONDO, radio: 6 });
  y = yComp + 54;
  const c1 = M + 12, c2 = M + 178, c3 = M + 350, c4 = M + 440;
  pdf.texto("Razón Social / Nombres y Apellidos:", c1, y, 8, { negrita: true });
  pdf.texto(d.factura.comprador.razonSocial, c2, y, 8.5);
  y -= 15;
  pdf.texto(`Identificación (${NOMBRE_TIPO[tipo]}):`, c1, y, 8, { negrita: true });
  pdf.texto(id, c2, y, 8.5);
  pdf.texto("Fecha de Emisión:", c3, y, 8, { negrita: true });
  pdf.texto(d.factura.fechaEmision, c4, y, 8.5);
  y -= 15;
  pdf.texto("Dirección:", c1, y, 8, { negrita: true });
  pdf.texto(pdf.envolver(d.factura.comprador.direccion, 8.5, c3 - c2 - 10)[0], c2, y, 8.5);
  pdf.texto("Guía de Remisión:", c3, y, 8, { negrita: true });
  pdf.texto("—", c4, y, 8.5);

  // Detalle
  const cols: { t: string; w: number; der?: boolean }[] = [
    { t: "Cod. Principal", w: 62 }, { t: "Cod. Auxiliar", w: 58 }, { t: "Cant.", w: 38, der: true }, { t: "Descripción", w: 170 },
    { t: "Precio Unitario", w: 70, der: true }, { t: "Descuento", w: 60, der: true }, { t: "Precio Total", w: W - 458, der: true },
  ];
  y = 440;
  pdf.rect(M, y - 6, W, 20, { relleno: NEGRO, radio: 4 });
  let cx = M;
  for (const c of cols) {
    pdf.texto(c.t, c.der ? cx + c.w - 6 : cx + 6, y, 7.5, { negrita: true, color: BLANCO, alinear: c.der ? "der" : "izq" });
    cx += c.w;
  }
  y -= 22;
  const fila = [SERVICIO_ENSENANZA.codigoPrincipal, "", "1.00", SERVICIO_ENSENANZA.descripcion, formato(t.subtotal), formato(t.descuento), formato(t.baseIva0)];
  cx = M;
  fila.forEach((v, i) => {
    pdf.texto(v, cols[i].der ? cx + cols[i].w - 6 : cx + 6, y, 8.5, { alinear: cols[i].der ? "der" : "izq" });
    cx += cols[i].w;
  });
  pdf.linea(M, y - 8, M + W, y - 8, LINEA);

  // Información adicional y forma de pago (izquierda)
  const yBloque = 384;
  const wInfo = W * 0.55;
  const lineasAdic = pdf.envolver(d.factura.campoAdicionalValor, 8.5, wInfo - 24);
  const altoInfo = 40 + lineasAdic.length * 10.5 + (d.emisor.rucProveedorSistema ? 22 : 0) + (d.factura.comprador.correo ? 22 : 0);
  pdf.rect(M, yBloque - altoInfo, wInfo, altoInfo, { borde: LINEA, radio: 6 });
  y = yBloque - 16;
  pdf.texto("Información Adicional", M + 12, y, 9, { negrita: true });
  y -= 15;
  pdf.texto(d.factura.campoAdicionalNombre, M + 12, y, 7.5, { negrita: true, color: GRIS }); y -= 10.5;
  for (const l of lineasAdic) { pdf.texto(l, M + 12, y, 8.5); y -= 10.5; }
  if (d.factura.comprador.correo) {
    y -= 3;
    pdf.texto("Correo del cliente", M + 12, y, 7.5, { negrita: true, color: GRIS }); y -= 10.5;
    pdf.texto(d.factura.comprador.correo, M + 12, y, 8.5); y -= 10.5;
  }
  if (d.emisor.rucProveedorSistema) {
    y -= 3;
    pdf.texto("RUC Proveedor", M + 12, y, 7.5, { negrita: true, color: GRIS }); y -= 10.5;
    pdf.texto(d.emisor.rucProveedorSistema, M + 12, y, 8.5);
  }

  const yPago = yBloque - altoInfo - 14;
  pdf.rect(M, yPago - 6, wInfo, 18, { relleno: NEGRO, radio: 4 });
  pdf.texto("Forma de pago", M + 12, yPago, 7.5, { negrita: true, color: BLANCO });
  pdf.texto("Valor", M + wInfo - 12, yPago, 7.5, { negrita: true, color: BLANCO, alinear: "der" });
  let yp = yPago - 20;
  for (const l of pdf.envolver(`${d.factura.formaPago} - ${FORMAS_PAGO[d.factura.formaPago].toUpperCase()}`, 8, wInfo - 90)) {
    pdf.texto(l, M + 12, yp, 8); yp -= 10;
  }
  pdf.texto(formato(t.total), M + wInfo - 12, yPago - 20, 8.5, { negrita: true, alinear: "der" });

  // Totales (derecha)
  const xt = M + wInfo + 10;
  const wt = W - wInfo - 10;
  const totales: [string, string][] = [
    ["SUBTOTAL 15%", "0.00"], ["SUBTOTAL 5%", "0.00"], ["SUBTOTAL 0%", formato(t.baseIva0)],
    ["SUBTOTAL NO OBJETO DE IVA", "0.00"], ["SUBTOTAL EXENTO DE IVA", "0.00"], ["SUBTOTAL SIN IMPUESTOS", formato(t.baseIva0)],
    ["TOTAL DESCUENTO", formato(t.descuento)], ["ICE", "0.00"], ["IVA 15%", "0.00"], ["IVA 5%", "0.00"],
    ["IRBPNR", "0.00"], ["PROPINA", formato(t.propina)],
  ];
  y = yBloque;
  for (const [et, v] of totales) {
    pdf.linea(xt, y - 15, xt + wt, y - 15, LINEA, 0.5);
    pdf.texto(et, xt + 8, y - 10, 7.5, { color: GRIS });
    pdf.texto(v, xt + wt - 8, y - 10, 8.5, { alinear: "der" });
    y -= 15;
  }
  pdf.rect(xt, y - 24, wt, 24, { relleno: NEGRO, radio: 4 });
  pdf.rect(xt, y - 24, 4, 24, { relleno: AMARILLO });
  pdf.texto("VALOR TOTAL", xt + 12, y - 16, 9, { negrita: true, color: BLANCO });
  pdf.texto(`$ ${formato(t.total)}`, xt + wt - 10, y - 16.5, 12, { negrita: true, color: AMARILLO, alinear: "der" });

  // Pie
  pdf.linea(M, 46, M + W, 46, LINEA);
  pdf.texto("Documento generado a partir del comprobante electrónico autorizado por el SRI. Verifique su validez en www.sri.gob.ec con la clave de acceso.", M, 34, 6.8, { color: GRIS });
  pdf.texto(`${d.emisor.nombreComercial} · Secretaría IA`, M + W, 22, 6.8, { color: GRIS, alinear: "der" });

  return pdf.guardar({ titulo: `Factura ${d.numero}`, autor: d.emisor.nombreComercial });
}
