/**
 * Decisión de Xavier y emisión. Solo se llega aquí desde la interfaz autenticada (Cloudflare Access),
 * nunca desde el conector MCP. Cada paso es idempotente: ante un corte de red se consulta el estado
 * en el SRI antes de reenviar, y nunca se asigna un segundo número a la misma solicitud.
 */
import {
  construirFacturaXml, firmarComprobante, enviarComprobante, consultarAutorizacion, generarRide, numeroFactura, claveDeFactura,
  ErrorConexionSri, PRODUCCION_HABILITADA, AMBIENTE, type ResultadoAutorizacion, type DatosFactura,
} from "../../../packages/core/src";
import type { Env } from "./env";
import { auditar, emisorDe, obtenerSolicitud, type Solicitud } from "./datos";
import { obtenerCertificado } from "./firma";
import { envioAutomatico } from "./correo";
import { ahoraIso, iguales, sha256Hex } from "./util";

export type Decision = "aprobar" | "corregir" | "cancelar";

export async function decidir(env: Env, id: string, token: string, versionHash: string, decision: Decision, actor: string, motivo?: string) {
  const s = await obtenerSolicitud(env, id);
  if (!s) return { ok: false, error: "La solicitud no existe." };
  if (s.estado !== "PENDIENTE") return { ok: false, error: `Esta solicitud ya no está pendiente (estado: ${s.estado}).` };
  if (s.token_usado) return { ok: false, error: "Este enlace ya fue utilizado." };
  if (!s.token_expira || new Date(s.token_expira) < new Date()) {
    await env.DB.prepare("UPDATE solicitudes SET estado='CADUCADA', token_usado=1, actualizado_en=? WHERE id=? AND estado='PENDIENTE'").bind(ahoraIso(), id).run();
    await auditar(env, actor, "solicitud_caducada", id);
    return { ok: false, error: "El enlace caducó. Pide una nueva previsualización." };
  }
  if (!s.token_hash || !iguales(await sha256Hex(token), s.token_hash)) return { ok: false, error: "Enlace inválido." };
  if (!iguales(versionHash, s.version_hash)) return { ok: false, error: "La factura cambió desde que la abriste. Recarga y revisa de nuevo." };

  const nuevoEstado = decision === "aprobar" ? "APROBADA" : decision === "corregir" ? "CORRECCION_SOLICITADA" : "CANCELADA";
  // Transición atómica y de un solo uso.
  const r = await env.DB.prepare(
    `UPDATE solicitudes SET estado=?, token_usado=1, decidido_en=?, actualizado_en=?, motivo=?
     WHERE id=? AND estado='PENDIENTE' AND token_usado=0 AND token_hash=? AND version_hash=? AND token_expira > ?`,
  ).bind(nuevoEstado, ahoraIso(), ahoraIso(), motivo?.slice(0, 1000) ?? null, id, s.token_hash, versionHash, ahoraIso()).run();
  if (r.meta.changes !== 1) return { ok: false, error: "No se pudo registrar la decisión (el enlace ya se usó)." };
  await auditar(env, actor, `decision_${decision}`, id, { versionHash, motivo: motivo ?? null });
  return { ok: true, estado: nuevoEstado };
}

/** Reserva la solicitud para procesarla (evita que el cron y la aprobación trabajen a la vez). */
async function reservar(env: Env, id: string, segundos = 90): Promise<boolean> {
  const ahora = new Date();
  const r = await env.DB.prepare(
    "UPDATE solicitudes SET proximo_intento=? WHERE id=? AND (proximo_intento IS NULL OR proximo_intento < ?)",
  ).bind(new Date(ahora.getTime() + segundos * 1000).toISOString(), id, ahora.toISOString()).run();
  return r.meta.changes === 1;
}

async function liberar(env: Env, id: string, enSegundos: number) {
  await env.DB.prepare("UPDATE solicitudes SET proximo_intento=? WHERE id=?").bind(new Date(Date.now() + enSegundos * 1000).toISOString(), id).run();
}

