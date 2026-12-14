/** Servidor SMTP de PRUEBA (solo local, sin TLS) para el e2e: guarda cada mensaje en un archivo .eml. */
import { createServer } from "node:net";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [puerto = "2525", dir = "/tmp/kr/smtp"] = process.argv.slice(2);
const USUARIO = "club.ficticio@example.com";
const CLAVE = "abcdefghijklmnop";
mkdirSync(dir, { recursive: true });
let n = 0;
createServer((s) => {
  let buf = "";
  let enDatos = false;
  let rcpt = "";
  const w = (l) => s.write(l + "\r\n");
  w("220 smtp-prueba ESMTP");
  s.on("data", (d) => {
    buf += d.toString("latin1");
    for (;;) {
      if (enDatos) {
        const fin = buf.indexOf("\r\n.\r\n");
        if (fin < 0) return;
        const msg = buf.slice(0, fin + 2);
        buf = buf.slice(fin + 5);
        enDatos = false;
        n++;
        writeFileSync(join(dir, `${String(n).padStart(3, "0")}-${rcpt}.eml`), msg, "latin1");
        w(`250 2.0.0 OK id-prueba-${n}`);
        continue;
      }
      const i = buf.indexOf("\r\n");
      if (i < 0) return;
      const l = buf.slice(0, i);
      buf = buf.slice(i + 2);
      if (/^EHLO /i.test(l)) { s.write("250-smtp-prueba\r\n250 AUTH PLAIN\r\n"); }
      else if (/^AUTH PLAIN /i.test(l)) {
        const [, u, c] = Buffer.from(l.slice(11), "base64").toString().split("\0");
        w(u === USUARIO && c === CLAVE ? "235 2.7.0 Accepted" : "535 5.7.8 Username and Password not accepted");
      } else if (/^MAIL FROM:/i.test(l)) w("250 2.1.0 OK");
      else if (/^RCPT TO:<(.+)>/i.test(l)) { rcpt = /<(.+)>/.exec(l)[1]; w(rcpt.includes("rebota") ? "550 5.1.1 No such user" : "250 2.1.5 OK"); }
      else if (/^DATA$/i.test(l)) { enDatos = true; w("354 Go ahead"); }
      else if (/^QUIT$/i.test(l)) { w("221 2.0.0 Bye"); s.end(); return; }
      else w("502 5.5.1 Unrecognized command");
    }
  });
  s.on("error", () => {});
}).listen(Number(puerto), "127.0.0.1");
