/** Clave de acceso de 49 dígitos (Ficha técnica SRI offline v2.34, sección clave de acceso). */

export function modulo11(digitos48: string): number {
  let factor = 2;
  let suma = 0;
  for (let i = digitos48.length - 1; i >= 0; i--) {
    suma += Number(digitos48[i]) * factor;
    factor = factor === 7 ? 2 : factor + 1;
  }
  const r = 11 - (suma % 11);
  if (r === 11) return 0;
  if (r === 10) return 1;
  return r;
}

export interface DatosClave {
  fechaEmision: string; // dd/mm/aaaa
  codDoc: string; // 01 factura
  ruc: string;
  ambiente: "1" | "2";
  estab: string;
  ptoEmi: string;
  secuencial: string; // 9 dígitos
  codigoNumerico: string; // 8 dígitos
  tipoEmision?: "1";
}

export function generarClaveAcceso(d: DatosClave): string {
  const [dd, mm, aaaa] = d.fechaEmision.split("/");
  const base =
    dd + mm + aaaa + d.codDoc + d.ruc + d.ambiente + d.estab + d.ptoEmi + d.secuencial + d.codigoNumerico + (d.tipoEmision ?? "1");
  if (!/^\d{48}$/.test(base)) throw new Error(`Datos de clave de acceso inválidos (${base.length} dígitos)`);
  return base + modulo11(base);
}

export function claveValida(clave: string): boolean {
  return /^\d{49}$/.test(clave) && modulo11(clave.slice(0, 48)) === Number(clave[48]);
}
