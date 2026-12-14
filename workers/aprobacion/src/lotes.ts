/**
 * Facturación por lotes.
 *
 * Un lote agrupa varias facturas para revisarlas y aprobarlas juntas, pero cada factura sigue siendo una solicitud
 * independiente: su propia versión inmutable, su propio número secuencial (asignado en orden al procesarla), su propio
 * estado ante el SRI y sus propios RIDE y XML.
 *
 * Reglas de seguridad (iguales a las de una factura individual):
 * - Preparar o analizar un lote nunca emite. Claude solo puede preparar; aprobar exige la página privada, el inicio
 *   de sesión de Xavier (Cloudflare Access) y el enlace de un solo uso ligado a la versión exacta del lote.
 * - El proceso avanza factura por factura, una a la vez, y se detiene solo cuando seguir no es seguro.
 * - Plan gratuito: cada factura se procesa en su propia invocación (enlace MOTOR) y cada ronda tiene un tope de
 *   facturas y de tiempo; lo que falte lo continúa la siguiente ronda (página abierta o cron cada 2 minutos).
 */
import {
  aCentavos, AMBIENTE, crc32, detectarTipo, formato, FORMAS_PAGO, normalizarIdentificacion, numeroFactura, type DatosFactura, type FormaPago,
} from "../../../packages/core/src";
import type { Env } from "./env";
import {
  auditar, buscarClientes, faltaRegimen, construirVersion, emisorDe, ESTADOS_ACTIVOS, obtenerSolicitud, type Cliente, type Solicitud,
} from "./datos";
import { guardarRide, procesar } from "./emision";
import { aBytes, ahoraIso, aleatorioBase64Url, fechaEcuador, finDelDiaEcuador, iguales, jsonCanonico, sha256Hex } from "./util";

export const MAX_FACTURAS_LOTE = 100;
export const EN_CURSO = ["APROBADA", "FIRMADA", "ENVIADA", "RECIBIDA", "INCIERTO"] as const;
export const FALLIDAS = ["DEVUELTA", "NO_AUTORIZADA", "INCIERTO"] as const;
const NO_EMITIDAS = ["EXCLUIDA", "CORRECCION_SOLICITADA", "CANCELADA", "CADUCADA"];

export interface Lote {
  id: string;
  origen: string;
  nota: string | null;
  estado: string;
  cantidad: number;
  total_centavos: number;
  version_hash: string;
  token_hash: string | null;
  token_expira: string | null;
  token_usado: number;
  decision_id: string | null;
  decidido_en: string | null;
  proceso_hasta: string | null;
  pausa_hasta: string | null;
  pausa_motivo: string | null;
  creado_en: string;
  actualizado_en: string;
}

/** Una fila tal como la dicta Xavier o como viene del Excel (antes de validar). */
export interface FilaLote {
  /** Cédula, RUC o nombre del cliente. */
  cliente: string;
  valor?: string;
  formaPago?: string;
  descripcion?: string;
  descuento?: string;
}

/** Una factura ya resuelta, lista para el lote. */
export interface ItemLote {
  identificacion: string;
  precioUnitario: string;
  formaPago: FormaPago;
  descripcionAdicional: string;
  descuento?: string;
}

export function limpiarValor(v: string | undefined): string {
  return String(v ?? "").replace(/US\$|USD|\$|\s/gi, "").replace(/,(\d{1,2})$/, ".$1").replace(/,/g, "");
}

function montoValido(v: string): boolean {
  try {
    return aCentavos(v) > 0;
  } catch {
    return false;
  }
}

/** Clave para detectar duplicados: mismo cliente, mismo total y misma descripción. */
function claveDuplicado(identificacion: string, totalCentavos: number, descripcion: string) {
  return `${identificacion}|${totalCentavos}|${descripcion.trim().toLowerCase()}`;
}

export async function duplicadosExistentes(env: Env, ids: string[]) {
  if (!ids.length) return new Map<string, { id: string; estado: string }[]>();
  const unicos = [...new Set(ids)];
  const r = await env.DB.prepare(
    `SELECT id, identificacion, total_centavos, campo_valor, estado FROM solicitudes
     WHERE identificacion IN (${unicos.map(() => "?").join(",")}) AND estado IN (${ESTADOS_ACTIVOS.map(() => "?").join(",")})`,
  ).bind(...unicos, ...ESTADOS_ACTIVOS).all<{ id: string; identificacion: string; total_centavos: number; campo_valor: string; estado: string }>();
  const m = new Map<string, { id: string; estado: string }[]>();
  for (const s of r.results) {
    const k = claveDuplicado(s.identificacion, s.total_centavos, s.campo_valor);
    m.set(k, [...(m.get(k) ?? []), { id: s.id, estado: s.estado }]);
  }
  return m;
}

async function clientesPorId(env: Env, ids: string[]): Promise<Map<string, Cliente>> {
  const unicos = [...new Set(ids)].filter((x) => /^\d{10}(\d{3})?$/.test(x));
  const m = new Map<string, Cliente>();
  for (let i = 0; i < unicos.length; i += 90) {
    const parte = unicos.slice(i, i + 90);
    const r = await env.DB.prepare(`SELECT * FROM clientes WHERE identificacion IN (${parte.map(() => "?").join(",")})`).bind(...parte).all<Cliente>();
    for (const c of r.results) m.set(c.identificacion, c);
  }
  return m;
}

/**
 * Revisa un lote SIN crear nada: busca a cada cliente, detecta clientes nuevos, datos incompletos, nombres ambiguos
 * y posibles duplicados (con facturas existentes y dentro del mismo lote).
 */
