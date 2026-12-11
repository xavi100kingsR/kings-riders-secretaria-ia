/** Utilidades para producir XML ya canónico (C14N inclusivo): sin etiquetas vacías auto-cerradas. */

export function escaparTexto(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r/g, "&#xD;");
}

export function escaparAtributo(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/"/g, "&quot;")
    .replace(/\t/g, "&#x9;")
    .replace(/\n/g, "&#xA;")
    .replace(/\r/g, "&#xD;");
}

/** Elemento con texto. */
export function el(nombre: string, texto: string | number): string {
  return `<${nombre}>${escaparTexto(String(texto))}</${nombre}>`;
}

/** Elemento opcional: se omite si el valor está vacío. */
export function elOpt(nombre: string, texto: string | number | undefined | null): string {
  if (texto === undefined || texto === null || texto === "") return "";
  return el(nombre, texto);
}

/** Limpia texto libre: quita saltos de línea y espacios repetidos. */
export function textoPlano(s: string): string {
  return s.replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();
}

/** Extrae el contenido de la primera etiqueta (ignora prefijos de namespace). */
export function etiqueta(xml: string, nombre: string): string | undefined {
  const re = new RegExp(`<(?:[A-Za-z0-9_]+:)?${nombre}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[A-Za-z0-9_]+:)?${nombre}>`);
  return re.exec(xml)?.[1];
}

export function etiquetas(xml: string, nombre: string): string[] {
  const re = new RegExp(`<(?:[A-Za-z0-9_]+:)?${nombre}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[A-Za-z0-9_]+:)?${nombre}>`, "g");
  return [...xml.matchAll(re)].map((m) => m[1]);
}

export function desescapar(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#xD;/g, "\r")
    .replace(/&amp;/g, "&");
}
