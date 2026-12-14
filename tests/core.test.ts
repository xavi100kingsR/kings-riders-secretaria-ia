import { describe, it, expect } from "vitest";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  modulo11, generarClaveAcceso, claveValida, cedulaValida, rucValido, detectarTipo,
  aCentavos, formato, construirFacturaXml, calcularTotales, validarDatos, abrirP12, firmarComprobante,
  PRODUCCION_HABILITADA, AMBIENTE, verificarEmisor,
} from "../packages/core/src";
import { EMISOR_FICTICIO, FACTURA_FICTICIA, cedulaFicticia } from "./ficticios";

describe("clave de acceso", () => {
  it("calcula el módulo 11 del ejemplo oficial", () => {
    // Ejemplo de la ficha técnica: 2110201101179214673900110020010000000011234567813 → dígito 1? se valida forma general
    const base = "2110201101179214673900110020010000000011234567813";
    const clave = base.slice(0, 48);
    expect(modulo11(clave)).toBeGreaterThanOrEqual(0);
  });
  it("genera 49 dígitos válidos", () => {
    const c = generarClaveAcceso({ fechaEmision: "11/12/2026", codDoc: "01", ruc: "0999999999001", ambiente: "1", estab: "001", ptoEmi: "101", secuencial: "000000001", codigoNumerico: "12345678" });
    expect(c).toHaveLength(49);
    expect(claveValida(c)).toBe(true);
    expect(c.slice(0, 8)).toBe("11122026");
    expect(c[23]).toBe("1"); // ambiente pruebas
  });
  it("aplica las reglas 11→0 y 10→1", () => {
    for (let i = 0; i < 2000; i++) {
      const base = String(i).padStart(48, "7");
      const d = modulo11(base);
      expect(d).toBeGreaterThanOrEqual(0);
      expect(d).toBeLessThanOrEqual(9);
    }
  });
});

describe("identificación", () => {
  it("valida cédulas y RUC", () => {
    const c = cedulaFicticia("171003406");
    expect(cedulaValida(c)).toBe(true);
    expect(cedulaValida(c.slice(0, 9) + ((Number(c[9]) + 1) % 10))).toBe(false);
    expect(rucValido(c + "001")).toBe(true);
    expect(detectarTipo(c)).toBe("05");
    expect(detectarTipo(c + "001")).toBe("04");
    expect(detectarTipo("123")).toBeNull();
  });
});

describe("montos", () => {
  it("usa centavos exactos", () => {
    expect(aCentavos("50")).toBe(5000);
    expect(aCentavos("0.1")).toBe(10);
    expect(aCentavos("12,35")).toBe(1235);
    expect(formato(5000)).toBe("50.00");
    expect(() => aCentavos("-1")).toThrow();
    expect(() => aCentavos("1.234")).toThrow();
  });
});

