/** Acceso a la base de datos: clientes, solicitudes y auditoría. */
import { rucValido,
  calcularTotales, validarDatos, detectarTipo, normalizarIdentificacion, FORMAS_PAGO, CAMPO_ADICIONAL_ENSENANZA,
  aCentavos, formato, verificarEmisor, AMBIENTE, type DatosFactura, type Emisor, type FormaPago, type TipoIdentificacion,
} from "../../../packages/core/src";
import type { Env } from "./env";
import { ahoraIso, aleatorioBase64Url, fechaEcuador, finDelDiaEcuador, jsonCanonico, nuevoId, sha256Hex } from "./util";

export interface Cliente {
  identificacion: string;
  tipo: TipoIdentificacion;
  nombre: string;
  direccion: string;
  correo: string;
  telefono?: string | null;
  deportista?: string | null;
  notas?: string | null;
  creado_en?: string;
  actualizado_en?: string;
}

export const ESTADOS_ACTIVOS = ["PENDIENTE", "APROBADA", "FIRMADA", "ENVIADA", "RECIBIDA", "INCIERTO", "AUTORIZADA"] as const;

let cacheEmisor: { en: number; emisor: Emisor | null } | undefined;

/**
 * Datos del emisor. Fuente principal: la configuración que Xavier carga en el panel protegido (tabla
 * `configuracion`, nunca en GitHub ni en el chat). Respaldo: el secreto EMISOR_JSON (emisor FICTICIO de pruebas).
 */
export async function emisorDe(env: Env): Promise<Emisor> {
  if (!cacheEmisor || Date.now() - cacheEmisor.en > 30_000) {
    const f = await env.DB.prepare("SELECT valor FROM configuracion WHERE clave = 'emisor'").first<{ valor: string }>().catch(() => null);
    cacheEmisor = { en: Date.now(), emisor: f ? (JSON.parse(f.valor) as Emisor) : null };
  }
  // En la nube y en producción solo vale el emisor que Xavier guardó en el panel; el ficticio de EMISOR_JSON
  // solo se admite en pruebas o en el entorno local de desarrollo.
  const e = cacheEmisor.emisor ?? ((AMBIENTE === "1" || env.ENTORNO === "local") && env.EMISOR_JSON ? (JSON.parse(env.EMISOR_JSON) as Emisor) : null);
  if (!e) throw new Error("Falta configurar los datos del emisor (panel → Datos del emisor).");
  verificarEmisor(e);
  return e;
}

/** ¿El emisor vigente es el configurado por Xavier (true) o el ficticio de pruebas (false)? */
export async function emisorConfigurado(env: Env): Promise<boolean> {
  return !!(await env.DB.prepare("SELECT 1 FROM configuracion WHERE clave = 'emisor'").first().catch(() => null));
}

/** Guarda los datos del emisor. Solo desde la interfaz autenticada de Xavier. */
export async function guardarEmisor(env: Env, e: Emisor, actor: string) {
  verificarEmisor(e);
  if (!rucValido(e.ruc)) throw new Error("El RUC no es válido (revisa los 13 dígitos).");
  // Cambiar el emisor con facturas pendientes haría que se emita algo distinto de lo que Xavier revisó.
  const enCurso = await env.DB.prepare(
    "SELECT count(*) AS n FROM solicitudes WHERE estado IN ('PENDIENTE','APROBADA','FIRMADA','ENVIADA','RECIBIDA','INCIERTO')",
  ).first<{ n: number }>();
  if (enCurso && enCurso.n > 0) throw new Error(`Hay ${enCurso.n} factura(s) pendientes o en proceso. Termínalas o cancélalas antes de cambiar los datos del emisor.`);
  const anterior = await env.DB.prepare("SELECT valor FROM configuracion WHERE clave = 'emisor'").first<{ valor: string }>();
  await env.DB.prepare(
    `INSERT INTO configuracion (clave, valor, actualizado_en, actualizado_por) VALUES ('emisor', ?, ?, ?)
     ON CONFLICT (clave) DO UPDATE SET valor = excluded.valor, actualizado_en = excluded.actualizado_en, actualizado_por = excluded.actualizado_por`,
  ).bind(JSON.stringify(e), ahoraIso(), actor).run();
  cacheEmisor = undefined;
  await auditar(env, actor, "emisor_configurado", null, { anterior: anterior ? JSON.parse(anterior.valor) : null, nuevo: e });
}

export async function auditar(env: Env, actor: string, accion: string, solicitudId?: string | null, detalle?: unknown) {
  await env.DB.prepare("INSERT INTO auditoria (en, actor, accion, solicitud_id, detalle) VALUES (?,?,?,?,?)")
    .bind(ahoraIso(), actor, accion, solicitudId ?? null, detalle === undefined ? null : JSON.stringify(detalle))
    .run();
}

