/** RIDE (Representación Impresa del Documento Electrónico) en PDF, generado desde los datos autorizados. */
import { PDFDocument, StandardFonts, rgb, degrees, type PDFFont, type PDFPage } from "pdf-lib";
import { code128 } from "./code128";
import { calcularTotales, FORMAS_PAGO, SERVICIO_ENSENANZA, type DatosFactura, type Emisor } from "./factura";
import { formato } from "./dinero";
import { NOMBRE_TIPO, detectarTipo, normalizarIdentificacion } from "./identificacion";

export interface DatosRide {
  emisor: Emisor;
  factura: DatosFactura;
  numero: string; // 001-101-000000001
  claveAcceso: string;
  numeroAutorizacion: string;
  fechaAutorizacion: string;
  ambiente: "PRUEBAS" | "PRODUCCIÓN";
}

const NEGRO = rgb(0.1, 0.1, 0.12);
const GRIS = rgb(0.45, 0.45, 0.5);
const LINEA = rgb(0.8, 0.8, 0.84);

/** Sustituye caracteres que la fuente estándar (WinAnsi) no puede dibujar. */
function seguro(s: string): string {
  return s.replace(/[^\x20-\x7E -ÿ–—‘’“”…€]/g, "?");
}

function envolver(texto: string, fuente: PDFFont, tam: number, ancho: number): string[] {
  const palabras = seguro(texto).split(/\s+/);
  const lineas: string[] = [];
  let actual = "";
  for (const p of palabras) {
    const prueba = actual ? `${actual} ${p}` : p;
    if (fuente.widthOfTextAtSize(prueba, tam) > ancho && actual) {
      lineas.push(actual);
      actual = p;
    } else actual = prueba;
  }
  if (actual) lineas.push(actual);
  return lineas;
}