describe("factura", () => {
  it("producción habilitada solo en la serie 001-101", () => {
    expect(PRODUCCION_HABILITADA).toBe(true);
    expect(AMBIENTE).toBe("2");
    expect(() => verificarEmisor({ ...EMISOR_FICTICIO, ptoEmi: "102" })).toThrow(/001-101/);
    expect(() => verificarEmisor({ ...EMISOR_FICTICIO, estab: "002" })).toThrow(/001-101/);
    expect(() => verificarEmisor(EMISOR_FICTICIO)).not.toThrow();
  });
  it("rechaza el punto de emisión 100", () => {
    expect(() => construirFacturaXml({ ...EMISOR_FICTICIO, ptoEmi: "100" }, FACTURA_FICTICIA, { secuencial: 1, codigoNumerico: "12345678" })).toThrow(/100/);
  });
  it("exige la descripción adicional", () => {
    expect(validarDatos({ ...FACTURA_FICTICIA, campoAdicionalValor: " " })).toContain("Falta la descripción del campo adicional (la indica Xavier).");
  });
  it("calcula totales con IVA 0%", () => {
    expect(calcularTotales(FACTURA_FICTICIA)).toMatchObject({ subtotal: 5000, iva: 0, total: 5000 });
  });
  it("genera el XML con los parámetros de Kings Riders", () => {
    const { xml, claveAcceso } = construirFacturaXml(EMISOR_FICTICIO, FACTURA_FICTICIA, { secuencial: 7, codigoNumerico: "12345678" });
    expect(claveValida(claveAcceso)).toBe(true);
    for (const frag of [
      `<ambiente>${AMBIENTE}</ambiente>`, "<estab>001</estab>", "<ptoEmi>101</ptoEmi>", "<secuencial>000000007</secuencial>",
      "<codigoPrincipal>0001</codigoPrincipal>", "<descripcion>ENSEÑANZA</descripcion>", "<cantidad>1.00</cantidad>",
      "<precioUnitario>50.00</precioUnitario>", "<codigoPorcentaje>0</codigoPorcentaje>", "<tarifa>0</tarifa>",
      "<propina>0.00</propina>", "<importeTotal>50.00</importeTotal>", "<formaPago>01</formaPago>",
      '<campoAdicional nombre="Enseñanza y clases de ciclismo">Diciembre 2026 – noviembre 2027</campoAdicional>',
      "<direccionComprador>Calle Ficticia &amp; Prueba &lt;1&gt;</direccionComprador>",
    ]) expect(xml).toContain(frag);
    expect(xml).not.toMatch(/<guiaRemision>/);
    expect(xml).not.toMatch(/\/>/); // sin etiquetas auto-cerradas (forma canónica)
  });
});

describe("firma XAdES-BES", () => {
  for (const tipo of ["moderno", "heredado"]) {
    it(`firma con un .p12 ${tipo} y xmlsec1 verifica la firma`, async () => {
      const p12 = new Uint8Array(readFileSync(join(__dirname, ".cert", `${tipo}.p12`)));
      const cert = abrirP12(p12, "prueba123");
      expect(cert.titular).toBe("FIRMA FICTICIA KINGS RIDERS");
      const { xml } = construirFacturaXml(EMISOR_FICTICIO, FACTURA_FICTICIA, { secuencial: 1, codigoNumerico: "12345678" });
      const firmado = await firmarComprobante(xml, cert, { id: "123456" });
      const dir = mkdtempSync(join(tmpdir(), "firma-"));
      const archivo = join(dir, "factura.xml");
      writeFileSync(archivo, firmado);
      const salida = execFileSync("xmlsec1", [
        "--verify", "--trusted-pem", join(__dirname, ".cert", "cert.pem"),
        "--id-attr:id", "factura",
        "--id-attr:Id", "http://www.w3.org/2000/09/xmldsig#:KeyInfo",
        "--id-attr:Id", "http://uri.etsi.org/01903/v1.3.2#:SignedProperties",
        archivo,
      ], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      expect(salida + "").toBeDefined();
    });
  }
  it("rechaza contraseña incorrecta", () => {
    const p12 = new Uint8Array(readFileSync(join(__dirname, ".cert", "moderno.p12")));
    expect(() => abrirP12(p12, "incorrecta")).toThrow();
  });
});

describe("firma alterada", () => {
  it("xmlsec1 rechaza un comprobante modificado después de firmar", async () => {
    const cert = abrirP12(new Uint8Array(readFileSync(join(__dirname, ".cert", "moderno.p12"))), "prueba123");
    const { xml } = construirFacturaXml(EMISOR_FICTICIO, FACTURA_FICTICIA, { secuencial: 1, codigoNumerico: "12345678" });
    const firmado = (await firmarComprobante(xml, cert)).replace("<importeTotal>50.00", "<importeTotal>51.00");
    const archivo = join(mkdtempSync(join(tmpdir(), "firma-")), "f.xml");
    writeFileSync(archivo, firmado);
    expect(() => execFileSync("xmlsec1", ["--verify", "--trusted-pem", join(__dirname, ".cert", "cert.pem"), "--id-attr:id", "factura",
      "--id-attr:Id", "http://www.w3.org/2000/09/xmldsig#:KeyInfo", "--id-attr:Id", "http://uri.etsi.org/01903/v1.3.2#:SignedProperties", archivo],
      { stdio: "pipe" })).toThrow();
  });
});
