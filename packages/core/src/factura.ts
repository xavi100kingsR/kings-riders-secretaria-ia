/**
 * Construcción de la factura electrónica (XML versión 1.1.0, Ficha técnica SRI offline v2.34).
 * La producción está deshabilitada en código: solo se genera ambiente 1 (PRUEBAS).
 */
import { aCentavos, formato, type Centavos } from "./dinero";
import { generarClaveAcceso } from "./clave";
import { el, elOpt, escaparAtributo, textoPlano } from "./xml";
import { detectarTipo, normalizarIdentificacion, type TipoIdentificacion } from "./identificacion";

/**
 * Ambiente del SRI. Cambiarlo requiere una modificación de código revisada y la autorización expresa de Xavier.
 * Producción autorizada expresamente por Xavier León el 14/12/2026, solo en la serie 001-101, tras dos facturas de
 * prueba AUTORIZADAS. Cada factura real sigue exigiendo su aprobación individual.
 */
export const PRODUCCION_HABILITADA: boolean = true;
export const AMBIENTE: "1" | "2" = PRODUCCION_HABILITADA ? "2" : "1"; // 1 = PRUEBAS, 2 = PRODUCCIÓN
export const NOMBRE_AMBIENTE: "PRUEBAS" | "PRODUCCIÓN" = AMBIENTE === "2" ? "PRODUCCIÓN" : "PRUEBAS";

export const FORMAS_PAGO = {
  "01": "Sin utilización del sistema financiero (efectivo)",
  "15": "Compensación de deudas",
  "16": "Tarjeta de débito",
  "17": "Dinero electrónico",
  "18": "Tarjeta prepago",
  "19": "Tarjeta de crédito",
  "20": "Otros con utilización del sistema financiero (transferencia)",
  "21": "Endoso de títulos",
} as const;
export type FormaPago = keyof typeof FORMAS_PAGO;

/** Parámetros fijos establecidos por Xavier. */
export const SERVICIO_ENSENANZA = {
  codigoPrincipal: "0001",
  descripcion: "ENSEÑANZA",
  cantidad: 1,
  ivaCodigoPorcentaje: "0", // Tabla 17: tarifa 0%
  ivaTarifa: "0",
} as const;

export const CAMPO_ADICIONAL_ENSENANZA = "Enseñanza y clases de ciclismo";

/** Datos del emisor: se configuran como variables (no secretas) del despliegue. */
export interface Emisor {
  ruc: string;
  razonSocial: string;
  nombreComercial: string;
  dirMatriz: string;
  dirEstablecimiento: string;
  estab: string; // 001
  ptoEmi: string; // propuesto 101 (pendiente de validación tributaria); nunca 100
  obligadoContabilidad: "SI" | "NO";
  contribuyenteEspecial?: string;
  /** Leyenda exacta del campo infoTributaria/contribuyenteRimpe (ver LEYENDAS_RIMPE). Vacío = régimen general. */
  contribuyenteRimpe?: LeyendaRimpe;
  /** Régimen elegido por Xavier en el panel; determina la leyenda RIMPE. */
  regimen?: Regimen;
  agenteRetencion?: string;
  /** Anexo 26 (v2.34). Solo si el responsable tributario confirma que aplica. */
  rucProveedorSistema?: string;
}

/** Únicos valores que admite el esquema del SRI en infoTributaria/contribuyenteRimpe. */
export const LEYENDAS_RIMPE = {
  EMPRENDEDOR: "CONTRIBUYENTE RÉGIMEN RIMPE",
  NEGOCIO_POPULAR: "CONTRIBUYENTE NEGOCIO POPULAR - RÉGIMEN RIMPE",
} as const;
export type LeyendaRimpe = (typeof LEYENDAS_RIMPE)[keyof typeof LEYENDAS_RIMPE];
export const REGIMENES = {
  GENERAL: "Régimen general (sin leyenda)",
  RIMPE_EMPRENDEDOR: "RIMPE - Emprendedor",
  RIMPE_NEGOCIO_POPULAR: "RIMPE - Negocio popular",
} as const;
export type Regimen = keyof typeof REGIMENES;
export function leyendaDeRegimen(r: Regimen): LeyendaRimpe | undefined {
  return r === "RIMPE_EMPRENDEDOR" ? LEYENDAS_RIMPE.EMPRENDEDOR : r === "RIMPE_NEGOCIO_POPULAR" ? LEYENDAS_RIMPE.NEGOCIO_POPULAR : undefined;
}
export function leyendaRimpeValida(v: unknown): v is LeyendaRimpe {
  return Object.values(LEYENDAS_RIMPE).includes(v as LeyendaRimpe);
}