export async function analizarLote(env: Env, filas: FilaLote[]) {
  if (!Array.isArray(filas) || !filas.length) return { ok: false as const, errores: ["El lote está vacío."] };
  if (filas.length > MAX_FACTURAS_LOTE) return { ok: false as const, errores: [`Máximo ${MAX_FACTURAS_LOTE} facturas por lote. Divide el lote.`] };
  const ids = filas.map((f) => normalizarIdentificacion(String(f.cliente ?? "")));
  const registrados = await clientesPorId(env, ids);
  const resultado = [];
  const vistos = new Map<string, number>();
  const candidatos: { i: number; clave: string }[] = [];
  for (let i = 0; i < filas.length; i++) {
    const f = filas[i];
    const problemas: string[] = [];
    let cliente: Cliente | null = null;
    let estado: "listo" | "cliente_nuevo" | "ambiguo" | "no_encontrado" | "identificacion_invalida" | "datos_incompletos" = "listo";
    const texto = String(f.cliente ?? "").trim();
    const id = ids[i];
    let coincidencias: { identificacion: string; nombre: string; deportista?: string | null }[] = [];
    if (!texto) {
      estado = "datos_incompletos";
      problemas.push("Falta el cliente (cédula, RUC o nombre).");
    } else if (/^\d+$/.test(id)) {
      if (!detectarTipo(id)) {
        estado = "identificacion_invalida";
        problemas.push(`La cédula o RUC ${id} no es válida según el dígito verificador oficial.`);
      } else {
        cliente = registrados.get(id) ?? null;
        if (!cliente) {
          estado = "cliente_nuevo";
          problemas.push(`El cliente ${id} no está registrado: pide a Xavier sus datos y confírmalos antes de registrarlo.`);
        }
      }
    } else {
      const r = await buscarClientes(env, texto);
      coincidencias = r.map((c) => ({ identificacion: c.identificacion, nombre: c.nombre, deportista: c.deportista }));
      if (r.length === 1) cliente = r[0];
      else if (r.length === 0) {
        estado = "no_encontrado";
        problemas.push(`No hay ningún cliente registrado como «${texto}». Puede ser un cliente nuevo: pide su cédula o RUC.`);
      } else {
        estado = "ambiguo";
        problemas.push(`«${texto}» coincide con ${r.length} clientes: confirma con Xavier cuál es (por cédula o RUC).`);
      }
    }
    const valor = limpiarValor(f.valor);
    const forma = String(f.formaPago ?? "").trim();
    const descripcion = String(f.descripcion ?? "").trim();
    const descuento = f.descuento ? limpiarValor(f.descuento) : undefined;
    const faltan: string[] = [];
    if (!valor) faltan.push("valor");
    else if (!montoValido(valor)) problemas.push(`Valor inválido: «${f.valor}».`);
    if (!forma) faltan.push("forma de pago real");
    else if (!(forma in FORMAS_PAGO)) problemas.push(`Forma de pago desconocida: «${forma}».`);
    if (!descripcion) faltan.push("descripción del campo adicional");
    if (descuento && (() => { try { aCentavos(descuento); return false; } catch { return true; } })()) problemas.push(`Descuento inválido: «${f.descuento}».`);
    if (faltan.length) problemas.push(`Falta: ${faltan.join(", ")} (pregúntalo a Xavier; no lo inventes).`);
    if (cliente && (!cliente.direccion?.trim() || !cliente.correo?.trim())) problemas.push("La ficha del cliente está incompleta (dirección o correo).");
    if (estado === "listo" && problemas.length) estado = "datos_incompletos";

    let total: number | null = null;
    if (cliente && montoValido(valor)) {
      try {
        total = aCentavos(valor) - (descuento ? aCentavos(descuento) : 0);
        if (total <= 0) {
          problemas.push("El descuento no puede ser igual o mayor que el valor.");
          estado = "datos_incompletos";
        }
      } catch { /* ya reportado */ }
    }
    let duplicadoEnLote: number | null = null;
    if (cliente && total !== null && descripcion) {
      const k = claveDuplicado(cliente.identificacion, total, descripcion);
      candidatos.push({ i, clave: k });
      if (vistos.has(k)) duplicadoEnLote = vistos.get(k)! + 1;
      else vistos.set(k, i);
    }
    resultado.push({
      fila: i + 1,
      estado,
      problemas,
      cliente: cliente
        ? { identificacion: cliente.identificacion, nombre: cliente.nombre, correo: cliente.correo, direccion: cliente.direccion, deportista: cliente.deportista ?? null }
        : null,
      coincidencias: estado === "ambiguo" ? coincidencias : undefined,
      factura: { valor: montoValido(valor) ? `$${formato(aCentavos(valor))}` : valor || null, formaPago: forma || null, descripcion: descripcion || null, descuento: descuento ?? null },
      duplicadoDeFila: duplicadoEnLote,
      posiblesDuplicados: [] as { id: string; estado: string }[],
    });
  }
  const existentes = await duplicadosExistentes(env, candidatos.map((c) => c.clave.split("|")[0]));
  for (const c of candidatos) resultado[c.i].posiblesDuplicados = existentes.get(c.clave) ?? [];
  const listos = resultado.filter((r) => r.estado === "listo");
  return {
    ok: true as const,
    resumen: {
      filas: filas.length,
      listas: listos.length,
      clientesNuevos: resultado.filter((r) => r.estado === "cliente_nuevo" || r.estado === "no_encontrado").length,
      ambiguas: resultado.filter((r) => r.estado === "ambiguo").length,
      conDatosIncompletos: resultado.filter((r) => r.estado === "datos_incompletos" || r.estado === "identificacion_invalida").length,
      posiblesDuplicados: resultado.filter((r) => r.duplicadoDeFila || r.posiblesDuplicados.length).length,
      totalListas: `$${formato(listos.reduce((s, r) => s + aCentavos(limpiarValor(String(r.factura.valor))) - (r.factura.descuento ? aCentavos(r.factura.descuento) : 0), 0))}`,
    },
    filas: resultado,
  };
}

