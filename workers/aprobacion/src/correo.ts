/**
 * Entrega de facturas por correo (RIDE en PDF + XML autorizado) desde la cuenta de Gmail del emisor, sin servicios de
 * pago: SMTP con TLS al puerto 465 mediante `connect()` de Cloudflare. La contraseña de aplicación se guarda cifrada
 * (AES-256-GCM con FIRMA_KEK) y nunca se muestra ni se devuelve.
 *
 * Cada envío queda registrado (tabla `envios`) con su resultado o error. Los fallos temporales se reintentan solos
 * (hasta 4 intentos) y cualquier factura se puede reenviar sin volver a facturar.
 * En el ambiente de PRUEBAS solo se permite enviar al correo de Xavier: ningún cliente recibe una factura de prueba.
 */
import { AMBIENTE, construirMime, correoValido, enviarSmtp, ErrorSmtp, formato, type DatosFactura, type MensajeCorreo } from "../../../packages/core/src";
import type { Env } from "./env";
import { auditar, emisorDe, obtenerSolicitud } from "./datos";
import { claveMaestra, cifrar, descifrar } from "./firma";
import { ahoraIso, aleatorioBase64Url } from "./util";

export interface ConfigCorreo {
  remitente: string;
  nombre: string;
  automatico: boolean;
}

const MAX_INTENTOS = 4;
const ESPERAS_MIN = [5, 30, 120];

export async function configCorreo(env: Env): Promise<(ConfigCorreo & { claveGuardada: boolean }) | null> {
  const r = await env.DB.prepare("SELECT clave, valor FROM configuracion WHERE clave IN ('correo','correo_clave')").all<{ clave: string; valor: string }>();
  const c = r.results.find((x) => x.clave === "correo");
  if (!c) return null;
  return { ...(JSON.parse(c.valor) as ConfigCorreo), claveGuardada: r.results.some((x) => x.clave === "correo_clave") };
}

