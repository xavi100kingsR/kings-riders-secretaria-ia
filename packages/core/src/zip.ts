/**
 * Archivo ZIP mínimo (método "store", sin compresión): los PDF y XML ya son pequeños y así cada archivo cuesta solo
 * un CRC-32, lo que permite armar el ZIP de un lote de 50 o 100 facturas dentro del límite de CPU del plan gratuito.
 * El CRC de cada archivo se calcula en una invocación aparte (ver Motor.archivo) y aquí solo se ensamblan las piezas.
 */

const TABLA_CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(datos: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < datos.length; i++) c = TABLA_CRC[(c ^ datos[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export interface EntradaZip {
  nombre: string;
  datos: Uint8Array;
  /** CRC-32 ya calculado (opcional: si falta se calcula aquí). */
  crc?: number;
  fecha?: Date;
}

function fechaDos(d: Date): { hora: number; fecha: number } {
  // Hora local de Ecuador (UTC-05:00) para que coincida con la del RIDE.
  const l = new Date(d.getTime() - 5 * 3600_000);
  return {
    hora: (l.getUTCHours() << 11) | (l.getUTCMinutes() << 5) | Math.floor(l.getUTCSeconds() / 2),
    fecha: ((Math.max(l.getUTCFullYear(), 1980) - 1980) << 9) | ((l.getUTCMonth() + 1) << 5) | l.getUTCDate(),
  };
}

export function crearZip(entradas: EntradaZip[]): Uint8Array<ArrayBuffer> {
  const enc = new TextEncoder();
  const piezas = entradas.map((e) => {
    const nombre = enc.encode(e.nombre.replace(/^\/+/, "").replace(/\.\.+/g, "."));
    return { nombre, datos: e.datos, crc: e.crc ?? crc32(e.datos), ...fechaDos(e.fecha ?? new Date()) };
  });
  const tamLocal = piezas.reduce((s, p) => s + 30 + p.nombre.length + p.datos.length, 0);
  const tamCentral = piezas.reduce((s, p) => s + 46 + p.nombre.length, 0);
  if (tamLocal + tamCentral + 22 > 0xffffffff || piezas.length > 0xffff) throw new Error("ZIP demasiado grande.");
  const out = new Uint8Array(tamLocal + tamCentral + 22);
  const v = new DataView(out.buffer);
  let o = 0;
  const desplazamientos: number[] = [];
  for (const p of piezas) {
    desplazamientos.push(o);
    v.setUint32(o, 0x04034b50, true);
    v.setUint16(o + 4, 20, true); // versión necesaria
    v.setUint16(o + 6, 0x0800, true); // nombres en UTF-8
    v.setUint16(o + 8, 0, true); // sin compresión
    v.setUint16(o + 10, p.hora, true);
    v.setUint16(o + 12, p.fecha, true);
    v.setUint32(o + 14, p.crc, true);
    v.setUint32(o + 18, p.datos.length, true);
    v.setUint32(o + 22, p.datos.length, true);
    v.setUint16(o + 26, p.nombre.length, true);
    v.setUint16(o + 28, 0, true);
    out.set(p.nombre, o + 30);
    out.set(p.datos, o + 30 + p.nombre.length);
    o += 30 + p.nombre.length + p.datos.length;
  }
  const inicioCentral = o;
  piezas.forEach((p, i) => {
    v.setUint32(o, 0x02014b50, true);
    v.setUint16(o + 4, 20, true);
    v.setUint16(o + 6, 20, true);
    v.setUint16(o + 8, 0x0800, true);
    v.setUint16(o + 10, 0, true);
    v.setUint16(o + 12, p.hora, true);
    v.setUint16(o + 14, p.fecha, true);
    v.setUint32(o + 16, p.crc, true);
    v.setUint32(o + 20, p.datos.length, true);
    v.setUint32(o + 24, p.datos.length, true);
    v.setUint16(o + 28, p.nombre.length, true);
    // extra, comentario, disco, atributos internos: 0
    v.setUint32(o + 38, 0, true); // atributos externos
    v.setUint32(o + 42, desplazamientos[i], true);
    out.set(p.nombre, o + 46);
    o += 46 + p.nombre.length;
  });
  v.setUint32(o, 0x06054b50, true);
  v.setUint16(o + 8, piezas.length, true);
  v.setUint16(o + 10, piezas.length, true);
  v.setUint32(o + 12, o - inicioCentral, true);
  v.setUint32(o + 16, inicioCentral, true);
  return out;
}