// ---------- Clientes ----------

export async function buscarClientes(env: Env, q: string): Promise<Cliente[]> {
  const t = q.trim();
  const id = normalizarIdentificacion(t);
  if (/^\d{10,13}$/.test(id)) {
    const r = await env.DB.prepare("SELECT * FROM clientes WHERE identificacion = ?").bind(id).all<Cliente>();
    return r.results;
  }
  // Cada palabra debe aparecer (sin importar tildes ni mayúsculas): "maria perez" encuentra "MARÍA JOSÉ PÉREZ".
  const palabras = paraBusqueda(t).split(" ").filter((w) => w.length > 0).slice(0, 6);
  if (!palabras.length) return [];
  const r = await env.DB.prepare(
    `SELECT * FROM clientes WHERE ${palabras.map(() => "busqueda LIKE ?").join(" AND ")} ORDER BY nombre LIMIT 20`,
  ).bind(...palabras.map((w) => `%${w.replace(/[%_]/g, "")}%`)).all<Cliente>();
  return r.results;
}

export function paraBusqueda(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9@.ñ ]+/g, " ").replace(/\s+/g, " ").trim();
}

export async function obtenerCliente(env: Env, identificacion: string): Promise<Cliente | null> {
  return env.DB.prepare("SELECT * FROM clientes WHERE identificacion = ?").bind(normalizarIdentificacion(identificacion)).first<Cliente>();
}