/** Crea el lote y sus facturas PENDIENTES con un único enlace de aprobación. No emite nada. */
/**
 * Arma y valida las versiones de un grupo de facturas. Plan gratuito: se llama por partes de 20 a través de MOTOR,
 * cada parte en su propia invocación (≈0,15 ms de CPU por factura).
 */
export async function construirVersiones(env: Env, partes: { n: number; cliente: Cliente; item: ItemLote }[]) {
  const emisor = await emisorDe(env);
  const salida = [];
  for (const { n, cliente, item: it } of partes) {
    const c = await construirVersion(env, emisor, cliente, {
      precioUnitario: limpiarValor(it.precioUnitario), formaPago: it.formaPago, descripcionAdicional: it.descripcionAdicional,
      descuento: it.descuento ? limpiarValor(it.descuento) : undefined,
    });
    salida.push(c.ok
      ? { n, ok: true as const, datos: c.datos, datosJson: c.datosJson, versionHash: c.versionHash, total: c.totales.total }
      : { n, ok: false as const, errores: c.errores.map((e) => `Factura ${n + 1} (${cliente.nombre}): ${e}`) });
  }
  return salida;
}
const POR_INVOCACION = 20;

export async function prepararLote(env: Env, items: ItemLote[], origen: string, nota: string | undefined, actor: string) {
  if (!Array.isArray(items) || !items.length) return { ok: false as const, errores: ["El lote está vacío."] };
  if (items.length > MAX_FACTURAS_LOTE) return { ok: false as const, errores: [`Máximo ${MAX_FACTURAS_LOTE} facturas por lote. Divide el lote.`] };
  if (!["texto", "voz", "excel"].includes(origen)) return { ok: false as const, errores: ["Origen inválido (texto, voz o excel)."] };
  const sinRegimen = await faltaRegimen(env);
  if (sinRegimen) return { ok: false as const, errores: [sinRegimen] };
  const registrados = await clientesPorId(env, items.map((i) => normalizarIdentificacion(String(i.identificacion ?? ""))));
  const errores: string[] = [];
  const pendientes: { n: number; cliente: Cliente; item: ItemLote }[] = [];
  for (let n = 0; n < items.length; n++) {
    const it = items[n];
    const cliente = registrados.get(normalizarIdentificacion(String(it.identificacion ?? "")));
    if (!cliente) errores.push(`Factura ${n + 1}: el cliente ${it.identificacion} no está registrado. Regístralo primero con sus datos confirmados.`);
    else pendientes.push({ n, cliente, item: it });
  }
  const versiones = [];
  for (let i = 0; i < pendientes.length; i += POR_INVOCACION) {
    const parte = pendientes.slice(i, i + POR_INVOCACION);
    const r = env.MOTOR ? await env.MOTOR.versiones(parte) : await construirVersiones(env, parte);
    for (const v of r) {
      if (!v.ok) errores.push(...v.errores);
      else versiones.push({ ...v, cliente: pendientes.find((p) => p.n === v.n)!.cliente });
    }
  }
  // Todo o nada: un lote con errores no se crea (Xavier revisa siempre el lote completo).
  if (errores.length) return { ok: false as const, errores };

  const existentes = await duplicadosExistentes(env, versiones.map((v) => v.cliente.identificacion));
  const vistos = new Map<string, number>();
  const ahora = ahoraIso();
  const fecha = fechaEcuador();
  const sufijo = () => aleatorioBase64Url(6).replace(/[-_]/g, "x").toUpperCase();
  const loteId = `LOTE-${fecha.split("/").reverse().join("")}-${sufijo()}`;
  const expira = new Date(Math.min(Date.now() + 12 * 3600_000, finDelDiaEcuador(fecha).getTime())).toISOString();
  const facturas = versiones.map((v) => {
    const k = claveDuplicado(v.cliente.identificacion, v.total, v.datos.campoAdicionalValor);
    const enLote = vistos.has(k) ? vistos.get(k)! + 1 : null;
    if (!vistos.has(k)) vistos.set(k, v.n);
    return {
      id: `FAC-${fecha.split("/").reverse().join("")}-${sufijo()}`,
      orden: v.n + 1,
      cliente: v.cliente,
      datos: v.datos,
      datosJson: v.datosJson,
      versionHash: v.versionHash,
      total: v.total,
      duplicadoDeFila: enLote,
      posiblesDuplicados: existentes.get(k) ?? [],
    };
  });
  const total = facturas.reduce((s, f) => s + f.total, 0);
  const versionLote = await sha256Hex(jsonCanonico(facturas.map((f) => [f.orden, f.id, f.versionHash])));
  const token = aleatorioBase64Url(32);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO lotes (id, origen, nota, estado, cantidad, total_centavos, version_hash, token_hash, token_expira, creado_en, actualizado_en)
       VALUES (?,?,?,'PENDIENTE',?,?,?,?,?,?,?)`,
    ).bind(loteId, origen, nota?.slice(0, 500) ?? null, facturas.length, total, versionLote, await sha256Hex(token), expira, ahora, ahora),
    ...facturas.map((f) =>
      env.DB.prepare(
        // Sin enlace propio (token_hash NULL): se deciden únicamente desde la página del lote.
        `INSERT INTO solicitudes (id, identificacion, datos_json, version_hash, total_centavos, campo_valor, estado, token_expira, creado_en, actualizado_en, lote_id, lote_orden, ambiente)
         VALUES (?,?,?,?,?,?,'PENDIENTE',?,?,?,?,?,?)`,
      ).bind(f.id, f.cliente.identificacion, f.datosJson, f.versionHash, f.total, f.datos.campoAdicionalValor, expira, ahora, ahora, loteId, f.orden, AMBIENTE)),
  ]);
  await auditar(env, actor, "lote_preparado", null, {
    lote: loteId, origen, cantidad: facturas.length, total, versionLote,
    duplicados: facturas.filter((f) => f.duplicadoDeFila || f.posiblesDuplicados.length).map((f) => f.id),
  });
  const base = (env.URL_PUBLICA ?? "").replace(/\/$/, "");
  return {
    ok: true as const,
    id: loteId,
    estado: "PENDIENTE DE APROBACIÓN — FACTURAS NO EMITIDAS",
    enlaceAprobacion: `${base}/lotes/${loteId}#t=${token}`,
    expira,
    cantidad: facturas.length,
    total: `$${formato(total)}`,
    comunes: await comunesLote(env),
    facturas: facturas.map((f) => ({
      n: f.orden,
      solicitud: f.id,
      cliente: f.cliente.nombre,
      identificacion: f.cliente.identificacion,
      correo: f.cliente.correo,
      valor: `$${formato(f.total)}`,
      formaPago: `${f.datos.formaPago} — ${FORMAS_PAGO[f.datos.formaPago]}`,
      descripcion: f.datos.campoAdicionalValor,
      descuento: f.datos.descuento !== "0.00" ? `$${f.datos.descuento}` : null,
      posibleDuplicado: f.duplicadoDeFila
        ? `repite la factura ${f.duplicadoDeFila} de este lote`
        : f.posiblesDuplicados.length ? `ya existe ${f.posiblesDuplicados.map((d) => `${d.id} (${d.estado})`).join(", ")}` : null,
    })),
  };
}

