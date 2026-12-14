/**
 * Regresión de la auditoría (14/12/2026): el RIDE muestra exactamente los valores del XML que se envía al SRI,
 * lleva la leyenda RIMPE obligatoria, conserva el diseño original y no lleva la corona ni menciona la secretaría.
 */
import { describe, it, expect } from "vitest";
import { construirFacturaXml, generarRideSync, LEYENDAS_RIMPE, verificarEmisor, type Emisor } from "../packages/core/src";
import { EMISOR_FICTICIO, FACTURA_FICTICIA } from "./ficticios";

const WINANSI_EXTRA: Record<number, string> = { 0x80: "€", 0x96: "–", 0x97: "—", 0x93: "“", 0x94: "”", 0x91: "‘", 0x92: "’" };
/** Texto visible del PDF: decodifica los literales de los operadores Tj. */
function textoPdf(pdf: Uint8Array): string {
  const s = Array.from(pdf, (b) => String.fromCharCode(b)).join("");
  const partes: string[] = [];
  for (const m of s.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)) {
    const lit = m[1].replace(/\\([0-7]{3}|.)/g, (_, x: string) => (x.length === 3 ? String.fromCharCode(parseInt(x, 8)) : x));
    partes.push(Array.from(lit, (c) => WINANSI_EXTRA[c.charCodeAt(0)] ?? c).join(""));
  }
  return partes.join(" ").replace(/\s+/g, " ");
}
const valor = (xml: string, tag: string) => {
  const m = new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(xml);
  if (!m) throw new Error(`Falta <${tag}> en el XML`);
  return m[1].replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'");
};

const EMISOR_NP: Emisor = { ...EMISOR_FICTICIO, regimen: "RIMPE_NEGOCIO_POPULAR", contribuyenteRimpe: LEYENDAS_RIMPE.NEGOCIO_POPULAR };

function generar(ambiente: "PRUEBAS" | "PRODUCCIÓN", emisor: Emisor = EMISOR_NP) {
  const { xml, claveAcceso } = construirFacturaXml(emisor, FACTURA_FICTICIA, { secuencial: 7, codigoNumerico: "12345678" });
  const pdf = generarRideSync({
    emisor, factura: FACTURA_FICTICIA, numero: "001-101-000000007", claveAcceso, numeroAutorizacion: claveAcceso,
    fechaAutorizacion: "2026-12-14T13:36:39-05:00", ambiente,
  });
  return { xml, pdf, texto: textoPdf(pdf), crudo: Array.from(pdf, (b) => String.fromCharCode(b)).join("") };
}

describe("XML ↔ RIDE", () => {
  it("cada valor tributario del XML aparece igual en el RIDE", () => {
    const { xml, texto } = generar("PRUEBAS");
    const etiquetas = [
      "ruc", "razonSocial", "nombreComercial", "dirMatriz", "dirEstablecimiento", "obligadoContabilidad", "contribuyenteRimpe",
      "claveAcceso", "fechaEmision", "razonSocialComprador", "identificacionComprador", "direccionComprador",
      "codigoPrincipal", "descripcion", "precioUnitario", "totalSinImpuestos", "baseImponible", "importeTotal", "formaPago",
    ];
    for (const t of etiquetas) expect(texto, `<${t}>`).toContain(valor(xml, t));
    expect(texto).toContain(`${valor(xml, "estab")}-${valor(xml, "ptoEmi")}-${valor(xml, "secuencial")}`);
    const adicional = /<campoAdicional nombre="([^"]+)">([^<]+)<\/campoAdicional>/.exec(xml)!;
    expect(texto).toContain(adicional[1]);
    expect(texto).toContain(adicional[2]);
  });

  it("el XML lleva la leyenda RIMPE exacta en infoTributaria, después de dirMatriz", () => {
    const { xml } = generar("PRUEBAS");
    expect(xml).toMatch(/<dirMatriz>[^<]*<\/dirMatriz><contribuyenteRimpe>CONTRIBUYENTE NEGOCIO POPULAR - RÉGIMEN RIMPE<\/contribuyenteRimpe><\/infoTributaria>/);
  });

  it("IVA 0 %: código 2, porcentaje 0, tarifa 0, valor 0.00 en detalle y totales", () => {
    const { xml } = generar("PRUEBAS");
    expect(xml).toContain("<totalImpuesto><codigo>2</codigo><codigoPorcentaje>0</codigoPorcentaje><baseImponible>50.00</baseImponible><valor>0.00</valor></totalImpuesto>");
    expect(xml).toContain("<impuesto><codigo>2</codigo><codigoPorcentaje>0</codigoPorcentaje><tarifa>0</tarifa><baseImponible>50.00</baseImponible><valor>0.00</valor></impuesto>");
    expect(valor(xml, "importeTotal")).toBe("50.00");
  });

  it("rechaza leyendas RIMPE distintas de las del SRI y régimen incoherente", () => {
    expect(() => verificarEmisor({ ...EMISOR_FICTICIO, contribuyenteRimpe: "RIMPE - NEGOCIO POPULAR" as never })).toThrow(/Leyenda RIMPE/);
    expect(() => verificarEmisor({ ...EMISOR_FICTICIO, regimen: "RIMPE_NEGOCIO_POPULAR" })).toThrow(/régimen/);
    expect(() => verificarEmisor({ ...EMISOR_FICTICIO, regimen: "GENERAL" })).not.toThrow();
  });
});

describe("Diseño del RIDE", () => {
  it("diseño original negro/amarillo/blanco, sin la corona ni mención de la secretaría", () => {
    const { crudo, texto } = generar("PRUEBAS");
    expect(crudo).toContain("1 0.82 0 rg"); // se conserva el amarillo de la marca
    expect(crudo).not.toContain(" l h f Q"); // sin polígonos rellenos (la corona del logotipo)
    expect(texto.toLowerCase()).not.toContain("secretar");
    expect(crudo.toLowerCase()).not.toContain("secretar");
  });

  it("marca de agua de pruebas solo en el ambiente de pruebas", () => {
    expect(generar("PRUEBAS").texto).toContain("AMBIENTE DE PRUEBAS - SIN VALIDEZ TRIBUTARIA");
    const prod = generar("PRODUCCIÓN").texto;
    expect(prod).not.toContain("SIN VALIDEZ TRIBUTARIA");
    expect(prod).toContain("PRODUCCIÓN");
  });
});
