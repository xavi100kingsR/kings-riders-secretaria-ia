/** Validación de identificaciones ecuatorianas (cédula y RUC). */

export type TipoIdentificacion = "05" | "04" | "06"; // 05 cédula, 04 RUC, 06 pasaporte

export const NOMBRE_TIPO: Record<TipoIdentificacion, string> = {
  "05": "Cédula",
  "04": "RUC",
  "06": "Pasaporte",
};

function provinciaValida(id: string): boolean {
  const p = Number(id.slice(0, 2));
  return (p >= 1 && p <= 24) || p === 30;
}

export function cedulaValida(c: string): boolean {
  if (!/^\d{10}$/.test(c) || !provinciaValida(c)) return false;
  if (Number(c[2]) >= 6) return false;
  let suma = 0;
  for (let i = 0; i < 9; i++) {
    let d = Number(c[i]) * (i % 2 === 0 ? 2 : 1);
    if (d > 9) d -= 9;
    suma += d;
  }
  const verificador = (10 - (suma % 10)) % 10;
  return verificador === Number(c[9]);
}

/** RUC: 13 dígitos. Persona natural = cédula válida + 001. Sociedades se validan por forma. */
export function rucValido(r: string): boolean {
  if (!/^\d{13}$/.test(r) || !provinciaValida(r)) return false;
  if (r.slice(10) === "000") return false;
  const tercer = Number(r[2]);
  if (tercer < 6) return cedulaValida(r.slice(0, 10));
  return tercer === 6 || tercer === 9;
}

export function detectarTipo(id: string): TipoIdentificacion | null {
  const limpio = id.replace(/\s|-/g, "");
  if (/^\d{10}$/.test(limpio)) return cedulaValida(limpio) ? "05" : null;
  if (/^\d{13}$/.test(limpio)) return rucValido(limpio) ? "04" : null;
  return null;
}

export function normalizarIdentificacion(id: string): string {
  return id.replace(/\s|-/g, "").toUpperCase();
}