/** Datos que son iguales para todas las facturas del lote. */
export async function comunesLote(env: Env): Promise<Record<string, string>> {
  const emisor = await emisorDe(env);
  return {
    "Fecha de emisión": fechaEcuador(),
    "Nombre comercial": emisor.nombreComercial,
    "Establecimiento": emisor.estab,
    "Punto de emisión": `${emisor.ptoEmi} (propuesto, pendiente de validación tributaria)`,
    "Código y descripción": "0001 — ENSEÑANZA",
    "Cantidad": "1 por factura",
    "Impuestos": "IVA 0% · ICE $0.00 · Propina: no",
    "Campo adicional": "Enseñanza y clases de ciclismo",
    "Guía de remisión": "(vacía)",
    "Ambiente": AMBIENTE === "2" ? "PRODUCCIÓN (facturas con validez tributaria)" : "PRUEBAS (sin validez tributaria)",
  };
}

export async function obtenerLote(env: Env, id: string): Promise<Lote | null> {
  return env.DB.prepare("SELECT * FROM lotes WHERE id = ?").bind(id).first<Lote>();
}

export type FilaLoteDb = Pick<Solicitud,
  "id" | "identificacion" | "estado" | "total_centavos" | "campo_valor" | "secuencial" | "clave_acceso" | "ultimo_error" | "motivo" | "lote_orden" | "corrige_a" | "datos_json" | "version_hash" | "numero_autorizacion"
>;

export async function facturasDelLote(env: Env, loteId: string): Promise<FilaLoteDb[]> {
  return (await env.DB.prepare(
    `SELECT id, identificacion, estado, total_centavos, campo_valor, secuencial, clave_acceso, ultimo_error, motivo, lote_orden, corrige_a, datos_json, version_hash, numero_autorizacion
     FROM solicitudes WHERE lote_id = ? ORDER BY lote_orden, creado_en`,
  ).bind(loteId).all<FilaLoteDb>()).results;
}

/** Resumen final: autorizadas, rechazadas, pendientes y no emitidas. Las reemplazadas por una corrección no cuentan. */
export function resumir(facturas: Pick<Solicitud, "estado" | "total_centavos">[]) {
  const vigentes = facturas.filter((f) => f.estado !== "REEMPLAZADA");
  const por = (estados: readonly string[]) => vigentes.filter((f) => estados.includes(f.estado));
  const autorizadas = por(["AUTORIZADA"]);
  const rechazadas = por(["DEVUELTA", "NO_AUTORIZADA"]);
  const pendientes = por([...EN_CURSO, "PENDIENTE"]);
  const noEmitidas = por(NO_EMITIDAS);
  return {
    facturas: vigentes.length,
    autorizadas: autorizadas.length,
    rechazadas: rechazadas.length,
    pendientes: pendientes.length,
    porAprobar: por(["PENDIENTE"]).length,
    enProceso: por(EN_CURSO).length,
    noEmitidas: noEmitidas.length,
    totalAutorizado: `$${formato(autorizadas.reduce((s, f) => s + f.total_centavos, 0))}`,
    totalLote: `$${formato(vigentes.reduce((s, f) => s + f.total_centavos, 0))}`,
  };
}

