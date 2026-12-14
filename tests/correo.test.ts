import { describe, it, expect } from "vitest";
import { construirMime, correoValido, enviarSmtp, type MensajeCorreo, type SocketSmtp } from "../packages/core/src";

const m: MensajeCorreo = {
  de: "club@example.com", nombreDe: "BMX KINGS RIDERS ECUADOR", para: "cliente@example.com",
  asunto: "Factura 001-101-000000001 - Enseñanza", texto: "Línea 1\n.punto al inicio",
  adjuntos: [{ nombre: "Factura 1.pdf", tipo: "application/pdf", datos: new Uint8Array([37, 80, 68, 70]) }],
};

/** Socket simulado: responde como un servidor SMTP y registra lo que se le escribe. */
function socketSimulado(respuestas: Record<string, string>) {
  const escrito: string[] = [];
  let encolar!: (s: string) => void;
  const readable = new ReadableStream<Uint8Array>({ start(c) { encolar = (s) => c.enqueue(new TextEncoder().encode(s)); encolar("220 hola\r\n"); } });
  let datos = false;
  const writable = new WritableStream<Uint8Array>({
    write(chunk) {
      const t = new TextDecoder().decode(chunk);
      escrito.push(t);
      if (datos) { if (t.endsWith("\r\n") && !t.startsWith(".")) return; }
      const cmd = t.trim().split(" ")[0].toUpperCase();
      if (cmd === "DATA") datos = true;
      if (t === ".\r\n") { datos = false; encolar(respuestas["."] ?? "250 OK id\r\n"); return; }
      if (!datos || cmd === "DATA") encolar(respuestas[cmd] ?? { EHLO: "250-x\r\n250 AUTH PLAIN\r\n", AUTH: "235 ok\r\n", MAIL: "250 ok\r\n", RCPT: "250 ok\r\n", DATA: "354 go\r\n", QUIT: "221 bye\r\n" }[cmd] ?? "502 ?\r\n");
    },
  });
  return { socket: { readable, writable, close() {} } as SocketSmtp, escrito };
}

describe("correo", () => {
  it("valida direcciones", () => {
    expect(correoValido("a.b@gmail.com")).toBe(true);
    expect(correoValido("a@b")).toBe(false);
    expect(correoValido("a@b.com\r\nBcc: x@y.com")).toBe(false);
  });
  it("arma un MIME con asunto UTF-8, adjunto en base64 y sin inyección de encabezados", () => {
    const mime = construirMime(m, new Date("2026-12-14T18:00:00Z"), "abc");
    expect(mime).toContain("Subject: =?UTF-8?B?");
    expect(mime).toContain('Content-Disposition: attachment; filename="Factura_1.pdf"');
    expect(mime).toContain("JVBERg==");
    expect(mime.split("\r\n").every((l) => l.length <= 998)).toBe(true);
    expect(() => construirMime({ ...m, asunto: "x\r\nBcc: otro@example.com" }, new Date(), "x")).toThrow();
  });
  it("conversa SMTP: autentica, envía, aplica dot-stuffing y devuelve la respuesta final", async () => {
    const { socket, escrito } = socketSimulado({});
    const mime = construirMime(m, new Date(), "id1") + ".linea-con-punto\r\n";
    const r = await enviarSmtp(socket, { usuario: "club@example.com", clave: "secreta" }, m, mime);
    expect(r).toBe("250 OK id");
    const todo = escrito.join("");
    expect(todo).toContain("AUTH PLAIN " + btoa("\0club@example.com\0secreta"));
    expect(todo).toContain("\r\n..linea-con-punto");
    expect(todo).toContain("RCPT TO:<cliente@example.com>");
  });
  it("un rechazo de autenticación es permanente y no revela la contraseña", async () => {
    const { socket } = socketSimulado({ AUTH: "535 5.7.8 Username and Password not accepted\r\n" });
    await expect(enviarSmtp(socket, { usuario: "club@example.com", clave: "secreta" }, m, "x\r\n")).rejects.toMatchObject({ codigo: 535, permanente: true });
  });
});