async function asignarNumeracion(env: Env, s: Solicitud): Promise<Solicitud> {
  if (s.secuencial !== null) return s;
  const emisor = await emisorDe(env);
  const serie = `${emisor.estab}-${emisor.ptoEmi}`;
  const codigo = String(crypto.getRandomValues(new Uint32Array(1))[0] % 100_000_000).padStart(8, "0");
  // Numeración independiente por ambiente: el contador de PRUEBAS nunca consume números de PRODUCCIÓN.
  if (s.ambiente !== AMBIENTE) throw new Error(`La solicitud es del ambiente ${s.ambiente} y el sistema está en el ambiente ${AMBIENTE}.`);
  await env.DB.prepare("INSERT OR IGNORE INTO secuenciales (ambiente, serie, siguiente) VALUES (?, ?, 1)").bind(AMBIENTE, serie).run();
  // Transacción: incrementa el contador y lo asigna a la solicitud, o no hace nada.
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE secuenciales SET siguiente = siguiente + 1 WHERE ambiente = ?3 AND serie = ?1
       AND EXISTS (SELECT 1 FROM solicitudes WHERE id = ?2 AND secuencial IS NULL AND estado = 'APROBADA')`,
    ).bind(serie, s.id, AMBIENTE),
    env.DB.prepare(
      `UPDATE solicitudes SET serie = ?1, secuencial = (SELECT siguiente - 1 FROM secuenciales WHERE ambiente = ?5 AND serie = ?1), codigo_numerico = ?3, actualizado_en = ?4
       WHERE id = ?2 AND secuencial IS NULL AND estado = 'APROBADA'`,
    ).bind(serie, s.id, codigo, ahoraIso(), AMBIENTE),
  ]);
  const n = (await obtenerSolicitud(env, s.id))!;
  if (n.secuencial === null) throw new Error("No se pudo asignar el secuencial.");
  const datos = JSON.parse(n.datos_json) as DatosFactura;
  const clave = claveDeFactura(emisor, datos, { secuencial: n.secuencial, codigoNumerico: n.codigo_numerico! });
  await env.DB.prepare("UPDATE solicitudes SET clave_acceso=? WHERE id=? AND clave_acceso IS NULL").bind(clave, s.id).run();
  await auditar(env, "sistema", "numeracion_asignada", s.id, { numero: numeroFactura(emisor, n.secuencial), clave });
  return (await obtenerSolicitud(env, s.id))!;
}

async function firmar(env: Env, s: Solicitud): Promise<Solicitud> {
  if (s.xml_firmado) return s;
  const emisor = await emisorDe(env);
  const datos = JSON.parse(s.datos_json) as DatosFactura;
  const { xml, claveAcceso } = construirFacturaXml(emisor, datos, { secuencial: s.secuencial!, codigoNumerico: s.codigo_numerico! });
  if (claveAcceso !== s.clave_acceso) throw new Error("Clave de acceso inconsistente.");
  const firmado = await firmarComprobante(xml, await obtenerCertificado(env));
  await env.DB.prepare("UPDATE solicitudes SET xml_firmado=?, estado='FIRMADA', actualizado_en=? WHERE id=? AND xml_firmado IS NULL")
    .bind(firmado, ahoraIso(), s.id).run();
  await auditar(env, "sistema", "comprobante_firmado", s.id);
  return (await obtenerSolicitud(env, s.id))!;
}

export function opcionesSri(env: Env) {
  return env.ENTORNO === "local" && env.SRI_URL_LOCAL ? { baseUrl: env.SRI_URL_LOCAL, entorno: "local" } : {};
}

async function cambiarEstado(env: Env, id: string, estado: string, error?: string | null, extra: Record<string, string | null> = {}) {
  const cols = Object.keys(extra);
  await env.DB.prepare(
    `UPDATE solicitudes SET estado=?, ultimo_error=?, actualizado_en=?, intentos = intentos + 1${cols.map((c) => `, ${c}=?`).join("")} WHERE id=?`,
  ).bind(estado, error ?? null, ahoraIso(), ...cols.map((c) => extra[c]), id).run();
}

async function rutaDocumento(env: Env, s: Solicitud): Promise<string> {
  const datos = JSON.parse(s.datos_json) as DatosFactura;
  const [, mm, aaaa] = datos.fechaEmision.split("/");
  return `${aaaa}/${mm}/${s.identificacion}/${numeroFactura(await emisorDe(env), s.secuencial!)}`;
}

/** Guarda la respuesta SOAP original del SRI (evidencia inmutable). Nunca impide continuar. */
async function registrarRespuesta(env: Env, clave: string, operacion: "recepcion" | "autorizacion", estado: string, respuesta: string) {
  try {
    await env.DB.prepare("INSERT INTO respuestas_sri (clave_acceso, ambiente, operacion, estado, respuesta, sha256, en) VALUES (?,?,?,?,?,?,?)")
      .bind(clave, AMBIENTE, operacion, estado, respuesta, await sha256Hex(new TextEncoder().encode(respuesta)), ahoraIso()).run();
  } catch { /* la evidencia es adicional: un fallo aquí no detiene la factura */ }
}

async function guardarXmlAutorizado(env: Env, s: Solicitud, xmlAutorizado: string) {
  const xmlBytes = new TextEncoder().encode(xmlAutorizado);
  await env.DB.prepare("INSERT OR IGNORE INTO documentos (clave_acceso, tipo, ruta, contenido, sha256, creado_en) VALUES (?,?,?,?,?,?)")
    .bind(s.clave_acceso, "xml", `${await rutaDocumento(env, s)}.xml`, xmlBytes, await sha256Hex(xmlBytes), ahoraIso()).run();
}

/** Genera y guarda el RIDE. Se puede regenerar siempre a partir de la solicitud autorizada (p. ej. tras restaurar). */
export async function guardarRide(env: Env, s: Solicitud): Promise<Uint8Array> {
  if (s.estado !== "AUTORIZADA" || !s.numero_autorizacion) throw new Error("La factura no está autorizada.");
  const emisor = await emisorDe(env);
  const datos = JSON.parse(s.datos_json) as DatosFactura;
  const pdf = await generarRide({
    emisor, factura: datos, numero: numeroFactura(emisor, s.secuencial!), claveAcceso: s.clave_acceso!,
    numeroAutorizacion: s.numero_autorizacion, fechaAutorizacion: s.fecha_autorizacion ?? "", ambiente: AMBIENTE === "1" ? "PRUEBAS" : "PRODUCCIÓN",
  });
  await env.DB.prepare("INSERT OR IGNORE INTO documentos (clave_acceso, tipo, ruta, contenido, sha256, creado_en) VALUES (?,?,?,?,?,?)")
    .bind(s.clave_acceso, "pdf", `${await rutaDocumento(env, s)}.pdf`, pdf, await sha256Hex(pdf), ahoraIso()).run();
  return pdf;
}

const EN_CURSO = ["APROBADA", "FIRMADA", "ENVIADA", "RECIBIDA", "INCIERTO"];

/** Ejecuta un único paso de la emisión. Ver `procesar`. Devuelve true si queda otro paso inmediato. */
export async function pasoEmision(env: Env, id: string): Promise<boolean> {
  if (PRODUCCION_HABILITADA as boolean) throw new Error("Configuración inesperada: producción no debe estar habilitada en esta fase.");
  let s = await obtenerSolicitud(env, id);
  if (!s) return false;
  if (s.estado === "AUTORIZADA") {
    // Último paso, aparte: el RIDE (PDF) se genera en su propia invocación.
    if (s.clave_acceso && !(await env.DB.prepare("SELECT 1 FROM documentos WHERE clave_acceso=? AND tipo='pdf'").bind(s.clave_acceso).first())) {
      await guardarRide(env, s);
      await envioAutomatico(env, s.id); // queda en cola; lo envía el motor de correo en otra invocación
    }
    return false;
  }
  if (!EN_CURSO.includes(s.estado)) return false;
  try {
    if (s.secuencial === null) {
      await asignarNumeracion(env, s);
      return true;
    }
    if (!s.xml_firmado) {
      await firmar(env, s);
      return true;
    }
    const sri = opcionesSri(env);

    // Si hubo un intento previo, primero se consulta: jamás se reenvía a ciegas.
    if (s.estado !== "FIRMADA" || s.intentos > 0) {
      const a = await consultarAutorizacion(s.clave_acceso!, sri);
      await registrarRespuesta(env, s.clave_acceso!, "autorizacion", a.estado, a.respuesta);
      if (a.estado === "AUTORIZADO") return await finalizar(env, s, a);
      if (a.estado === "NO AUTORIZADO") {
        await cambiarEstado(env, id, "NO_AUTORIZADA", JSON.stringify(a.mensajes));
        await auditar(env, "sistema", "no_autorizada", id, a.mensajes);
        return false;
      }
      if (a.estado === "EN PROCESAMIENTO" || s.estado === "RECIBIDA") {
        await liberar(env, id, 60);
        return false;
      }
      // SIN RESPUESTA: el SRI no tiene el comprobante, se puede enviar el MISMO XML (misma clave).
    }

    await cambiarEstado(env, id, "ENVIADA");
    const r = await enviarComprobante(s.xml_firmado!, sri);
    await registrarRespuesta(env, s.clave_acceso!, "recepcion", r.estado, r.respuesta);
    if (r.estado === "DEVUELTA" && !r.claveYaRegistrada && !r.enProcesamiento) {
      await cambiarEstado(env, id, "DEVUELTA", JSON.stringify(r.mensajes));
      await auditar(env, "sistema", "devuelta", id, r.mensajes);
      return false;
    }
    await cambiarEstado(env, id, "RECIBIDA");
    await auditar(env, "sistema", "recibida", id);

    await new Promise((res) => setTimeout(res, 2500));
    const a = await consultarAutorizacion(s.clave_acceso!, sri);
    await registrarRespuesta(env, s.clave_acceso!, "autorizacion", a.estado, a.respuesta);
    if (a.estado === "AUTORIZADO") return await finalizar(env, s, a);
    if (a.estado === "NO AUTORIZADO") {
      await cambiarEstado(env, id, "NO_AUTORIZADA", JSON.stringify(a.mensajes));
      await auditar(env, "sistema", "no_autorizada", id, a.mensajes);
      return false;
    }
    await liberar(env, id, 30);
    return false;
  } catch (e) {
    const msg = (e as Error).message;
    if (e instanceof ErrorConexionSri) {
      await cambiarEstado(env, id, "INCIERTO", msg);
      await auditar(env, "sistema", "estado_incierto", id, { error: msg });
      await liberar(env, id, 120);
    } else {
      await env.DB.prepare("UPDATE solicitudes SET ultimo_error=?, actualizado_en=? WHERE id=?").bind(msg, ahoraIso(), id).run();
      await auditar(env, "sistema", "error_proceso", id, { error: msg });
      await liberar(env, id, 300);
    }
    return false;
  }
}

/**
 * Avanza la solicitud tanto como sea posible. Seguro de llamar varias veces.
 * Plan gratuito de Cloudflare (10 ms de CPU por invocación): cada paso (numerar, firmar, SRI, RIDE) corre en
 * una invocación distinta a través del enlace `MOTOR` (el propio Worker, RPC no expuesto a internet).
 * Este orquestador casi no usa CPU: solo espera.
 */
export async function procesar(env: Env, id: string, paso: (id: string) => Promise<boolean> = (i) => (env.MOTOR ? env.MOTOR.paso(i) : pasoEmision(env, i))): Promise<Solicitud | null> {
  const s = await obtenerSolicitud(env, id);
  if (!s) return null;
  if (EN_CURSO.includes(s.estado)) {
    if (!(await reservar(env, id))) return s;
  } else if (s.estado !== "AUTORIZADA") return s;
  for (let i = 0; i < 6; i++) if (!(await paso(id))) break;
  return obtenerSolicitud(env, id);
}

async function finalizar(env: Env, s: Solicitud, a: Extract<ResultadoAutorizacion, { estado: "AUTORIZADO" }>): Promise<boolean> {
  // Verificaciones de evidencia: lo que el SRI autorizó es exactamente lo que se firmó, en el ambiente esperado.
  const mismoComprobante = !!s.xml_firmado && a.comprobante.trim() === s.xml_firmado.trim();
  const ambienteEsperado = AMBIENTE === "1" ? "PRUEBAS" : "PRODUCCIÓN";
  await guardarXmlAutorizado(env, s, a.xmlAutorizado);
  await cambiarEstado(env, s.id, "AUTORIZADA", null, { numero_autorizacion: a.numeroAutorizacion, fecha_autorizacion: a.fechaAutorizacion });
  await auditar(env, "sistema", "autorizada", s.id, {
    numeroAutorizacion: a.numeroAutorizacion, fechaAutorizacion: a.fechaAutorizacion, ambienteSri: a.ambiente,
    comprobanteIdenticoAlFirmado: mismoComprobante, ambienteCorrecto: a.ambiente.toUpperCase().startsWith(ambienteEsperado.slice(0, 6)),
  });
  return true; // queda el RIDE, en otra invocación
}

/** Tarea periódica: continúa solicitudes aprobadas que quedaron a medias. */
export async function procesarPendientes(env: Env) {
  const r = await env.DB.prepare(
    // Solo estados en curso (índice por estado): no recorre las facturas ya autorizadas, para cuidar la cuota
    // diaria de lecturas de D1. Un RIDE que faltara se genera al abrirlo.
    // Las facturas de un lote en proceso las avanza el propio lote, en orden (ver lotes.ts).
    `SELECT id FROM solicitudes WHERE estado IN ('APROBADA','FIRMADA','ENVIADA','RECIBIDA','INCIERTO')
     AND (proximo_intento IS NULL OR proximo_intento < ?)
     AND (lote_id IS NULL OR lote_id NOT IN (SELECT id FROM lotes WHERE estado = 'EN_PROCESO'))
     ORDER BY creado_en LIMIT 10`,
  ).bind(ahoraIso()).all<{ id: string }>();
  for (const { id } of r.results) await procesar(env, id);
}