export async function guardarConfigCorreo(env: Env, c: ConfigCorreo, claveApp: string | null, actor: string) {
  if (!correoValido(c.remitente)) throw new Error("Escribe una dirección de Gmail válida.");
  if (!c.nombre.trim() || c.nombre.length > 80 || /[\r\n<>"]/.test(c.nombre)) throw new Error("Nombre del remitente no válido.");
  const ahora = ahoraIso();
  const sentencias = [
    env.DB.prepare(
      `INSERT INTO configuracion (clave, valor, actualizado_en, actualizado_por) VALUES ('correo', ?, ?, ?)
       ON CONFLICT (clave) DO UPDATE SET valor = excluded.valor, actualizado_en = excluded.actualizado_en, actualizado_por = excluded.actualizado_por`,
    ).bind(JSON.stringify({ remitente: c.remitente, nombre: c.nombre.trim(), automatico: c.automatico }), ahora, actor),
  ];
  if (claveApp) {
    const limpia = claveApp.replace(/\s+/g, "");
    if (limpia.length < 8 || limpia.length > 100) throw new Error("La contraseña de aplicación no parece válida (Gmail da 16 letras).");
    const cifrada = await cifrar(await claveMaestra(env), new TextEncoder().encode(limpia), "correo-v1");
    let bin = "";
    for (const b of cifrada) bin += String.fromCharCode(b);
    sentencias.push(env.DB.prepare(
      `INSERT INTO configuracion (clave, valor, actualizado_en, actualizado_por) VALUES ('correo_clave', ?, ?, ?)
       ON CONFLICT (clave) DO UPDATE SET valor = excluded.valor, actualizado_en = excluded.actualizado_en, actualizado_por = excluded.actualizado_por`,
    ).bind(btoa(bin), ahora, actor));
  }
  await env.DB.batch(sentencias);
  await auditar(env, actor, "correo_configurado", null, { remitente: c.remitente, automatico: c.automatico, claveCambiada: !!claveApp });
}

async function claveApp(env: Env): Promise<string> {
  const r = await env.DB.prepare("SELECT valor FROM configuracion WHERE clave = 'correo_clave'").first<{ valor: string }>();
  if (!r) throw new ErrorSmtp("Falta configurar el correo (contraseña de aplicación).", 0, true);
  const bytes = Uint8Array.from(atob(r.valor), (c) => c.charCodeAt(0));
  return new TextDecoder().decode(await descifrar(await claveMaestra(env), bytes, "correo-v1"));
}

async function abrirSocket(env: Env) {
  // Importación diferida: el módulo solo existe en el runtime de Cloudflare (las pruebas unitarias corren en Node).
  const { connect } = await import("cloudflare:sockets");
  // Solo en local: servidor SMTP de prueba sin TLS (tests/smtp-prueba.mjs).
  if (env.ENTORNO === "local" && env.SMTP_LOCAL_PUERTO) return connect({ hostname: "127.0.0.1", port: Number(env.SMTP_LOCAL_PUERTO) });
  return connect({ hostname: "smtp.gmail.com", port: 465 }, { secureTransport: "on", allowHalfOpen: false });
}

/** En PRUEBAS solo se puede escribir a Xavier: un cliente jamás recibe una factura sin validez tributaria. */
export function destinatarioPermitido(env: Env, destinatario: string): string | null {
  if (!correoValido(destinatario)) return "La dirección de correo no es válida.";
  if (AMBIENTE === "1" && destinatario.toLowerCase() !== (env.ADMIN_EMAIL ?? "").toLowerCase()) {
    return "En el ambiente de PRUEBAS solo se envía a tu propio correo; los clientes recibirán sus facturas cuando se habilite producción.";
  }
  return null;
}

export async function encolarEnvio(env: Env, solicitudId: string, destinatario: string, motivo: "automatico" | "manual" | "reenvio", actor: string) {
  const s = await obtenerSolicitud(env, solicitudId);
  if (!s || s.estado !== "AUTORIZADA") return { ok: false as const, error: "Solo se envían facturas AUTORIZADAS." };
  const bloqueo = destinatarioPermitido(env, destinatario.trim());
  if (bloqueo) return { ok: false as const, error: bloqueo };
  const id = `ENV-${aleatorioBase64Url(9).replace(/[-_]/g, "x")}`;
  const ahora = ahoraIso();
  const r = await env.DB.prepare(
    `INSERT OR IGNORE INTO envios (id, solicitud_id, destinatario, motivo, estado, creado_en, actualizado_en, actor) VALUES (?,?,?,?, 'PENDIENTE', ?,?,?)`,
  ).bind(id, solicitudId, destinatario.trim(), motivo, ahora, ahora, actor).run();
  if (!r.meta.changes) return { ok: false as const, error: "Ya existe el envío automático de esta factura." };
  await auditar(env, actor, "envio_encolado", solicitudId, { envio: id, destinatario: destinatario.trim(), motivo });
  return { ok: true as const, id };
}

/** Tras autorizar: encola el envío automático al correo del cliente (si está activado). Nunca falla la emisión. */
export async function envioAutomatico(env: Env, solicitudId: string) {
  try {
    const c = await configCorreo(env);
    if (!c?.automatico || !c.claveGuardada) return;
    const s = await obtenerSolicitud(env, solicitudId);
    if (!s) return;
    const correo = (JSON.parse(s.datos_json) as DatosFactura).comprador.correo;
    if (correo && !destinatarioPermitido(env, correo)) await encolarEnvio(env, solicitudId, correo, "automatico", "sistema");
  } catch { /* el envío se puede hacer luego a mano */ }
}

interface Envio {
  id: string; solicitud_id: string; destinatario: string; estado: string; intentos: number;
}

async function documentoBytes(env: Env, clave: string, tipo: "pdf" | "xml"): Promise<Uint8Array | null> {
  const d = await env.DB.prepare("SELECT contenido FROM documentos WHERE clave_acceso=? AND tipo=?").bind(clave, tipo).first<{ contenido: ArrayBuffer | number[] }>();
  if (!d) return null;
  return d.contenido instanceof ArrayBuffer ? new Uint8Array(d.contenido) : Uint8Array.from(d.contenido);
}

/** Envía un correo registrado. Pensado para correr en su propia invocación (MOTOR.correo). */
export async function procesarEnvio(env: Env, envioId: string): Promise<string> {
  const reservado = await env.DB.prepare(
    `UPDATE envios SET estado='ENVIANDO', intentos = intentos + 1, actualizado_en=? WHERE id=? AND estado IN ('PENDIENTE','ERROR') AND intentos < ?`,
  ).bind(ahoraIso(), envioId, MAX_INTENTOS).run();
  if (!reservado.meta.changes) return "omitido";
  const v = (await env.DB.prepare("SELECT id, solicitud_id, destinatario, estado, intentos FROM envios WHERE id=?").bind(envioId).first<Envio>())!;
  try {
    const bloqueo = destinatarioPermitido(env, v.destinatario);
    if (bloqueo) throw new ErrorSmtp(bloqueo, 0, true);
    const c = await configCorreo(env);
    if (!c) throw new ErrorSmtp("Falta configurar el correo en el panel.", 0, true);
    const s = (await obtenerSolicitud(env, v.solicitud_id))!;
    const pdf = await documentoBytes(env, s.clave_acceso!, "pdf");
    const xml = await documentoBytes(env, s.clave_acceso!, "xml");
    if (!pdf || !xml) throw new ErrorSmtp("El RIDE o el XML aún no están listos; se reintentará.", 0, false);
    const emisor = await emisorDe(env);
    const datos = JSON.parse(s.datos_json) as DatosFactura;
    const numero = `${s.serie}-${String(s.secuencial).padStart(9, "0")}`;
    const pruebas = AMBIENTE === "1";
    const m: MensajeCorreo = {
      de: c.remitente,
      nombreDe: c.nombre,
      para: v.destinatario,
      asunto: `${pruebas ? "[PRUEBAS - SIN VALIDEZ TRIBUTARIA] " : ""}Factura ${numero} - ${emisor.nombreComercial || emisor.razonSocial}`,
      texto: [
        `Estimado/a ${datos.comprador.razonSocial}:`,
        "",
        `Adjuntamos su factura electrónica No. ${numero}, autorizada por el SRI${pruebas ? " (AMBIENTE DE PRUEBAS, SIN VALIDEZ TRIBUTARIA)" : ""}.`,
        "",
        `Fecha de emisión: ${datos.fechaEmision}`,
        `Valor total: $ ${formato(s.total_centavos)}`,
        `Número de autorización: ${s.numero_autorizacion}`,
        "",
        "Archivos adjuntos: RIDE (PDF) y comprobante electrónico autorizado (XML).",
        "Puede verificar la validez del comprobante en el portal del SRI con el número de autorización.",
        "",
        "Atentamente,",
        emisor.nombreComercial || emisor.razonSocial,
      ].join("\n"),
      adjuntos: [
        { nombre: `Factura-${numero}.pdf`, tipo: "application/pdf", datos: pdf },
        { nombre: `Factura-${numero}.xml`, tipo: "application/xml", datos: xml },
      ],
    };
    const mime = construirMime(m, new Date(), `${v.id}.${Date.now()}`);
    const final = await enviarSmtp(await abrirSocket(env), { usuario: c.remitente, clave: await claveApp(env) }, m, mime);
    await env.DB.prepare("UPDATE envios SET estado='ENVIADO', respuesta_servidor=?, ultimo_error=NULL, enviado_en=?, actualizado_en=? WHERE id=?")
      .bind(final.slice(0, 300), ahoraIso(), ahoraIso(), v.id).run();
    await auditar(env, "sistema", "envio_enviado", v.solicitud_id, { envio: v.id, destinatario: v.destinatario, respuesta: final.slice(0, 120) });
    return "ENVIADO";
  } catch (e) {
    const err = e as Error;
    const permanente = e instanceof ErrorSmtp && e.permanente;
    const espera = ESPERAS_MIN[Math.min(v.intentos - 1, ESPERAS_MIN.length - 1)];
    const proximo = permanente || v.intentos >= MAX_INTENTOS ? null : new Date(Date.now() + espera * 60_000).toISOString();
    await env.DB.prepare("UPDATE envios SET estado='ERROR', ultimo_error=?, proximo_intento=?, intentos = CASE WHEN ? THEN ? ELSE intentos END, actualizado_en=? WHERE id=?")
      .bind(err.message.slice(0, 500), proximo, permanente ? 1 : 0, MAX_INTENTOS, ahoraIso(), v.id).run();
    await auditar(env, "sistema", "envio_error", v.solicitud_id, { envio: v.id, error: err.message.slice(0, 200), reintento: proximo });
    return "ERROR";
  }
}

/** Cron: envía los pendientes y reintenta los errores temporales cuyo plazo venció (pocos por ronda). */
export async function procesarEnviosPendientes(env: Env) {
  // Un envío que quedó "ENVIANDO" más de 10 minutos (invocación interrumpida) vuelve a la cola.
  await env.DB.prepare("UPDATE envios SET estado='ERROR', ultimo_error='Envío interrumpido; se reintenta.', proximo_intento=? WHERE estado='ENVIANDO' AND actualizado_en < ?")
    .bind(ahoraIso(), new Date(Date.now() - 600_000).toISOString()).run();
  const r = await env.DB.prepare(
    `SELECT id FROM envios WHERE (estado='PENDIENTE') OR (estado='ERROR' AND intentos < ? AND proximo_intento IS NOT NULL AND proximo_intento < ?)
     ORDER BY creado_en LIMIT 5`,
  ).bind(MAX_INTENTOS, ahoraIso()).all<{ id: string }>();
  for (const { id } of r.results) await (env.MOTOR ? env.MOTOR.correo(id) : procesarEnvio(env, id));
}

export async function enviosDe(env: Env, solicitudId: string) {
  return (await env.DB.prepare("SELECT id, destinatario, motivo, estado, intentos, ultimo_error, respuesta_servidor, creado_en, enviado_en FROM envios WHERE solicitud_id=? ORDER BY creado_en DESC")
    .bind(solicitudId).all<{ id: string; destinatario: string; motivo: string; estado: string; intentos: number; ultimo_error: string | null; respuesta_servidor: string | null; creado_en: string; enviado_en: string | null }>()).results;
}