export interface Comprador {
  identificacion: string;
  tipo?: TipoIdentificacion;
  razonSocial: string;
  direccion: string;
  correo: string;
  telefono?: string;
}

/** Datos que Xavier aprueba. Es la "versión inmutable" de la factura. */
export interface DatosFactura {
  fechaEmision: string; // dd/mm/aaaa (hora de Ecuador)
  comprador: Comprador;
  precioUnitario: string; // "50.00"
  descuento: string; // "0.00"
  formaPago: FormaPago;
  campoAdicionalNombre: string;
  campoAdicionalValor: string;
}

export interface Totales {
  subtotal: Centavos;
  descuento: Centavos;
  baseIva0: Centavos;
  iva: Centavos;
  ice: Centavos;
  propina: Centavos;
  total: Centavos;
}

export function calcularTotales(d: DatosFactura): Totales {
  const precio = aCentavos(d.precioUnitario);
  const descuento = aCentavos(d.descuento);
  const subtotal = precio * SERVICIO_ENSENANZA.cantidad;
  if (descuento > subtotal) throw new Error("El descuento no puede superar el subtotal.");
  const base = subtotal - descuento;
  return { subtotal, descuento, baseIva0: base, iva: 0, ice: 0, propina: 0, total: base };
}

export function validarDatos(d: DatosFactura): string[] {
  const errores: string[] = [];
  if (!/^\d{2}\/\d{2}\/\d{4}$/.test(d.fechaEmision)) errores.push("Fecha de emisión inválida.");
  const id = normalizarIdentificacion(d.comprador.identificacion);
  const tipo = d.comprador.tipo ?? detectarTipo(id);
  if (!tipo) errores.push("Cédula o RUC inválido (no pasa la verificación oficial).");
  if (!d.comprador.razonSocial.trim()) errores.push("Falta el nombre o razón social.");
  if (!d.comprador.direccion.trim()) errores.push("Falta la dirección.");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.comprador.correo)) errores.push("Correo electrónico inválido.");
  if (!(d.formaPago in FORMAS_PAGO)) errores.push("Forma de pago inválida.");
  if (!d.campoAdicionalValor.trim()) errores.push("Falta la descripción del campo adicional (la indica Xavier).");
  if (d.campoAdicionalValor.length > 300) errores.push("La descripción adicional supera 300 caracteres.");
  try {
    const t = calcularTotales(d);
    if (t.subtotal <= 0) errores.push("El precio debe ser mayor que cero.");
  } catch (e) {
    errores.push((e as Error).message);
  }
  return errores;
}

export interface NumeracionFactura {
  secuencial: number;
  codigoNumerico: string; // 8 dígitos
}

export function numeroFactura(emisor: Emisor, secuencial: number): string {
  return `${emisor.estab}-${emisor.ptoEmi}-${String(secuencial).padStart(9, "0")}`;
}

export function claveDeFactura(emisor: Emisor, d: DatosFactura, n: NumeracionFactura): string {
  return generarClaveAcceso({
    fechaEmision: d.fechaEmision,
    codDoc: "01",
    ruc: emisor.ruc,
    ambiente: AMBIENTE,
    estab: emisor.estab,
    ptoEmi: emisor.ptoEmi,
    secuencial: String(n.secuencial).padStart(9, "0"),
    codigoNumerico: n.codigoNumerico,
  });
}

export function verificarEmisor(emisor: Emisor): void {
  if (emisor.ptoEmi === "100") {
    throw new Error("El punto de emisión 100 pertenece al Facturador SRI y no puede usarse en esta integración.");
  }
  if (!/^\d{13}$/.test(emisor.ruc)) throw new Error("RUC del emisor inválido.");
  if (!/^\d{3}$/.test(emisor.estab) || !/^\d{3}$/.test(emisor.ptoEmi)) throw new Error("Serie inválida.");
  if (AMBIENTE === "2" && `${emisor.estab}-${emisor.ptoEmi}` !== "001-101") {
    throw new Error("En producción solo está autorizada la serie 001-101.");
  }
  if (emisor.contribuyenteRimpe && !leyendaRimpeValida(emisor.contribuyenteRimpe)) {
    throw new Error(`Leyenda RIMPE no válida: debe ser exactamente "${Object.values(LEYENDAS_RIMPE).join('" o "')}".`);
  }
  if (emisor.regimen && (emisor.contribuyenteRimpe ?? undefined) !== leyendaDeRegimen(emisor.regimen)) {
    throw new Error("La leyenda RIMPE no corresponde al régimen elegido.");
  }
}

