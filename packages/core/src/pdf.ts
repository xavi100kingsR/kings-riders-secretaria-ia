/**
 * Generador PDF mínimo y determinista (texto vectorial, rectángulos y líneas) con las fuentes estándar
 * Helvetica y Helvetica-Bold. Sin dependencias: produce un RIDE en ~1 ms de CPU, apto para el plan gratuito
 * de Cloudflare Workers (límite de 10 ms por solicitud).
 */
import { ANCHOS_HELVETICA } from "./metricas";

export type Color = [number, number, number];

const UNICODE_A_WINANSI = (() => {
  const m = new Map<number, number>();
  const dec = new TextDecoder("windows-1252");
  for (let b = 0x20; b <= 0xff; b++) {
    const ch = dec.decode(new Uint8Array([b]));
    if (ch && ch !== "�" && !m.has(ch.codePointAt(0)!)) m.set(ch.codePointAt(0)!, b);
  }
  return m;
})();

function aWinAnsi(s: string): number[] {
  const out: number[] = [];
  for (const ch of s.normalize("NFC")) {
    const b = UNICODE_A_WINANSI.get(ch.codePointAt(0)!);
    out.push(b ?? 0x3f); // "?" si el carácter no existe en la fuente estándar
  }
  return out;
}

function literal(bytes: number[]): string {
  let s = "(";
  for (const b of bytes) {
    if (b === 0x28 || b === 0x29 || b === 0x5c) s += "\\" + String.fromCharCode(b);
    else if (b < 0x20 || b > 0x7e) s += "\\" + b.toString(8).padStart(3, "0");
    else s += String.fromCharCode(b);
  }
  return s + ")";
}

const n = (v: number) => (Math.round(v * 100) / 100).toString();
const rgb = (c: Color) => c.map((x) => n(x)).join(" ");

export class PdfSimple {
  private ops: string[] = [];
  constructor(readonly ancho = 595.28, readonly alto = 841.89) {}

  medir(texto: string, tam: number, negrita = false): number {
    const tabla = ANCHOS_HELVETICA[negrita ? "negrita" : "normal"];
    let w = 0;
    for (const b of aWinAnsi(texto)) w += tabla[b - 32] ?? 556;
    return (w * tam) / 1000;
  }

  texto(s: string, x: number, y: number, tam = 9, opts: { negrita?: boolean; color?: Color; alinear?: "izq" | "der" | "centro"; rotar?: number } = {}) {
    const ancho = this.medir(s, tam, opts.negrita);
    const dx = opts.alinear === "der" ? -ancho : opts.alinear === "centro" ? -ancho / 2 : 0;
    const f = opts.negrita ? "/F2" : "/F1";
    const color = rgb(opts.color ?? [0.08, 0.08, 0.1]);
    if (opts.rotar) {
      const r = (opts.rotar * Math.PI) / 180;
      const [c, s2] = [Math.cos(r), Math.sin(r)];
      this.ops.push(`BT ${color} rg ${f} ${n(tam)} Tf ${n(c)} ${n(s2)} ${n(-s2)} ${n(c)} ${n(x)} ${n(y)} Tm ${literal(aWinAnsi(s))} Tj ET`);
    } else {
      this.ops.push(`BT ${color} rg ${f} ${n(tam)} Tf ${n(x + dx)} ${n(y)} Td ${literal(aWinAnsi(s))} Tj ET`);
    }
    return ancho;
  }

  /** Divide un texto en líneas que caben en `ancho`. */
  envolver(texto: string, tam: number, ancho: number, negrita = false): string[] {
    const lineas: string[] = [];
    let actual = "";
    for (const p of texto.split(/\s+/).filter(Boolean)) {
      const prueba = actual ? `${actual} ${p}` : p;
      if (this.medir(prueba, tam, negrita) > ancho && actual) {
        lineas.push(actual);
        actual = p;
      } else actual = prueba;
    }
    if (actual) lineas.push(actual);
    return lineas.length ? lineas : [""];
  }

