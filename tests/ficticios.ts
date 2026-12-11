/** Datos 100% FICTICIOS para pruebas. No corresponden a ninguna persona real. */
import type { DatosFactura, Emisor } from "../packages/core/src/factura";

export function cedulaFicticia(base9: string): string {
  let suma = 0;
  for (let i = 0; i < 9; i++) {
    let d = Number(base9[i]) * (i % 2 === 0 ? 2 : 1);
    if (d > 9) d -= 9;
    suma += d;
  }
  return base9 + ((10 - (suma % 10)) % 10);
}

export const EMISOR_FICTICIO: Emisor = {
  ruc: "0999999999001",
  razonSocial: "EMISOR FICTICIO DE PRUEBAS",
  nombreComercial: "BMX KINGS RIDERS ECUADOR",
  dirMatriz: "DIRECCIÓN FICTICIA DE PRUEBAS",
  dirEstablecimiento: "DIRECCIÓN FICTICIA DE PRUEBAS",
  estab: "001",
  ptoEmi: "101",
  obligadoContabilidad: "NO",
};

export const FACTURA_FICTICIA: DatosFactura = {
  fechaEmision: "11/12/2026",
  comprador: {
    identificacion: cedulaFicticia("010000000"),
    razonSocial: "CLIENTE FICTICIO DE PRUEBA",
    direccion: "Calle Ficticia & Prueba <1>",
    correo: "cliente.ficticio@example.com",
  },
  precioUnitario: "50",
  descuento: "0",
  formaPago: "01",
  campoAdicionalNombre: "Enseñanza y clases de ciclismo",
  campoAdicionalValor: "Diciembre 2026 – noviembre 2027",
};