/** Genera el XML sin firmar. Devuelve XML canónico (sin declaración) y la clave de acceso. */
export function construirFacturaXml(emisor: Emisor, d: DatosFactura, n: NumeracionFactura): { xml: string; claveAcceso: string } {
  verificarEmisor(emisor);
  const errores = validarDatos(d);
  if (errores.length) throw new Error(errores.join(" "));
  const t = calcularTotales(d);
  const claveAcceso = claveDeFactura(emisor, d, n);
  const id = normalizarIdentificacion(d.comprador.identificacion);
  const tipo = d.comprador.tipo ?? detectarTipo(id)!;

  const infoTributaria =
    "<infoTributaria>" +
    el("ambiente", AMBIENTE) +
    el("tipoEmision", "1") +
    el("razonSocial", textoPlano(emisor.razonSocial)) +
    elOpt("nombreComercial", textoPlano(emisor.nombreComercial)) +
    el("ruc", emisor.ruc) +
    el("claveAcceso", claveAcceso) +
    el("codDoc", "01") +
    el("estab", emisor.estab) +
    el("ptoEmi", emisor.ptoEmi) +
    el("secuencial", String(n.secuencial).padStart(9, "0")) +
    el("dirMatriz", textoPlano(emisor.dirMatriz)) +
    elOpt("agenteRetencion", emisor.agenteRetencion) +
    elOpt("contribuyenteRimpe", emisor.contribuyenteRimpe) +
    "</infoTributaria>";

  const totalImpuesto =
    "<totalImpuesto>" +
    el("codigo", "2") +
    el("codigoPorcentaje", SERVICIO_ENSENANZA.ivaCodigoPorcentaje) +
    el("baseImponible", formato(t.baseIva0)) +
    el("valor", formato(t.iva)) +
    "</totalImpuesto>";

  const infoFactura =
    "<infoFactura>" +
    el("fechaEmision", d.fechaEmision) +
    el("dirEstablecimiento", textoPlano(emisor.dirEstablecimiento)) +
    elOpt("contribuyenteEspecial", emisor.contribuyenteEspecial) +
    el("obligadoContabilidad", emisor.obligadoContabilidad) +
    el("tipoIdentificacionComprador", tipo) +
    el("razonSocialComprador", textoPlano(d.comprador.razonSocial)) +
    el("identificacionComprador", id) +
    el("direccionComprador", textoPlano(d.comprador.direccion)) +
    el("totalSinImpuestos", formato(t.baseIva0)) +
    el("totalDescuento", formato(t.descuento)) +
    "<totalConImpuestos>" + totalImpuesto + "</totalConImpuestos>" +
    el("propina", formato(t.propina)) +
    el("importeTotal", formato(t.total)) +
    el("moneda", "DOLAR") +
    "<pagos><pago>" + el("formaPago", d.formaPago) + el("total", formato(t.total)) + "</pago></pagos>" +
    "</infoFactura>";

  const detalle =
    "<detalles><detalle>" +
    el("codigoPrincipal", SERVICIO_ENSENANZA.codigoPrincipal) +
    el("descripcion", SERVICIO_ENSENANZA.descripcion) +
    el("cantidad", "1.00") +
    el("precioUnitario", formato(t.subtotal)) +
    el("descuento", formato(t.descuento)) +
    el("precioTotalSinImpuesto", formato(t.baseIva0)) +
    "<impuestos><impuesto>" +
    el("codigo", "2") +
    el("codigoPorcentaje", SERVICIO_ENSENANZA.ivaCodigoPorcentaje) +
    el("tarifa", SERVICIO_ENSENANZA.ivaTarifa) +
    el("baseImponible", formato(t.baseIva0)) +
    el("valor", formato(t.iva)) +
    "</impuesto></impuestos>" +
    "</detalle></detalles>";

  const adicionales: string[] = [
    `<campoAdicional nombre="${escaparAtributo(d.campoAdicionalNombre)}">${el("x", textoPlano(d.campoAdicionalValor)).slice(3, -4)}</campoAdicional>`,
  ];
  if (emisor.rucProveedorSistema) {
    adicionales.push(`<campoAdicional nombre="RUC Proveedor">${emisor.rucProveedorSistema}</campoAdicional>`);
  }
  const infoAdicional = "<infoAdicional>" + adicionales.join("") + "</infoAdicional>";

  const xml = `<factura id="comprobante" version="1.1.0">${infoTributaria}${infoFactura}${detalle}${infoAdicional}</factura>`;
  return { xml, claveAcceso };
}
