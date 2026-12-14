/**
 * Correo saliente sin servicios de pago: mensaje MIME (texto + adjuntos PDF y XML) y un cliente SMTP mínimo que
 * funciona sobre cualquier socket (en Cloudflare, `connect()` de cloudflare:sockets con TLS implícito al 465).
 * Pensado para la cuenta de Gmail del propio emisor con una «contraseña de aplicación»: los clientes reciben la
 * factura desde la dirección habitual del club y el mensaje queda en «Enviados».
 */

export interface Adjunto {
  nombre: string;
  tipo: string; // application/pdf, application/xml
  datos: Uint8Array;
}

export interface MensajeCorreo {
  de: string;
  nombreDe: string;
  para: string;
  asunto: string;
  texto: string;
  adjuntos: Adjunto[];
}

const CORREO_VALIDO = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/;
export function correoValido(c: string): boolean {
  return CORREO_VALIDO.test(c) && c.length <= 254;
}

function b64(datos: Uint8Array): string {
  let s = "";
  for (let i = 0; i < datos.length; i += 0x8000) s += String.fromCharCode(...datos.subarray(i, i + 0x8000));
  return btoa(s);
}
const lineas76 = (s: string) => s.replace(/.{1,76}/g, "$&\r\n");
const utf8b64 = (s: string) => b64(new TextEncoder().encode(s));
/** Encabezado con caracteres no ASCII (RFC 2047). */
function encabezado(s: string): string {
  return /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${utf8b64(s)}?=`;
}
function nombreArchivo(s: string): string {
  return s.replace(/[^A-Za-z0-9._-]/g, "_");
}

/** Construye el mensaje MIME completo (CRLF). `fecha` e `id` se pasan para que el resultado sea verificable. */
export function construirMime(m: MensajeCorreo, fecha: Date, idMensaje: string): string {
  for (const c of [m.de, m.para]) if (!correoValido(c)) throw new Error(`Dirección de correo no válida: ${c}`);
  if (/[\r\n]/.test(m.asunto + m.nombreDe)) throw new Error("Encabezado no válido.");
  const limite = `=_kr_${idMensaje.replace(/[^A-Za-z0-9]/g, "")}`;
  const dominio = m.de.split("@")[1];
  const partes = [
    `From: ${encabezado(m.nombreDe)} <${m.de}>`,
    `To: <${m.para}>`,
    `Subject: ${encabezado(m.asunto)}`,
    `Date: ${fecha.toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${idMensaje}@${dominio}>`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${limite}"`,
    "",
    `--${limite}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    lineas76(utf8b64(m.texto.replace(/\r?\n/g, "\r\n"))),
  ];
  for (const a of m.adjuntos) {
    const n = nombreArchivo(a.nombre);
    partes.push(
      `--${limite}`,
      `Content-Type: ${a.tipo}; name="${n}"`,
      "Content-Transfer-Encoding: base64",
      `Content-Disposition: attachment; filename="${n}"`,
      "",
      lineas76(b64(a.datos)),
    );
  }
  partes.push(`--${limite}--`, "");
  return partes.join("\r\n");
}

/** Socket mínimo: el de cloudflare:sockets (o uno equivalente en pruebas). */
export interface SocketSmtp {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  close(): Promise<void> | void;
}

export interface CuentaSmtp {
  usuario: string;
  clave: string;
}

export class ErrorSmtp extends Error {
  constructor(message: string, readonly codigo: number, readonly permanente: boolean) {
    super(message);
  }
}

/**
 * Envía un mensaje por SMTP (AUTH PLAIN). Devuelve la respuesta final del servidor (p. ej. "250 2.0.0 OK … - gsmtp"),
 * que se guarda como comprobante del envío. Errores 5xx son permanentes; 4xx y de red, temporales.
 */
export async function enviarSmtp(socket: SocketSmtp, cuenta: CuentaSmtp, m: MensajeCorreo, mime: string, timeoutMs = 20000): Promise<string> {
  const lector = socket.readable.getReader();
  const escritor = socket.writable.getWriter();
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  let buffer = "";
  const limite = Date.now() + timeoutMs;

  async function respuesta(): Promise<{ codigo: number; texto: string }> {
    const lineas: string[] = [];
    for (;;) {
      const fin = buffer.indexOf("\r\n");
      if (fin >= 0) {
        const l = buffer.slice(0, fin);
        buffer = buffer.slice(fin + 2);
        lineas.push(l);
        if (/^\d{3} /.test(l) || /^\d{3}$/.test(l)) return { codigo: Number(l.slice(0, 3)), texto: lineas.join("\n") };
        continue;
      }
      const resta = limite - Date.now();
      if (resta <= 0) throw new ErrorSmtp("Tiempo de espera agotado con el servidor de correo.", 0, false);
      let t: ReturnType<typeof setTimeout> | undefined;
      const { value, done } = await Promise.race([
        lector.read(),
        new Promise<never>((_, rechazar) => { t = setTimeout(() => rechazar(new ErrorSmtp("Tiempo de espera agotado con el servidor de correo.", 0, false)), resta); }),
      ]).finally(() => clearTimeout(t));
      if (done) throw new ErrorSmtp("El servidor de correo cerró la conexión.", 0, false);
      buffer += dec.decode(value, { stream: true });
    }
  }
  async function comando(linea: string | null, esperado: number[], ocultar = false) {
    if (linea !== null) await escritor.write(enc.encode(linea + "\r\n"));
    const r = await respuesta();
    if (!esperado.includes(r.codigo)) {
      const det = ocultar ? `${r.codigo}` : r.texto;
      throw new ErrorSmtp(`El servidor de correo respondió: ${det.slice(0, 300)}`, r.codigo, r.codigo >= 500);
    }
    return r.texto;
  }

  try {
    await comando(null, [220]);
    await comando(`EHLO ${m.de.split("@")[1]}`, [250]);
    const plano = enc.encode(`\0${cuenta.usuario}\0${cuenta.clave}`);
    await comando(`AUTH PLAIN ${b64(plano)}`, [235], true);
    await comando(`MAIL FROM:<${m.de}>`, [250]);
    await comando(`RCPT TO:<${m.para}>`, [250, 251]);
    await comando("DATA", [354]);
    // "Dot-stuffing": una línea que empieza con "." se duplica.
    const cuerpo = mime.replace(/\r\n\./g, "\r\n..");
    await escritor.write(enc.encode(cuerpo.endsWith("\r\n") ? cuerpo : cuerpo + "\r\n"));
    const final = await comando(".", [250]);
    try { await escritor.write(enc.encode("QUIT\r\n")); } catch { /* sin importancia */ }
    return final;
  } finally {
    try { lector.releaseLock(); escritor.releaseLock(); await socket.close(); } catch { /* cerrado */ }
  }
}