export async function generarRide(d: DatosRide): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Factura ${d.numero}`);
  pdf.setAuthor(seguro(d.emisor.nombreComercial));
  pdf.setProducer("Kings Riders Secretaría IA");
  const page: PDFPage = pdf.addPage([595.28, 841.89]); // A4
  const f = await pdf.embedFont(StandardFonts.Helvetica);
  const fb = await pdf.embedFont(StandardFonts.HelveticaBold);
  const M = 36;
  const W = page.getWidth() - 2 * M;

  const texto = (s: string, x: number, y: number, tam = 9, fuente = f, color = NEGRO) =>
    page.drawText(seguro(s), { x, y, size: tam, font: fuente, color });
  const caja = (x: number, y: number, w: number, h: number) =>
    page.drawRectangle({ x, y, width: w, height: h, borderColor: LINEA, borderWidth: 0.8, color: rgb(1, 1, 1), opacity: 0 });

  if (d.ambiente === "PRUEBAS") {
    page.drawText("PRUEBAS - SIN VALIDEZ TRIBUTARIA", {
      x: 75, y: 230, size: 34, font: fb, color: rgb(0.85, 0.2, 0.2), opacity: 0.15, rotate: degrees(40),
    });
  }

  // Emisor (izquierda)
  let y = 800;
  const colIzq = W * 0.48;
  caja(M, 610, colIzq, 205);
  texto(d.emisor.nombreComercial, M + 10, y - 5, 15, fb);
  y -= 28;
  for (const l of envolver(d.emisor.razonSocial, fb, 9, colIzq - 20)) { texto(l, M + 10, y, 9, fb); y -= 12; }
  y -= 6;
  const filaEmisor = (et: string, val: string) => {
    texto(et, M + 10, y, 7.5, fb, GRIS); y -= 10;
    for (const l of envolver(val, f, 8.5, colIzq - 20)) { texto(l, M + 10, y, 8.5); y -= 11; }
    y -= 3;
  };
  filaEmisor("Dirección matriz", d.emisor.dirMatriz);
  filaEmisor("Dirección establecimiento", d.emisor.dirEstablecimiento);
  filaEmisor("Obligado a llevar contabilidad", d.emisor.obligadoContabilidad);
  if (d.emisor.contribuyenteRimpe) filaEmisor("Régimen", d.emisor.contribuyenteRimpe);
  if (d.emisor.contribuyenteEspecial) filaEmisor("Contribuyente especial Nro.", d.emisor.contribuyenteEspecial);

  // Datos del comprobante (derecha)
  const xd = M + colIzq + 10;
  const wd = W - colIzq - 10;
  caja(xd, 610, wd, 205);
  y = 795;
  texto(`R.U.C.: ${d.emisor.ruc}`, xd + 10, y, 11, fb); y -= 20;
  texto("FACTURA", xd + 10, y, 14, fb); y -= 16;
  texto(`No. ${d.numero}`, xd + 10, y, 11, fb); y -= 18;
  texto("NÚMERO DE AUTORIZACIÓN", xd + 10, y, 7.5, fb, GRIS); y -= 11;
  texto(d.numeroAutorizacion, xd + 10, y, 7.2); y -= 15;
  texto("FECHA Y HORA DE AUTORIZACIÓN", xd + 10, y, 7.5, fb, GRIS); y -= 11;
  texto(d.fechaAutorizacion, xd + 10, y, 8.5); y -= 15;
  texto(`AMBIENTE: ${d.ambiente}     EMISIÓN: NORMAL`, xd + 10, y, 8.5, fb); y -= 15;
  texto("CLAVE DE ACCESO", xd + 10, y, 7.5, fb, GRIS); y -= 34;
  const barras = code128(d.claveAcceso);
  const modulos = barras.reduce((a, b) => a + b, 0);
  const anchoMod = (wd - 20) / modulos;
  let bx = xd + 10;
  barras.forEach((w, i) => {
    if (i % 2 === 0) page.drawRectangle({ x: bx, y, width: w * anchoMod, height: 30, color: NEGRO });
    bx += w * anchoMod;
  });
  y -= 10;
  texto(d.claveAcceso, xd + 10, y, 6.6);

  // Comprador
  const id = normalizarIdentificacion(d.factura.comprador.identificacion);
  const tipo = d.factura.comprador.tipo ?? detectarTipo(id) ?? "05";
  caja(M, 530, W, 70);
  y = 584;
  texto("Razón social / Nombres y apellidos:", M + 10, y, 8, fb); texto(d.factura.comprador.razonSocial, M + 170, y, 8.5); y -= 14;
  texto(`${NOMBRE_TIPO[tipo]}:`, M + 10, y, 8, fb); texto(id, M + 170, y, 8.5);
  texto("Fecha de emisión:", M + 330, y, 8, fb); texto(d.factura.fechaEmision, M + 420, y, 8.5); y -= 14;
  texto("Dirección:", M + 10, y, 8, fb); texto(d.factura.comprador.direccion.slice(0, 95), M + 170, y, 8.5); y -= 14;
  texto("Guía de remisión:", M + 10, y, 8, fb); texto("—", M + 170, y, 8.5);

  // Detalle
  const t = calcularTotales(d.factura);
  const cols = [
    { t: "Cód. principal", w: 70 }, { t: "Cant.", w: 40 }, { t: "Descripción", w: 205 },
    { t: "Precio unitario", w: 70 }, { t: "Descuento", w: 65 }, { t: "Precio total", w: W - 450 },
  ];
  y = 505;
  page.drawRectangle({ x: M, y: y - 5, width: W, height: 18, color: rgb(0.93, 0.93, 0.95) });
  let cx = M + 6;
  for (const c of cols) { texto(c.t, cx, y, 7.5, fb); cx += c.w; }
  y -= 20;
  const fila = [SERVICIO_ENSENANZA.codigoPrincipal, "1", SERVICIO_ENSENANZA.descripcion, formato(t.subtotal), formato(t.descuento), formato(t.baseIva0)];
  cx = M + 6;
  fila.forEach((v, i) => { texto(v, cx, y, 8.5); cx += cols[i].w; });
  page.drawLine({ start: { x: M, y: y - 8 }, end: { x: M + W, y: y - 8 }, color: LINEA, thickness: 0.8 });

  // Información adicional y forma de pago (izquierda) + totales (derecha)
  const yBloque = 440;
  const wIzq = W * 0.55;
  caja(M, yBloque - 120, wIzq, 120);
  y = yBloque - 16;
  texto("Información adicional", M + 10, y, 9, fb); y -= 16;
  texto(`${d.factura.campoAdicionalNombre}:`, M + 10, y, 8, fb); y -= 11;
  for (const l of envolver(d.factura.campoAdicionalValor, f, 8.5, wIzq - 20)) { texto(l, M + 10, y, 8.5); y -= 11; }
  if (d.emisor.rucProveedorSistema) { texto(`RUC Proveedor: ${d.emisor.rucProveedorSistema}`, M + 10, y, 8); y -= 11; }
  y -= 6;
  texto("Forma de pago", M + 10, y, 9, fb); y -= 13;
  for (const l of envolver(`${d.factura.formaPago} - ${FORMAS_PAGO[d.factura.formaPago]}`, f, 8.5, wIzq - 90)) { texto(l, M + 10, y, 8.5); y -= 11; }
  texto(`$ ${formato(t.total)}`, M + wIzq - 70, y + 11, 8.5, fb);

  const xt = M + wIzq + 10;
  const wt = W - wIzq - 10;
  const totales: [string, string][] = [
    ["SUBTOTAL 15%", "0.00"], ["SUBTOTAL 5%", "0.00"], ["SUBTOTAL 0%", formato(t.baseIva0)],
    ["SUBTOTAL NO OBJETO DE IVA", "0.00"], ["SUBTOTAL EXENTO DE IVA", "0.00"], ["SUBTOTAL SIN IMPUESTOS", formato(t.baseIva0)],
    ["TOTAL DESCUENTO", formato(t.descuento)], ["ICE", "0.00"], ["IVA", formato(t.iva)],
    ["PROPINA", "0.00"], ["VALOR TOTAL", formato(t.total)],
  ];
  y = yBloque - 4;
  for (const [et, v] of totales) {
    const fuerte = et === "VALOR TOTAL";
    page.drawRectangle({ x: xt, y: y - 5, width: wt, height: 15, borderColor: LINEA, borderWidth: 0.5, color: fuerte ? rgb(0.93, 0.93, 0.95) : rgb(1, 1, 1) });
    texto(et, xt + 6, y, 7.5, fuerte ? fb : f);
    const val = seguro(v);
    texto(val, xt + wt - 6 - (fuerte ? fb : f).widthOfTextAtSize(val, 8.5), y, 8.5, fuerte ? fb : f);
    y -= 15;
  }

  texto("Documento generado por Kings Riders Secretaría IA a partir del comprobante autorizado por el SRI.", M, 40, 7, f, GRIS);
  return pdf.save();
}