export type DecisionFactura = "aprobar" | "corregir" | "excluir";

/**
 * Decisión de Xavier sobre el lote, en una sola transacción y de un solo uso.
 * - accion "aprobar": aplica la decisión individual de CADA factura (aprobar, corregir o excluir).
 * - accion "cancelar": cancela todas las facturas del lote.
 */
export async function decidirLote(
  env: Env, loteId: string, token: string, version: string, accion: "aprobar" | "cancelar",
  decisiones: Record<string, { decision: DecisionFactura; motivo?: string }>, actor: string,
) {
  const lote = await obtenerLote(env, loteId);
  if (!lote) return { ok: false as const, error: "El lote no existe." };
  if (lote.estado !== "PENDIENTE") return { ok: false as const, error: `Este lote ya no está pendiente (estado: ${lote.estado}).` };
  if (lote.token_usado) return { ok: false as const, error: "Este enlace ya fue utilizado." };
  const ahora = ahoraIso();
  if (!lote.token_expira || lote.token_expira < ahora) {
    await caducarLotes(env);
    return { ok: false as const, error: "El enlace caducó. Pide una nueva previsualización del lote." };
  }
  if (!lote.token_hash || !iguales(await sha256Hex(token), lote.token_hash)) return { ok: false as const, error: "Enlace inválido." };
  if (!iguales(version, lote.version_hash)) return { ok: false as const, error: "El lote cambió desde que lo abriste. Recarga y revisa de nuevo." };

  const facturas = (await facturasDelLote(env, loteId)).filter((f) => f.estado === "PENDIENTE");
  const nuevoEstado: Record<string, { estado: string; motivo: string | null }> = {};
  if (accion === "cancelar") {
    for (const f of facturas) nuevoEstado[f.id] = { estado: "CANCELADA", motivo: "Lote cancelado por Xavier" };
  } else {
    for (const f of facturas) {
      const d = decisiones[f.id];
      if (!d || !["aprobar", "corregir", "excluir"].includes(d.decision)) {
        return { ok: false as const, error: `Falta la decisión de la factura ${f.lote_orden}. Recarga la página y revisa de nuevo.` };
      }
      if (d.decision === "corregir" && !d.motivo?.trim()) return { ok: false as const, error: `Indica qué hay que corregir en la factura ${f.lote_orden}.` };
      nuevoEstado[f.id] = {
        estado: d.decision === "aprobar" ? "APROBADA" : d.decision === "corregir" ? "CORRECCION_SOLICITADA" : "EXCLUIDA",
        motivo: d.decision === "aprobar" ? null : (d.motivo?.trim() || (d.decision === "excluir" ? "Excluida del lote por Xavier" : null))?.slice(0, 1000) ?? null,
      };
    }
  }
  const aprobadas = Object.values(nuevoEstado).filter((x) => x.estado === "APROBADA").length;
  if (accion === "aprobar" && !aprobadas) return { ok: false as const, error: "No marcaste ninguna factura para aprobar." };
  const estadoLote = accion === "cancelar" ? "CANCELADO" : aprobadas ? "EN_PROCESO" : "TERMINADO";
  const decisionId = aleatorioBase64Url(16);

  // Transacción: el lote pasa a decidido solo si el enlace sigue sin usar; cada factura cambia solo si ese mismo
  // registro de decisión quedó guardado (decision_id). Si otro dispositivo decidió antes, no cambia nada.
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE lotes SET estado=?, token_usado=1, decision_id=?, decidido_en=?, actualizado_en=?
       WHERE id=? AND estado='PENDIENTE' AND token_usado=0 AND token_hash=? AND version_hash=? AND token_expira > ?`,
    ).bind(estadoLote, decisionId, ahora, ahora, loteId, lote.token_hash, version, ahora),
    ...Object.entries(nuevoEstado).map(([id, d]) =>
      env.DB.prepare(
        `UPDATE solicitudes SET estado=?, motivo=?, token_usado=1, decidido_en=?, actualizado_en=?
         WHERE id=? AND lote_id=? AND estado='PENDIENTE' AND EXISTS (SELECT 1 FROM lotes WHERE id=? AND decision_id=?)`,
      ).bind(d.estado, d.motivo, ahora, ahora, id, loteId, loteId, decisionId)),
  ]);
  const despues = await obtenerLote(env, loteId);
  if (despues?.decision_id !== decisionId) return { ok: false as const, error: "No se pudo registrar la decisión (el enlace ya se usó)." };
  await auditar(env, actor, accion === "cancelar" ? "lote_cancelado" : "lote_decidido", null, {
    lote: loteId, version, decisiones: Object.fromEntries(Object.entries(nuevoEstado).map(([id, d]) => [id, d.estado])),
  });
  const accionDe = (e: string) => (e === "APROBADA" ? "aprobar" : e === "CORRECCION_SOLICITADA" ? "corregir" : e === "EXCLUIDA" ? "excluir" : "cancelar");
  await env.DB.batch(Object.entries(nuevoEstado).map(([id, d]) =>
    env.DB.prepare("INSERT INTO auditoria (en, actor, accion, solicitud_id, detalle) VALUES (?,?,?,?,?)")
      .bind(ahoraIso(), actor, `decision_${accionDe(d.estado)}`, id, JSON.stringify({ lote: loteId, motivo: d.motivo }))));
  return { ok: true as const, estado: estadoLote, aprobadas };
}

/** Código del primer mensaje de error del SRI guardado en `ultimo_error` (p. ej. "35"). */
export function codigoError(ultimoError: string | null): string | null {
  if (!ultimoError) return null;
  try {
    const m = JSON.parse(ultimoError) as { identificador?: string }[];
    return Array.isArray(m) && m[0]?.identificador ? String(m[0].identificador) : null;
  } catch {
    return null;
  }
}

export type Continuacion =
  | { accion: "continuar" }
  | { accion: "esperar"; segundos: number; motivo: string } // pausa automática
  | { accion: "detener"; motivo: string }; // solo Xavier reanuda

/**
 * ¿Es seguro seguir con la siguiente factura? Se decide con el resultado de la que acaba de procesarse.
 * - Autorizada, o recibida y esperando al SRI: seguir.
 * - Rechazada (devuelta / no autorizada) por primera vez: seguir; la falla es de esa factura.
 * - Dos rechazos SEGUIDOS con el mismo código: el problema probablemente es general (RUC, firma, establecimiento);
 *   se detiene para no gastar más números y espera la revisión de Xavier.
 * - Sin conexión con el SRI (estado incierto) o error interno: pausa automática y reintento más tarde, primero
 *   consultando al SRI.
 */
export function decidirContinuacion(estado: string, ultimoError: string | null, codigoRechazoAnterior: string | null): Continuacion {
  if (estado === "AUTORIZADA" || estado === "RECIBIDA" || estado === "ENVIADA") return { accion: "continuar" };
  if (estado === "DEVUELTA" || estado === "NO_AUTORIZADA") {
    const c = codigoError(ultimoError);
    if (c && c === codigoRechazoAnterior) {
      return { accion: "detener", motivo: `El SRI rechazó dos facturas seguidas con el mismo motivo (código ${c}). Revisa antes de continuar.` };
    }
    return { accion: "continuar" };
  }
  if (estado === "INCIERTO") return { accion: "esperar", segundos: 120, motivo: "Sin conexión con el SRI. Se reintentará consultando primero al SRI." };
  return { accion: "esperar", segundos: 300, motivo: `Error interno: ${(ultimoError ?? "desconocido").slice(0, 200)}` };
}

/** Una factura tarda ≈3–10 s (firma, envío, autorización y RIDE). */
const RESERVA_MS = 45_000;

/**
 * Avanza un lote aprobado, factura por factura y en orden, con un tope de facturas y de tiempo por ronda.
 * Solo un proceso a la vez por lote (reserva en `proceso_hasta`).
 */
export async function avanzarLote(env: Env, loteId: string, opciones: { maxFacturas?: number; maxMs?: number } = {}) {
  const maxFacturas = opciones.maxFacturas ?? 5;
  const maxMs = opciones.maxMs ?? 14_000;
  const inicio = Date.now();
  const ahora = new Date();
  const reserva = await env.DB.prepare(
    `UPDATE lotes SET proceso_hasta=? WHERE id=? AND estado='EN_PROCESO' AND pausa_motivo IS NULL
     AND (proceso_hasta IS NULL OR proceso_hasta < ?) AND (pausa_hasta IS NULL OR pausa_hasta < ?)`,
  ).bind(new Date(ahora.getTime() + RESERVA_MS).toISOString(), loteId, ahora.toISOString(), ahora.toISOString()).run();
  if (reserva.meta.changes !== 1) return { procesadas: 0, reservado: false };

  let procesadas = 0;
  let rechazoAnterior: string | null = null;
  try {
    while (procesadas < maxFacturas && Date.now() - inicio < maxMs) {
      // La reserva se renueva factura por factura: si la plataforma corta esta ronda (p. ej. el límite de 30 s de
      // waitUntil), otra ronda puede retomar el lote en menos de un minuto.
      if (procesadas) await env.DB.prepare("UPDATE lotes SET proceso_hasta=? WHERE id=?").bind(new Date(Date.now() + RESERVA_MS).toISOString(), loteId).run();
      const sig = await env.DB.prepare(
        `SELECT id FROM solicitudes WHERE lote_id=? AND estado IN (${EN_CURSO.map(() => "?").join(",")})
         AND (proximo_intento IS NULL OR proximo_intento < ?) ORDER BY lote_orden LIMIT 1`,
      ).bind(loteId, ...EN_CURSO, ahoraIso()).first<{ id: string }>();
      if (!sig) break;
      const r = env.MOTOR ? await env.MOTOR.procesar(sig.id) : await procesarResumen(env, sig.id);
      procesadas++;
      if (!r) continue;
      const c = decidirContinuacion(r.estado, r.ultimo_error, rechazoAnterior);
      rechazoAnterior = r.estado === "DEVUELTA" || r.estado === "NO_AUTORIZADA" ? codigoError(r.ultimo_error) : null;
      if (c.accion === "esperar") {
        await env.DB.prepare("UPDATE lotes SET pausa_hasta=?, actualizado_en=? WHERE id=?")
          .bind(new Date(Date.now() + c.segundos * 1000).toISOString(), ahoraIso(), loteId).run();
        await auditar(env, "sistema", "lote_en_pausa", sig.id, { lote: loteId, motivo: c.motivo });
        break;
      }
      if (c.accion === "detener") {
        await env.DB.prepare("UPDATE lotes SET pausa_motivo=?, actualizado_en=? WHERE id=?").bind(c.motivo, ahoraIso(), loteId).run();
        await auditar(env, "sistema", "lote_detenido", sig.id, { lote: loteId, motivo: c.motivo });
        break;
      }
    }
  } finally {
    await cerrarSiTermino(env, loteId);
    await env.DB.prepare("UPDATE lotes SET proceso_hasta=NULL WHERE id=?").bind(loteId).run();
  }
  return { procesadas, reservado: true };
}

/** Versión liviana de `procesar` para el enlace MOTOR: devuelve solo el estado (no el XML firmado). */
export async function procesarResumen(env: Env, id: string) {
  const s = await procesar(env, id);
  return s ? { estado: s.estado, ultimo_error: s.ultimo_error } : null;
}

async function cerrarSiTermino(env: Env, loteId: string) {
  const r = await env.DB.prepare(
    `SELECT count(*) AS n FROM solicitudes WHERE lote_id=? AND estado IN (${EN_CURSO.map(() => "?").join(",")}, 'PENDIENTE')`,
  ).bind(loteId, ...EN_CURSO).first<{ n: number }>();
  if (r && r.n === 0) {
    const u = await env.DB.prepare("UPDATE lotes SET estado='TERMINADO', pausa_hasta=NULL, actualizado_en=? WHERE id=? AND estado='EN_PROCESO'").bind(ahoraIso(), loteId).run();
    if (u.meta.changes === 1) await auditar(env, "sistema", "lote_terminado", null, { lote: loteId, resumen: resumir(await facturasDelLote(env, loteId)) });
  }
}

/** Cron: continúa los lotes en proceso (pocos por ronda para cuidar los límites del plan gratuito). */
export async function avanzarLotesPendientes(env: Env) {
  const r = await env.DB.prepare(
    "SELECT id FROM lotes WHERE estado='EN_PROCESO' AND pausa_motivo IS NULL AND (pausa_hasta IS NULL OR pausa_hasta < ?) ORDER BY creado_en LIMIT 3",
  ).bind(ahoraIso()).all<{ id: string }>();
  for (const { id } of r.results) await avanzarLote(env, id, { maxFacturas: 15, maxMs: 90_000 });
}

export async function caducarLotes(env: Env) {
  const ahora = ahoraIso();
  await env.DB.batch([
    env.DB.prepare("UPDATE solicitudes SET estado='CADUCADA', token_usado=1, actualizado_en=? WHERE estado='PENDIENTE' AND token_expira < ?").bind(ahora, ahora),
    env.DB.prepare("UPDATE lotes SET estado='CADUCADO', token_usado=1, actualizado_en=? WHERE estado='PENDIENTE' AND token_expira < ?").bind(ahora, ahora),
  ]);
}

/**
 * Reintenta SOLO las facturas fallidas (devueltas, no autorizadas o con conexión interrumpida). No cambia su número
 * ni su XML firmado: pasan a "incierto" y el proceso consulta PRIMERO al SRI; solo si el SRI no tiene el comprobante
 * se reenvía el mismo XML (misma clave de acceso). Solo Xavier puede pedirlo, desde la página privada.
 */
export async function reintentarFallidas(env: Env, filtro: { loteId?: string; solicitudId?: string }, actor: string) {
  const ahora = ahoraIso();
  const donde = filtro.loteId ? "lote_id = ?" : "id = ?";
  const valor = filtro.loteId ?? filtro.solicitudId;
  const r = await env.DB.prepare(
    `UPDATE solicitudes SET estado='INCIERTO', proximo_intento=NULL, actualizado_en=?
     WHERE ${donde} AND estado IN ('DEVUELTA','NO_AUTORIZADA','INCIERTO') AND clave_acceso IS NOT NULL AND xml_firmado IS NOT NULL`,
  ).bind(ahora, valor).run();
  // Errores internos antes de firmar: solo se adelanta el próximo intento.
  const r2 = await env.DB.prepare(
    `UPDATE solicitudes SET proximo_intento=NULL, actualizado_en=? WHERE ${donde} AND estado IN ('APROBADA','FIRMADA') AND ultimo_error IS NOT NULL`,
  ).bind(ahora, valor).run();
  let loteId = filtro.loteId ?? null;
  if (!loteId && filtro.solicitudId) loteId = (await obtenerSolicitud(env, filtro.solicitudId))?.lote_id ?? null;
  if (loteId) {
    await env.DB.prepare("UPDATE lotes SET estado='EN_PROCESO', pausa_hasta=NULL, pausa_motivo=NULL, actualizado_en=? WHERE id=? AND estado IN ('EN_PROCESO','TERMINADO')")
      .bind(ahora, loteId).run();
  }
  const n = r.meta.changes + r2.meta.changes;
  await auditar(env, actor, "reintento_fallidas", filtro.solicitudId ?? null, { lote: loteId, facturas: n });
  return { facturas: n, loteId };
}

export async function reanudarLote(env: Env, loteId: string, actor: string) {
  const r = await env.DB.prepare("UPDATE lotes SET pausa_motivo=NULL, pausa_hasta=NULL, actualizado_en=? WHERE id=? AND estado='EN_PROCESO'").bind(ahoraIso(), loteId).run();
  if (r.meta.changes) await auditar(env, actor, "lote_reanudado", null, { lote: loteId });
  return r.meta.changes === 1;
}

export async function listarLotes(env: Env, limite = 20) {
  return (await env.DB.prepare(
    "SELECT id, origen, estado, cantidad, total_centavos, pausa_motivo, creado_en, decidido_en FROM lotes ORDER BY creado_en DESC LIMIT ?",
  ).bind(Math.min(limite, 100)).all()).results;
}

/** Estado del lote para la secretaría (sin datos que permitan aprobar). */
export async function consultarLote(env: Env, loteId: string) {
  const lote = await obtenerLote(env, loteId);
  if (!lote) return null;
  const emisor = await emisorDe(env);
  const facturas = await facturasDelLote(env, loteId);
  const base = (env.URL_PUBLICA ?? "").replace(/\/$/, "");
  const res = resumir(facturas);
  return {
    id: lote.id,
    estado: lote.estado,
    descripcionEstado: descripcionLote(lote, res),
    pausa: lote.pausa_motivo ?? (lote.pausa_hasta && lote.pausa_hasta > ahoraIso() ? "Pausa automática: se reintentará solo, consultando primero al SRI." : null),
    resumen: res,
    enlace: `${base}/lotes/${lote.id}`,
    zip: res.autorizadas ? `${base}/lotes/${lote.id}/zip` : null,
    facturas: facturas.map((f) => {
      const d = JSON.parse(f.datos_json) as DatosFactura;
      return {
        n: f.lote_orden,
        solicitud: f.id,
        cliente: d.comprador.razonSocial,
        identificacion: f.identificacion,
        valor: `$${formato(f.total_centavos)}`,
        descripcion: f.campo_valor,
        estado: f.estado,
        numero: f.secuencial ? numeroFactura(emisor, f.secuencial) : null,
        corrigeA: f.corrige_a,
        motivo: ["CORRECCION_SOLICITADA", "EXCLUIDA"].includes(f.estado) ? f.motivo : null,
        error: ["DEVUELTA", "NO_AUTORIZADA", "INCIERTO"].includes(f.estado) ? f.ultimo_error?.slice(0, 300) : null,
        documentos: f.estado === "AUTORIZADA" ? { pdf: `${base}/documento/${f.clave_acceso}/pdf`, xml: `${base}/documento/${f.clave_acceso}/xml` } : null,
      };
    }),
  };
}

export function descripcionLote(lote: Pick<Lote, "estado" | "pausa_motivo">, r: ReturnType<typeof resumir>): string {
  switch (lote.estado) {
    case "PENDIENTE": return "PENDIENTE DE APROBACIÓN — FACTURAS NO EMITIDAS";
    case "CANCELADO": return "LOTE CANCELADO — NINGUNA FACTURA EMITIDA";
    case "CADUCADO": return "ENLACE CADUCADO — NINGUNA FACTURA EMITIDA";
    case "EN_PROCESO": return lote.pausa_motivo ? "LOTE DETENIDO — REQUIERE TU REVISIÓN" : `EMITIENDO: ${r.autorizadas} DE ${r.autorizadas + r.rechazadas + r.enProceso} AUTORIZADAS`;
    case "TERMINADO": return `LOTE TERMINADO: ${r.autorizadas} AUTORIZADAS · ${r.rechazadas} RECHAZADAS · ${r.pendientes} PENDIENTES`;
    default: return lote.estado;
  }
}

/** Nombre seguro y ordenado para cada archivo dentro del ZIP. */
export function nombreEnZip(ruta: string, orden: number | null): string {
  const partes = ruta.split("/");
  const archivo = partes.pop()!;
  return `${String(orden ?? 0).padStart(3, "0")}_${partes.at(-1)}_${archivo}`.replace(/[^A-Za-z0-9._-]/g, "_");
}

/** Lee un documento autorizado (regenera el RIDE si falta) y calcula su CRC-32. Corre en su propia invocación. */
export async function leerArchivo(env: Env, clave: string, tipo: "pdf" | "xml") {
  if (!/^\d{49}$/.test(clave) || !["pdf", "xml"].includes(tipo)) return null;
  const leer = () => env.DB.prepare("SELECT ruta, contenido FROM documentos WHERE clave_acceso=? AND tipo=?").bind(clave, tipo).first<{ ruta: string; contenido: unknown }>();
  let d = await leer();
  if (!d && tipo === "pdf") {
    const s = await env.DB.prepare("SELECT id FROM solicitudes WHERE clave_acceso=? AND estado='AUTORIZADA'").bind(clave).first<{ id: string }>();
    if (s) {
      await guardarRide(env, (await obtenerSolicitud(env, s.id))!);
      d = await leer();
    }
  }
  if (!d) return null;
  const datos = aBytes(d.contenido);
  return { ruta: d.ruta, datos, crc: crc32(datos) };
}

/** Resumen del lote en CSV (se abre en Excel o Numbers). */
export async function resumenCsv(env: Env, facturas: FilaLoteDb[]): Promise<string> {
  const emisor = await emisorDe(env);
  const celda = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const filas = [["N", "Cliente", "Identificación", "Valor", "Descripción", "Estado", "Número", "Clave de acceso", "Autorización", "Detalle"]];
  for (const f of facturas.filter((x) => x.estado !== "REEMPLAZADA")) {
    const d = JSON.parse(f.datos_json) as DatosFactura;
    filas.push([
      String(f.lote_orden ?? ""), d.comprador.razonSocial, f.identificacion, formato(f.total_centavos), f.campo_valor, f.estado,
      f.secuencial ? numeroFactura(emisor, f.secuencial) : "", f.clave_acceso ?? "", f.numero_autorizacion ?? "",
      ["DEVUELTA", "NO_AUTORIZADA", "INCIERTO"].includes(f.estado) ? (f.ultimo_error ?? "").slice(0, 300) : f.motivo ?? "",
    ]);
  }
  return "﻿" + filas.map((r) => r.map(celda).join(";")).join("\r\n") + "\r\n";
}