export function validarCliente(c: Partial<Cliente>): { cliente?: Cliente; errores: string[] } {
  const errores: string[] = [];
  const id = normalizarIdentificacion(c.identificacion ?? "");
  const tipo = (c.tipo as TipoIdentificacion | undefined) ?? detectarTipo(id);
  if (!tipo) errores.push("La cédula o RUC no es válido según el dígito verificador oficial.");
  else if (tipo === "05" && id.length !== 10) errores.push("Una cédula tiene 10 dígitos.");
  else if (tipo === "04" && id.length !== 13) errores.push("Un RUC tiene 13 dígitos.");
  const nombre = (c.nombre ?? "").trim().toUpperCase();
  if (!nombre) errores.push("Falta nombres y apellidos o razón social.");
  if (!(c.direccion ?? "").trim()) errores.push("Falta la dirección.");
  const correo = (c.correo ?? "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(correo)) errores.push("Correo electrónico inválido.");
  if (errores.length) return { errores };
  return {
    errores,
    cliente: {
      identificacion: id, tipo: tipo!, nombre, direccion: c.direccion!.trim(), correo,
      telefono: c.telefono?.trim() || null, deportista: c.deportista?.trim() || null, notas: c.notas?.trim() || null,
    },
  };
}

export async function guardarCliente(env: Env, entrada: Partial<Cliente>, actor: string) {
  const { cliente, errores } = validarCliente(entrada);
  if (!cliente) return { ok: false as const, errores };
  const ahora = ahoraIso();
  const previo = await obtenerCliente(env, cliente.identificacion);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO clientes (identificacion, tipo, nombre, direccion, correo, telefono, deportista, notas, busqueda, creado_en, actualizado_en)
       VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?10,?9,?9)
       ON CONFLICT (identificacion) DO UPDATE SET tipo=?2, nombre=?3, direccion=?4, correo=?5, telefono=?6, deportista=?7, notas=?8, busqueda=?10, actualizado_en=?9`,
    ).bind(cliente.identificacion, cliente.tipo, cliente.nombre, cliente.direccion, cliente.correo, cliente.telefono, cliente.deportista, cliente.notas, ahora,
      paraBusqueda(`${cliente.nombre} ${cliente.deportista ?? ""} ${cliente.correo}`)),
    env.DB.prepare("INSERT INTO clientes_versiones (identificacion, datos_json, registrado_en, origen) VALUES (?,?,?,?)")
      .bind(cliente.identificacion, JSON.stringify(cliente), ahora, actor),
  ]);
  await auditar(env, actor, previo ? "cliente_actualizado" : "cliente_registrado", null, { identificacion: cliente.identificacion });
  return { ok: true as const, accion: previo ? "actualizado" : "registrado", cliente: await obtenerCliente(env, cliente.identificacion) };
}

// ---------- Solicitudes ----------

export interface Solicitud {
  id: string;
  corrige_a: string | null;
  identificacion: string;
  datos_json: string;
  version_hash: string;
  total_centavos: number;
  campo_valor: string;
  estado: string;
  ambiente: string;
  token_hash: string | null;
  token_expira: string | null;
  token_usado: number;
  motivo: string | null;
  creado_en: string;
  actualizado_en: string;
  decidido_en: string | null;
  serie: string | null;
  secuencial: number | null;
  codigo_numerico: string | null;
  clave_acceso: string | null;
  xml_firmado: string | null;
  intentos: number;
  proximo_intento: string | null;
  ultimo_error: string | null;
  numero_autorizacion: string | null;
  fecha_autorizacion: string | null;
  lote_id: string | null;
  lote_orden: number | null;
}

export interface PedidoFactura {
  identificacion: string;
  precioUnitario: string;
  formaPago: FormaPago;
  descripcionAdicional: string;
  descuento?: string;
  corrigeA?: string;
}

export async function obtenerSolicitud(env: Env, id: string): Promise<Solicitud | null> {
  return env.DB.prepare("SELECT * FROM solicitudes WHERE id = ?").bind(id).first<Solicitud>();
}

export async function posiblesDuplicados(env: Env, identificacion: string, totalCentavos: number, campoValor: string, excluir?: string) {
  const r = await env.DB.prepare(
    `SELECT id, estado, serie, secuencial, creado_en FROM solicitudes
     WHERE identificacion = ? AND total_centavos = ? AND lower(trim(campo_valor)) = lower(trim(?))
       AND estado IN (${ESTADOS_ACTIVOS.map(() => "?").join(",")}) AND id IS NOT ?`,
  ).bind(identificacion, totalCentavos, campoValor, ...ESTADOS_ACTIVOS, excluir ?? null).all<{ id: string; estado: string; serie: string | null; secuencial: number | null; creado_en: string }>();
  return r.results;
}

/** Arma la versión exacta de la factura (la que Xavier revisa) y su hash. No escribe nada. */
export async function construirVersion(env: Env, emisor: Emisor, cliente: Cliente, p: Omit<PedidoFactura, "identificacion" | "corrigeA">) {
  if (!(p.formaPago in FORMAS_PAGO)) return { ok: false as const, errores: ["Forma de pago inválida."] };
  let precio: string, descuento: string;
  try {
    precio = formato(aCentavos(p.precioUnitario));
    descuento = formato(aCentavos(p.descuento ?? "0"));
  } catch {
    return { ok: false as const, errores: ["Valor o descuento con formato inválido."] };
  }
  const datos: DatosFactura = {
    fechaEmision: fechaEcuador(),
    comprador: { identificacion: cliente.identificacion, tipo: cliente.tipo, razonSocial: cliente.nombre, direccion: cliente.direccion, correo: cliente.correo, telefono: cliente.telefono ?? undefined },
    precioUnitario: precio,
    descuento,
    formaPago: p.formaPago,
    campoAdicionalNombre: CAMPO_ADICIONAL_ENSENANZA,
    campoAdicionalValor: (p.descripcionAdicional ?? "").trim(),
  };
  const errores = validarDatos(datos);
  if (errores.length) return { ok: false as const, errores };
  void env;
  const totales = calcularTotales(datos);
  const datosJson = jsonCanonico({ ...datos, serie: `${emisor.estab}-${emisor.ptoEmi}` });
  return { ok: true as const, datos, datosJson, versionHash: await sha256Hex(datosJson), totales };
}

/** Crea la versión inmutable y un enlace de aprobación de un solo uso. No emite nada. */
/** Un emisor real guardado sin elegir régimen podría omitir la leyenda RIMPE obligatoria: no se preparan facturas. */
export async function faltaRegimen(env: Env): Promise<string | null> {
  if (!(await emisorConfigurado(env))) return null;
  return (await emisorDe(env)).regimen ? null : "Falta elegir el régimen tributario en Panel → Datos del emisor (define la leyenda RIMPE). Xavier debe guardarlo antes de preparar facturas.";
}

export async function prepararSolicitud(env: Env, p: PedidoFactura, actor: string) {
  const sinRegimen = await faltaRegimen(env);
  if (sinRegimen) return { ok: false as const, errores: [sinRegimen] };
  const emisor = await emisorDe(env);
  const cliente = await obtenerCliente(env, p.identificacion);
  if (!cliente) return { ok: false as const, errores: ["El cliente no está registrado. Regístralo primero con sus datos confirmados."] };

  const c = await construirVersion(env, emisor, cliente, p);
  if (!c.ok) return c;
  const { datos, datosJson, versionHash, totales } = c;
  let previa: Solicitud | null = null;
  if (p.corrigeA) {
    previa = await obtenerSolicitud(env, p.corrigeA);
    if (!previa) return { ok: false as const, errores: ["La solicitud a corregir no existe."] };
    if (!["PENDIENTE", "CORRECCION_SOLICITADA"].includes(previa.estado)) {
      return { ok: false as const, errores: [`La solicitud ${previa.id} está en estado ${previa.estado} y no puede corregirse.`] };
    }
    if (previa.estado === "PENDIENTE" && previa.lote_id) {
      return { ok: false as const, errores: [`La solicitud ${previa.id} es parte del lote ${previa.lote_id}, que Xavier aún no revisa. Para corregirla, Xavier la marca como "Corregir" en el lote.`] };
    }
  }

  const id = nuevoId();
  const token = aleatorioBase64Url(32);
  const expira = new Date(Math.min(Date.now() + 12 * 3600_000, finDelDiaEcuador(datos.fechaEmision).getTime()));
  const ahora = ahoraIso();
  const duplicados = await posiblesDuplicados(env, cliente.identificacion, totales.total, datos.campoAdicionalValor, p.corrigeA);

  const stmts = [
    env.DB.prepare(
      `INSERT INTO solicitudes (id, corrige_a, identificacion, datos_json, version_hash, total_centavos, campo_valor, estado, token_hash, token_expira, creado_en, actualizado_en, lote_id, lote_orden, ambiente)
       VALUES (?,?,?,?,?,?,?, 'PENDIENTE', ?,?,?,?,?,?,?)`,
    ).bind(id, p.corrigeA ?? null, cliente.identificacion, datosJson, versionHash, totales.total, datos.campoAdicionalValor, await sha256Hex(token), expira.toISOString(), ahora, ahora,
      // Una corrección de una factura de un lote sigue perteneciendo a ese lote (mismo lugar en el resumen).
      previa?.lote_id ?? null, previa?.lote_orden ?? null, AMBIENTE),
  ];
  // Una corrección invalida la aprobación anterior.
  if (p.corrigeA) {
    stmts.push(env.DB.prepare(
      "UPDATE solicitudes SET estado = 'REEMPLAZADA', token_usado = 1, actualizado_en = ? WHERE id = ? AND estado IN ('PENDIENTE','CORRECCION_SOLICITADA')",
    ).bind(ahora, p.corrigeA));
  }
  await env.DB.batch(stmts);
  await auditar(env, actor, "solicitud_preparada", id, { versionHash, corrigeA: p.corrigeA ?? null, duplicados: duplicados.map((d) => d.id) });

  const base = (env.URL_PUBLICA ?? "").replace(/\/$/, "");
  return {
    ok: true as const,
    id,
    estado: "PENDIENTE DE APROBACIÓN — FACTURA NO EMITIDA",
    enlaceAprobacion: `${base}/aprobar/${id}#t=${token}`,
    expira: expira.toISOString(),
    versionHash,
    previsualizacion: previsualizacion(emisor, datos),
    posiblesDuplicados: duplicados,
  };
}