  rect(x: number, y: number, w: number, h: number, o: { relleno?: Color; borde?: Color; grosor?: number; radio?: number } = {}) {
    const partes: string[] = ["q"];
    if (o.relleno) partes.push(`${rgb(o.relleno)} rg`);
    if (o.borde) partes.push(`${rgb(o.borde)} RG ${n(o.grosor ?? 0.6)} w`);
    const r = Math.min(o.radio ?? 0, w / 2, h / 2);
    if (r > 0) {
      const k = r * 0.5523;
      partes.push(
        `${n(x + r)} ${n(y)} m ${n(x + w - r)} ${n(y)} l ${n(x + w - r + k)} ${n(y)} ${n(x + w)} ${n(y + r - k)} ${n(x + w)} ${n(y + r)} c ` +
          `${n(x + w)} ${n(y + h - r)} l ${n(x + w)} ${n(y + h - r + k)} ${n(x + w - r + k)} ${n(y + h)} ${n(x + w - r)} ${n(y + h)} c ` +
          `${n(x + r)} ${n(y + h)} l ${n(x + r - k)} ${n(y + h)} ${n(x)} ${n(y + h - r + k)} ${n(x)} ${n(y + h - r)} c ` +
          `${n(x)} ${n(y + r)} l ${n(x)} ${n(y + r - k)} ${n(x + r - k)} ${n(y)} ${n(x + r)} ${n(y)} c h`,
      );
    } else partes.push(`${n(x)} ${n(y)} ${n(w)} ${n(h)} re`);
    partes.push(o.relleno && o.borde ? "B" : o.relleno ? "f" : "S", "Q");
    this.ops.push(partes.join(" "));
  }

  linea(x1: number, y1: number, x2: number, y2: number, color: Color = [0.8, 0.8, 0.8], grosor = 0.6) {
    this.ops.push(`q ${rgb(color)} RG ${n(grosor)} w ${n(x1)} ${n(y1)} m ${n(x2)} ${n(y2)} l S Q`);
  }

  /** Polígono relleno (p. ej. la corona del logotipo). */
  poligono(puntos: [number, number][], color: Color) {
    const [p0, ...resto] = puntos;
    this.ops.push(`q ${rgb(color)} rg ${n(p0[0])} ${n(p0[1])} m ${resto.map(([x, y]) => `${n(x)} ${n(y)} l`).join(" ")} h f Q`);
  }

  guardar(meta: { titulo: string; autor: string; fecha?: Date }): Uint8Array {
    const contenido = this.ops.join("\n");
    const f = meta.fecha ?? new Date();
    const fechaPdf = `D:${f.toISOString().replace(/[-:T]/g, "").slice(0, 14)}Z`;
    const objetos = [
      `<< /Type /Catalog /Pages 2 0 R >>`,
      `<< /Type /Pages /Kids [3 0 R] /Count 1 >>`,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n(this.ancho)} ${n(this.alto)}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>`,
      `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>`,
      `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>`,
      `<< /Length ${contenido.length} >>\nstream\n${contenido}\nendstream`,
      `<< /Title ${literal(aWinAnsi(meta.titulo))} /Author ${literal(aWinAnsi(meta.autor))} /Producer (Kings Riders Secretaria IA) /CreationDate (${fechaPdf}) >>`,
    ];
    let pdf = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
    const offsets: number[] = [];
    objetos.forEach((o, i) => {
      offsets.push(pdf.length);
      pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
    });
    const xref = pdf.length;
    pdf += `xref\n0 ${objetos.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
    pdf += `trailer\n<< /Size ${objetos.length + 1} /Root 1 0 R /Info 7 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    const bytes = new Uint8Array(pdf.length);
    for (let i = 0; i < pdf.length; i++) bytes[i] = pdf.charCodeAt(i) & 0xff;
    return bytes;
  }
}
