/** Montos en centavos enteros para evitar errores de redondeo. */
export type Centavos = number;

export function aCentavos(valor: number | string): Centavos {
  const texto = typeof valor === "number" ? valor.toString() : valor.trim().replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(texto)) {
    throw new Error(`Monto inválido: "${valor}". Usa un número positivo con hasta 2 decimales.`);
  }
  const [entero, dec = ""] = texto.split(".");
  return Number(entero) * 100 + Number((dec + "00").slice(0, 2));
}

export function formato(c: Centavos): string {
  if (!Number.isInteger(c) || c < 0) throw new Error(`Centavos inválidos: ${c}`);
  return `${Math.floor(c / 100)}.${String(c % 100).padStart(2, "0")}`;
}

export function formatoUSD(c: Centavos): string {
  return `$${formato(c).replace(".", ",")}`;
}