export function previsualizacion(emisor: Emisor, d: DatosFactura) {
  const t = calcularTotales(d);
  return {
    "Fecha de emisión": d.fechaEmision,
    "Cliente": d.comprador.razonSocial,
    [d.comprador.tipo === "04" ? "RUC" : "Cédula"]: d.comprador.identificacion,
    "Dirección": d.comprador.direccion,
    "Correo electrónico": d.comprador.correo,
    "Nombre comercial": emisor.nombreComercial,
    "Establecimiento": emisor.estab,
    "Punto de emisión": `${emisor.ptoEmi} (propuesto, pendiente de validación tributaria)`,
    "Código y descripción": "0001 — ENSEÑANZA",
    "Cantidad": "1",
    "Precio unitario": `$${formato(aCentavos(d.precioUnitario))}`,
    "Descuento": `$${formato(t.descuento)}`,
    "Impuestos": `IVA 0% sobre $${formato(t.baseIva0)} = $0.00 · ICE $0.00 · Propina: no`,
    "Forma de pago": `${d.formaPago} — ${FORMAS_PAGO[d.formaPago]}`,
    "Campo adicional": d.campoAdicionalNombre,
    "Descripción adicional": d.campoAdicionalValor,
    "Valor total": `$${formato(t.total)}`,
    "Guía de remisión": "(vacía)",
    "Ambiente": AMBIENTE === "2" ? "PRODUCCIÓN (factura con validez tributaria)" : "PRUEBAS (sin validez tributaria)",
  };
}

export async function listarSolicitudes(env: Env, estado?: string, limite = 20) {
  const sql = estado
    ? "SELECT id, identificacion, estado, total_centavos, campo_valor, serie, secuencial, clave_acceso, creado_en FROM solicitudes WHERE estado = ? ORDER BY creado_en DESC LIMIT ?"
    : "SELECT id, identificacion, estado, total_centavos, campo_valor, serie, secuencial, clave_acceso, creado_en FROM solicitudes ORDER BY creado_en DESC LIMIT ?";
  const st = estado ? env.DB.prepare(sql).bind(estado, limite) : env.DB.prepare(sql).bind(limite);
  return (await st.all()).results;
}

export async function historialCliente(env: Env, identificacion: string) {
  return (await env.DB.prepare("SELECT * FROM historial_facturas WHERE identificacion = ? ORDER BY numero DESC")
    .bind(normalizarIdentificacion(identificacion)).all()).results;
}
