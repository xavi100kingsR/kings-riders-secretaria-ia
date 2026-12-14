/**
 * Servicio de aprobación y firma (Worker "kr-aprobacion").
 * - Interfaz web privada (Cloudflare Access + verificación del JWT y del correo de Xavier).
 * - Única pieza con acceso a la base de datos y a la firma electrónica.
 * - Expone a la secretaría (conector MCP) una API interna SIN funciones de aprobar, firmar o emitir.
 */
import { WorkerEntrypoint } from "cloudflare:workers";
import { AMBIENTE, consultarAutorizacion, resolverBaseUrl, crearZip, type EntradaZip, formato, FORMAS_PAGO, PRODUCCION_HABILITADA, SRI_ACTIVO, NOMBRE_AMBIENTE, numeroFactura, type DatosFactura, type Emisor, type FormaPago, REGIMENES, leyendaDeRegimen, type Regimen } from "../../../packages/core/src";
import type { Env } from "./env";
import { verificarAcceso } from "./auth";
import {
  auditar, buscarClientes, emisorConfigurado, emisorDe, guardarEmisor, guardarCliente, historialCliente, listarSolicitudes, obtenerCliente, obtenerSolicitud,
  posiblesDuplicados, prepararSolicitud, previsualizacion, type Cliente, type PedidoFactura,
} from "./datos";
import { decidir, guardarRide, opcionesSri, pasoEmision, procesar, procesarPendientes, type Decision } from "./emision";
import { cargarFirma, estadoFirma } from "./firma";
import firmaCliente from "./generado/firma-cliente";
import { crearRespaldo, exportarTodo } from "./respaldo";
import {
  analizarLote, avanzarLote, construirVersiones, duplicadosExistentes, avanzarLotesPendientes, caducarLotes, comunesLote, consultarLote, decidirLote, descripcionLote, facturasDelLote,
  leerArchivo, listarLotes, nombreEnZip, obtenerLote, prepararLote, procesarResumen, reanudarLote, reintentarFallidas, resumenCsv, resumir,
  type DecisionFactura, type FilaLote, type ItemLote,
} from "./lotes";
import { configCorreo, destinatarioPermitido, encolarEnvio, enviosDe, guardarConfigCorreo, procesarEnvio, procesarEnviosPendientes } from "./correo";
import { NOMBRE_ESTADO, filas, pagina, vistaAprobacion, vistaAprobacionLote, vistaEstadoLote } from "./ui";
import { aBytes, aleatorioBase64Url, escaparHtml as e, horaLegible } from "./util";

/** Clave de acceso FICTICIA (RUC inexistente 0999999999001, ambiente 1 = pruebas) solo para el diagnóstico. */
const CLAVE_DIAGNOSTICO = "1112202601099999999900110011010007770021234567814";

// ---------------- Motor de emisión (solo accesible por el enlace MOTOR de este mismo Worker) ----------------
/** Cada llamada es una invocación aparte, con su propio límite de CPU (plan gratuito: 10 ms). No es accesible desde internet. */
export class Motor extends WorkerEntrypoint<Env> {
  async paso(id: string): Promise<boolean> {
    return pasoEmision(this.env, id);
  }
  async procesar(id: string) {
    return procesarResumen(this.env, id);
  }
  async versiones(partes: Parameters<typeof construirVersiones>[1]) {
    return construirVersiones(this.env, partes);
  }
  async archivo(clave: string, tipo: "pdf" | "xml") {
    return leerArchivo(this.env, clave, tipo);
  }
  async correo(envioId: string) {
    return procesarEnvio(this.env, envioId);
  }
  async respaldo(margenSegundos: number) {
    const r = await crearRespaldo(this.env, margenSegundos);
    if (r) await auditar(this.env, "sistema", "respaldo_incremental", null, r);
    return r;
  }
}

// ---------------- API interna para la secretaría (Service Binding RPC) ----------------
// Deliberadamente NO incluye: aprobar, decidir, firmar, emitir, enviar al SRI, cargar firma ni leer secretos.
export class SecretariaAPI extends WorkerEntrypoint<Env> {
  async buscarClientes(q: string) {
    return buscarClientes(this.env, q);
  }
  async obtenerCliente(identificacion: string) {
    return obtenerCliente(this.env, identificacion);
  }
  async guardarCliente(datos: Partial<Cliente>, confirmadoPorXavier: boolean) {
    if (confirmadoPorXavier !== true) return { ok: false, errores: ["Primero muestra los datos a Xavier y registra solo después de su confirmación."] };
    return guardarCliente(this.env, datos, "secretaria");
  }
  async historialCliente(identificacion: string) {
    return historialCliente(this.env, identificacion);
  }
  async prepararFactura(p: PedidoFactura) {
    return prepararSolicitud(this.env, p, "secretaria");
  }
  async consultarSolicitud(id: string) {
    const s = await obtenerSolicitud(this.env, id);
    if (!s) return null;
    const emisor = await emisorDe(this.env);
    const datos = JSON.parse(s.datos_json) as DatosFactura;
    const base = (this.env.URL_PUBLICA ?? "").replace(/\/$/, "");
    return {
      id: s.id,
      estado: s.estado,
      descripcionEstado: NOMBRE_ESTADO[s.estado]?.t ?? s.estado,
      corrigeA: s.corrige_a,
      lote: s.lote_id,
      motivoCorreccion: s.estado === "CORRECCION_SOLICITADA" ? s.motivo : null,
      numero: s.secuencial ? numeroFactura(emisor, s.secuencial) : null,
      claveAcceso: s.clave_acceso,
      numeroAutorizacion: s.numero_autorizacion,
      fechaAutorizacion: s.fecha_autorizacion,
      ultimoError: s.ultimo_error,
      previsualizacion: previsualizacion(emisor, datos),
      enlaceEstado: `${base}/solicitud/${s.id}`,
      documentos: s.estado === "AUTORIZADA"
        ? { pdf: `${base}/documento/${s.clave_acceso}/pdf`, xml: `${base}/documento/${s.clave_acceso}/xml` }
        : null,
      ambiente: s.ambiente === "2" ? "PRODUCCIÓN" : "PRUEBAS",
      // Solo lectura: la secretaría ve el resultado de los envíos por correo, pero no puede enviar.
      envios: s.estado === "AUTORIZADA"
        ? (await enviosDe(this.env, s.id)).map((v) => ({ destinatario: v.destinatario, estado: v.estado, error: v.estado === "ERROR" ? v.ultimo_error : null, enviadoEn: v.enviado_en }))
        : [],
    };
  }
  /** Revisa un lote sin crear nada: clientes nuevos, ambiguos, datos incompletos y posibles duplicados. */
  async analizarLote(filas: FilaLote[]) {
    return analizarLote(this.env, filas);
  }
  /** Crea las previsualizaciones del lote y UN enlace de aprobación que solo Xavier puede usar. No emite. */
  async prepararLote(items: ItemLote[], origen: string, nota?: string) {
    return prepararLote(this.env, items, origen, nota, "secretaria");
  }
  async consultarLote(id: string) {
    return consultarLote(this.env, id);
  }
  async listarLotes(limite?: number) {
    return listarLotes(this.env, limite ?? 20);
  }
  async listarSolicitudes(estado?: string, limite?: number) {
    return listarSolicitudes(this.env, estado, Math.min(limite ?? 20, 100));
  }
  async revisarDuplicados(identificacion: string, total: string, descripcion: string) {
    const [e, c] = total.split(".");
    return posiblesDuplicados(this.env, identificacion, Number(e) * 100 + Number((c ?? "0").padEnd(2, "0").slice(0, 2)), descripcion);
  }
  async estadoSistema() {
    const emisor = await emisorDe(this.env);
    return {
      ambiente: NOMBRE_AMBIENTE,
      produccionHabilitada: PRODUCCION_HABILITADA,
      serie: `${emisor.estab}-${emisor.ptoEmi}`,
      nota: "El punto de emisión es una propuesta pendiente de validación tributaria. El 001-100 sigue siendo del Facturador SRI.",
      firma: await estadoFirma(this.env),
      formasPago: FORMAS_PAGO,
    };
  }
}

// ---------------- Interfaz web ----------------

function noAutorizado(): Response {
  return new Response("Acceso restringido.", { status: 403, headers: { "Cache-Control": "no-store" } });
}

// Protección CSRF. Los navegadores envían "Origin: null" en un POST si la página tiene Referrer-Policy no-referrer
// (así le pasó a Xavier en Safari al guardar el emisor), por eso también se acepta Sec-Fetch-Site: same-origin,
// cabecera que ninguna página puede falsificar. Un Origin de otro sitio se rechaza siempre.
function mismoOrigen(req: Request): boolean {
  const origen = req.headers.get("Origin");
  if (origen && origen !== "null") return origen === new URL(req.url).origin;
  return req.headers.get("Sec-Fetch-Site") === "same-origin";
}

async function panel(env: Env, nonce: string): Promise<Response> {
  const sol = (await listarSolicitudes(env, undefined, 30)) as { id: string; estado: string; total_centavos: number; identificacion: string; creado_en: string }[];
  const firma = await estadoFirma(env);
  const lista = sol.length
    ? sol.map((s) => `<div class="fila lista"><a class="k" href="/solicitud/${e(s.id)}">${e(s.id)}<br><span class="chip">${e(s.estado)}</span></a><span class="v">$${formato(s.total_centavos)}<br><small>${e(horaLegible(s.creado_en))}</small></span></div>`).join("")
    : `<p class="nota">Aún no hay solicitudes.</p>`;
  return pagina("Panel", `
<div class="banda info">PANEL PRIVADO</div>
<div class="tarjeta"><h2>Sistema</h2>${filas({
    "Ambiente SRI": NOMBRE_AMBIENTE,
    "Producción": "Deshabilitada",
    "Firma electrónica": firma.cargada ? `Cargada (${firma.titular})` : "No cargada",
  })}</div>
<div class="tarjeta"><h2>Solicitudes recientes</h2>${lista}</div>
<form method="post" action="/respaldos"><button class="btn btn-sec">Crear respaldo cifrado ahora</button></form>
<a class="btn btn-sec" href="/lotes">Lotes de facturas</a>
<a class="btn btn-sec" href="/clientes">Clientes e historial</a>
<a class="btn btn-sec" href="/respaldos">Ver respaldos</a>
<a class="btn btn-sec" href="/configuracion/emisor">Datos del emisor (RUC)</a>
<a class="btn btn-sec" href="/configuracion/correo">Correo para enviar facturas</a>
<a class="btn btn-sec" href="/diagnostico/sri">Diagnóstico de conexión con el SRI</a>
<a class="btn btn-sec" href="/exportar">Exportar todos los datos (JSON)</a>`, nonce);
}

async function vistaSolicitud(env: Env, id: string, nonce: string): Promise<Response> {
  const s = await obtenerSolicitud(env, id);
  if (!s) return new Response("No existe.", { status: 404 });
  const emisor = await emisorDe(env);
  const datos = JSON.parse(s.datos_json) as DatosFactura;
  const est = NOMBRE_ESTADO[s.estado] ?? { t: s.estado, c: "info" };
  const enCurso = ["APROBADA", "FIRMADA", "ENVIADA", "RECIBIDA", "INCIERTO"].includes(s.estado);
  const resultado: Record<string, string> = {};
  if (s.secuencial) resultado["Número de factura"] = numeroFactura(emisor, s.secuencial);
  if (s.clave_acceso) resultado["Clave de acceso"] = s.clave_acceso;
  if (s.numero_autorizacion) resultado["Número de autorización"] = s.numero_autorizacion;
  if (s.fecha_autorizacion) resultado["Fecha de autorización"] = s.fecha_autorizacion;
  if (s.motivo) resultado["Motivo indicado"] = s.motivo;
  if (s.ultimo_error && s.estado !== "AUTORIZADA") resultado["Detalle"] = s.ultimo_error.slice(0, 500);
  const fallida = ["DEVUELTA", "NO_AUTORIZADA", "INCIERTO"].includes(s.estado) && !!s.xml_firmado;
  const reintento = fallida
    ? `<form method="post" action="/solicitud/${e(s.id)}/reintentar"><button class="btn btn-corregir">Reintentar (consultando primero al SRI)</button></form>`
    : "";
  const docs = s.estado === "AUTORIZADA"
    ? `<a class="btn btn-aprobar" href="/documento/${e(s.clave_acceso!)}/pdf">Descargar RIDE (PDF)</a><a class="btn btn-sec" href="/documento/${e(s.clave_acceso!)}/xml">Descargar XML autorizado</a>`
    : "";
  const envios = s.estado === "AUTORIZADA" ? await enviosDe(env, s.id) : [];
  const correoCliente = datos.comprador.correo ?? "";
  const ESTADO_ENVIO: Record<string, string> = { PENDIENTE: "En cola", ENVIANDO: "Enviando…", ENVIADO: "ENVIADO", ERROR: "ERROR" };
  const bloqueEnvios = s.estado === "AUTORIZADA" ? `<div class="tarjeta"><h2>Envío al cliente por correo</h2>
${envios.map((v) => `<div class="fila lista"><span class="k">${e(v.destinatario)}<br><small>${e(horaLegible(v.enviado_en ?? v.creado_en))} · ${e(v.motivo)} · intento ${v.intentos}</small></span><span class="v"><span class="chip">${e(ESTADO_ENVIO[v.estado] ?? v.estado)}</span>${v.ultimo_error && v.estado !== "ENVIADO" ? `<br><small>${e(v.ultimo_error.slice(0, 160))}</small>` : ""}</span></div>`).join("") || "<p class='nota'>Aún no se ha enviado.</p>"}
<form method="post" action="/solicitud/${e(s.id)}/enviar"><label class="nota">Enviar RIDE (PDF) y XML a:</label>
<input type="search" name="destinatario" value="${e(destinatarioPermitido(env, correoCliente) ? (env.ADMIN_EMAIL ?? "") : correoCliente)}" autocomplete="off" inputmode="email"><br><br>
<button class="btn btn-sec">${envios.length ? "Reenviar (no vuelve a facturar)" : "Enviar ahora"}</button></form>
${AMBIENTE === "1" ? "<p class='nota'>Ambiente de PRUEBAS: solo se envía a tu propio correo.</p>" : ""}</div>` : "";
  const evidencia = s.clave_acceso
    ? `<a class="btn btn-sec" href="/solicitud/${e(s.id)}/sri">Comprobar ahora en el SRI y ver evidencias</a>`
    : "";
  return pagina("Estado de la factura", `
<div class="banda ${est.c}">${e(est.t)}</div>
${Object.keys(resultado).length ? `<div class="tarjeta"><h2>Resultado</h2>${filas(resultado)}</div>` : ""}
${docs}
${evidencia}
${bloqueEnvios}
${reintento}
${s.lote_id ? `<a class="btn btn-sec" href="/lotes/${e(s.lote_id)}">Ver el lote ${e(s.lote_id)}</a>` : ""}
<div class="tarjeta"><h2>Datos</h2>${filas(previsualizacion(emisor, datos))}</div>
<p class="nota">Solicitud ${e(s.id)}${enCurso ? " · Esta página se actualiza sola" : ""}</p>
<a class="btn btn-sec" href="/">Ir al panel</a>`, nonce, { refrescar: enCurso ? 5 : undefined });
}

/**
 * Evidencia de autorización: consulta EN VIVO al servicio web oficial del SRI con la clave de acceso (solo lectura,
 * no envía nada) y lista las respuestas SOAP originales guardadas en cada paso de la emisión.
 */
async function vistaEvidenciaSri(env: Env, id: string, actor: string, nonce: string): Promise<Response> {
  const s = await obtenerSolicitud(env, id);
  if (!s || !s.clave_acceso) return new Response("No encontrado", { status: 404 });
  const vivo: Record<string, string> = { "Servicio consultado": `${resolverBaseUrl(opcionesSri(env))}/AutorizacionComprobantesOffline`, "Clave de acceso": s.clave_acceso };
  try {
    const a = await consultarAutorizacion(s.clave_acceso, opcionesSri(env));
    vivo["Estado según el SRI"] = a.estado;
    if (a.estado === "AUTORIZADO") {
      vivo["Número de autorización"] = a.numeroAutorizacion;
      vivo["Fecha y hora de autorización"] = a.fechaAutorizacion;
      vivo["Ambiente según el SRI"] = a.ambiente;
      vivo["¿El SRI tiene exactamente el XML que se firmó?"] = s.xml_firmado && a.comprobante.trim() === s.xml_firmado.trim() ? "SÍ, idéntico" : "NO — revisar";
    } else if (a.mensajes.length) vivo["Mensajes"] = a.mensajes.map((x) => `${x.identificador} ${x.mensaje}`).join("; ");
  } catch (err) {
    vivo["Estado según el SRI"] = `No se pudo consultar: ${(err as Error).message}`;
  }
  await auditar(env, actor, "evidencia_sri_consultada", id, { estado: vivo["Estado según el SRI"] });
  const guardadas = (await env.DB.prepare("SELECT id, operacion, estado, en, sha256 FROM respuestas_sri WHERE clave_acceso = ? ORDER BY id")
    .bind(s.clave_acceso).all<{ id: number; operacion: string; estado: string; en: string; sha256: string }>()).results;
  const lista = guardadas.map((r) => `<div class="fila lista"><a class="k" href="/solicitud/${e(id)}/sri/${r.id}">${e(r.operacion === "recepcion" ? "Recepción" : "Autorización")}: ${e(r.estado ?? "")}<br><small>${e(horaLegible(r.en))}</small></a><span class="v"><small>SHA-256 ${e(r.sha256.slice(0, 16))}…</small></span></div>`).join("");
  return pagina("Evidencia del SRI", `<div class="banda info">CONSULTA DIRECTA AL SRI (AHORA)</div>
<div class="tarjeta">${filas(vivo)}</div>
<div class="tarjeta"><h2>Respuestas originales del SRI guardadas</h2>${lista || "<p class='nota'>Las facturas emitidas antes de esta función no tienen respuestas guardadas; la consulta de arriba es la evidencia directa.</p>"}</div>
<p class="nota">Cualquier persona puede repetir esta consulta en el portal del SRI con la clave de acceso. En producción, las facturas autorizadas aparecen además en SRI en Línea → Facturación electrónica → Consultas → Comprobantes electrónicos emitidos (y el cliente las ve en «recibidos»).</p>
<a class="btn btn-sec" href="/solicitud/${e(id)}">Volver a la factura</a>`, nonce);
}

async function documento(env: Env, clave: string, tipo: string): Promise<Response> {
  if (!/^\d{49}$/.test(clave) || !["pdf", "xml"].includes(tipo)) return new Response("No existe.", { status: 404 });
  let d = await env.DB.prepare("SELECT ruta, contenido FROM documentos WHERE clave_acceso=? AND tipo=?").bind(clave, tipo).first<{ ruta: string; contenido: ArrayBuffer | Uint8Array }>();
  if (!d && tipo === "pdf") {
    // El RIDE no se respalda (se regenera): si falta, se genera ahora a partir de la factura autorizada.
    const s = await env.DB.prepare("SELECT id FROM solicitudes WHERE clave_acceso=? AND estado='AUTORIZADA'").bind(clave).first<{ id: string }>();
    if (s) {
      await guardarRide(env, (await obtenerSolicitud(env, s.id))!);
      d = await env.DB.prepare("SELECT ruta, contenido FROM documentos WHERE clave_acceso=? AND tipo='pdf'").bind(clave).first<{ ruta: string; contenido: ArrayBuffer }>();
    }
  }
  if (!d) return new Response("No existe.", { status: 404 });
  const nombre = d.ruta.split("/").pop()!;
  return new Response(aBytes(d.contenido), {
    headers: {
      "Content-Type": tipo === "pdf" ? "application/pdf" : "application/xml; charset=utf-8",
      "Content-Disposition": `inline; filename="${nombre}"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function vistaEmisor(env: Env, nonce: string, mensaje?: string, borrador?: Emisor): Promise<Response> {
  const configurado = await emisorConfigurado(env);
  let actual: Emisor | null = null;
  try { actual = await emisorDe(env); } catch { /* sin emisor */ }
  const d: Partial<Emisor> = borrador ?? (configurado && actual ? actual : { estab: "001", ptoEmi: "101", obligadoContabilidad: "NO", nombreComercial: "BMX KINGS RIDERS ECUADOR" });
  const campo = (n: keyof Emisor, etiqueta: string, extra = "") =>
    `<label class="nota">${e(etiqueta)}</label><input type="search" name="${n}" value="${e(String(d[n] ?? ""))}" autocomplete="off" ${extra}><br><br>`;
  return pagina("Datos del emisor", `
<div class="banda info">DATOS DEL EMISOR</div>
${mensaje ? `<div class="banda pendiente">${e(mensaje)}</div>` : ""}
${configurado && actual && !actual.regimen ? `<div class="banda mal">FALTA ELEGIR EL RÉGIMEN TRIBUTARIO: sin él no se pueden preparar facturas (la leyenda RIMPE es obligatoria si aplica).</div>` : ""}
<div class="tarjeta">${filas({ "Estado": configurado ? "Configurado por Xavier" : "Emisor FICTICIO de pruebas (aún no configurado)", "Régimen": actual?.regimen ? REGIMENES[actual.regimen] : "—", "Leyenda en XML y RIDE": actual?.contribuyenteRimpe ?? "(ninguna)", "Ambiente": AMBIENTE === "2" ? "PRODUCCIÓN (serie 001-101)" : "PRUEBAS (producción bloqueada)" })}</div>
<form method="post" class="tarjeta">
<p class="nota">Estos datos van en cada factura enviada al SRI. Se guardan en la base privada de la secretaría, no en GitHub ni en el chat. Claude no puede cambiarlos.</p>
${campo("ruc", "RUC (13 dígitos)", 'inputmode="numeric" maxlength="13" required')}
${campo("razonSocial", "Razón social (como en el RUC)", "required")}
${campo("nombreComercial", "Nombre comercial")}
${campo("dirMatriz", "Dirección matriz", "required")}
${campo("dirEstablecimiento", "Dirección del establecimiento", "required")}
${campo("estab", "Establecimiento", 'inputmode="numeric" maxlength="3" required')}
${campo("ptoEmi", "Punto de emisión (el 100 es del Facturador SRI y no se permite)", 'inputmode="numeric" maxlength="3" required')}
<label class="nota">Obligado a llevar contabilidad</label><select name="obligadoContabilidad"><option value="NO"${d.obligadoContabilidad !== "SI" ? " selected" : ""}>NO</option><option value="SI"${d.obligadoContabilidad === "SI" ? " selected" : ""}>SI</option></select><br><br>
<label class="nota">Régimen tributario (como en tu RUC). Define la leyenda obligatoria del XML y del RIDE.</label><select name="regimen" required><option value="">— Elige tu régimen —</option>${(Object.keys(REGIMENES) as Regimen[]).map((r) => `<option value="${r}"${d.regimen === r ? " selected" : ""}>${e(REGIMENES[r])}${leyendaDeRegimen(r) ? ` → «${e(leyendaDeRegimen(r)!)}»` : ""}</option>`).join("")}</select><br><br>
${campo("contribuyenteEspecial", "Contribuyente especial: número de resolución (solo si aplica)")}
${campo("agenteRetencion", "Agente de retención: número de resolución (solo si aplica)")}
<label><input type="checkbox" name="confirmo" value="si"> Confirmo que estos datos son correctos</label><br><br>
<button class="btn btn-aprobar">Guardar datos del emisor</button></form>
<a class="btn btn-sec" href="/">Ir al panel</a>`, nonce);
}

async function vistaCorreo(env: Env, nonce: string, mensaje?: string): Promise<Response> {
  const c = await configCorreo(env);
  return pagina("Correo para enviar facturas", `
<div class="banda info">CORREO PARA ENVIAR FACTURAS</div>
${mensaje ? `<div class="banda pendiente">${e(mensaje)}</div>` : ""}
<div class="tarjeta">${filas({ "Remitente": c?.remitente ?? "Sin configurar", "Contraseña de aplicación": c?.claveGuardada ? "Guardada (cifrada)" : "Falta", "Envío automático al autorizar": c?.automatico ? "Activado" : "Desactivado", "Ambiente": AMBIENTE === "1" ? "PRUEBAS: solo se envía a tu propio correo" : "PRODUCCIÓN" })}</div>
<form method="post" class="tarjeta">
<p class="nota">Las facturas salen desde tu Gmail (quedan en «Enviados»). Gmail exige una <strong>contraseña de aplicación</strong> (no tu contraseña normal): myaccount.google.com → Seguridad → Verificación en dos pasos → Contraseñas de aplicaciones. Se guarda cifrada y nadie puede volver a verla. Sin costo.</p>
<label class="nota">Tu dirección de Gmail</label><input type="search" name="remitente" value="${e(c?.remitente ?? "")}" inputmode="email" autocomplete="off" required><br><br>
<label class="nota">Nombre que verá el cliente</label><input type="search" name="nombre" value="${e(c?.nombre ?? "BMX KINGS RIDERS ECUADOR")}" autocomplete="off" required><br><br>
<label class="nota">Contraseña de aplicación (16 letras)${c?.claveGuardada ? " — déjala vacía para conservar la guardada" : ""}</label><input type="password" name="clave" autocomplete="off"><br><br>
<label><input type="checkbox" name="automatico" value="si"${c?.automatico ? " checked" : ""}> Enviar automáticamente cada factura autorizada al correo del cliente</label><br><br>
<button class="btn btn-aprobar">Guardar</button></form>
<a class="btn btn-sec" href="/envios">Ver registro de envíos</a>
<a class="btn btn-sec" href="/">Ir al panel</a>`, nonce);
}

async function vistaFirma(env: Env, nonce: string, mensaje?: string): Promise<Response> {
  const f = await estadoFirma(env);
  const habilitada = env.PERMITIR_CARGA_FIRMA === "si";
  return pagina("Firma electrónica", `
<div class="banda info">FIRMA ELECTRÓNICA</div>
${mensaje ? `<div class="banda pendiente">${e(mensaje)}</div>` : ""}
<div class="tarjeta">${filas({ "Estado": f.cargada ? `Cargada (${f.titular})` : "No cargada", "Válida hasta": f.validoHasta ? horaLegible(f.validoHasta) : "—" })}</div>
${habilitada ? `<form id="form-firma" class="tarjeta">
<h2>Cargar archivo .p12</h2><p class="nota">El archivo y la contraseña se abren en este iPad o iPhone y no se envían: solo se envía la firma ya abierta, que se guarda cifrada y no se puede volver a leer ni descargar.</p>
<label for="p12" class="nota"><strong>1.</strong> Toca el campo y elige tu archivo .p12 en «Archivos» (iCloud Drive, En mi iPad/iPhone o la app de correo donde lo guardaste).</label>
<input type="file" id="p12" name="p12" required><br><br>
<label for="clave" class="nota"><strong>2.</strong> Escribe la contraseña de la firma.</label>
<input type="password" id="clave" name="clave" autocomplete="off" placeholder="Contraseña de la firma" required>
<button class="btn btn-aprobar">Cargar firma</button></form>
<p id="estado-firma" class="nota" role="status"></p>
<script nonce="${nonce}" src="/firma/cliente.js"></script>`
    : `<p class="nota">La carga de la firma está deshabilitada en esta fase.</p>`}
<a class="btn btn-sec" href="/">Ir al panel</a>`, nonce);
}

// ---------------- Lotes de facturas ----------------

async function rutasLote(req: Request, env: Env, ctx: ExecutionContext, ruta: string, actor: string, nonce: string): Promise<Response | null> {
  const url = new URL(req.url);
  if (ruta === "/lotes" && req.method === "GET") {
    const l = (await listarLotes(env, 50)) as { id: string; estado: string; cantidad: number; total_centavos: number; creado_en: string; pausa_motivo: string | null }[];
    const lista = l.map((x) => `<div class="fila lista"><a class="k" href="/lotes/${e(x.id)}">${e(x.id)}<br><span class="chip">${e(x.pausa_motivo ? "DETENIDO" : x.estado)}</span></a><span class="v">${x.cantidad} facturas · $${formato(x.total_centavos)}<br><small>${e(horaLegible(x.creado_en))}</small></span></div>`).join("");
    return pagina("Lotes", `<div class="banda info">LOTES DE FACTURAS</div><div class="tarjeta">${lista || "<p class='nota'>Aún no hay lotes.</p>"}</div><a class="btn btn-sec" href="/">Ir al panel</a>`, nonce);
  }
  let m = /^\/lotes\/(LOTE-[A-Za-z0-9-]+)$/.exec(ruta);
  if (m && req.method === "GET") {
    const lote = await obtenerLote(env, m[1]);
    if (!lote) return new Response("No existe.", { status: 404 });
    const facturas = await facturasDelLote(env, lote.id);
    if (lote.estado === "PENDIENTE") {
      // Abrir el enlace nunca emite: solo muestra la previsualización consolidada.
      const items = facturas.filter((f) => f.estado === "PENDIENTE").map((f) => {
        const d = JSON.parse(f.datos_json) as DatosFactura;
        return { f, d };
      });
      // Una sola consulta para todos los posibles duplicados con facturas existentes (fuera de este lote).
      const existentes = await duplicadosExistentes(env, items.map(({ f }) => f.identificacion));
      const dup = items.map(({ f }) => (existentes.get(`${f.identificacion}|${f.total_centavos}|${f.campo_valor.trim().toLowerCase()}`) ?? []).filter((x) => !facturas.some((y) => y.id === x.id)));
      return vistaAprobacionLote({
        id: lote.id, version: lote.version_hash, expira: lote.token_expira!, total: `$${formato(lote.total_centavos)}`, comunes: await comunesLote(env), nonce,
        items: items.map(({ f, d }, k) => {
          const otros = dup[k];
          const enLote = facturas.find((y) => y.id !== f.id && (y.lote_orden ?? 0) < (f.lote_orden ?? 0) && y.identificacion === f.identificacion && y.total_centavos === f.total_centavos && y.campo_valor.trim().toLowerCase() === f.campo_valor.trim().toLowerCase());
          return {
            id: f.id, n: f.lote_orden ?? 0, cliente: d.comprador.razonSocial, identificacion: f.identificacion, correo: d.comprador.correo,
            valor: `$${formato(f.total_centavos)}`, centavos: f.total_centavos, formaPago: `${d.formaPago} — ${FORMAS_PAGO[d.formaPago]}`,
            descripcion: d.campoAdicionalValor, descuento: d.descuento !== "0.00" ? `$${d.descuento}` : null,
            alerta: enLote ? `repite la factura ${enLote.lote_orden} de este lote` : otros.length ? `ya existe ${otros.map((x) => `${x.id} (${x.estado})`).join(", ")}` : null,
          };
        }),
      });
    }
    // Abrir el resumen continúa (solo) las facturas YA aprobadas, en segundo plano.
    if (lote.estado === "EN_PROCESO") ctx.waitUntil(avanzarLote(env, lote.id, { maxFacturas: 4, maxMs: 14_000 }));
    const emisor = await emisorDe(env);
    const res = resumir(facturas);
    const pausaAuto = lote.pausa_hasta && lote.pausa_hasta > new Date().toISOString();
    const est = lote.estado === "TERMINADO" ? (res.rechazadas || res.pendientes ? "pendiente" : "ok") : lote.estado === "EN_PROCESO" ? "info" : "mal";
    return vistaEstadoLote({
      id: lote.id, titulo: descripcionLote(lote, res), clase: est, resumen: res, nonce,
      pausa: lote.pausa_motivo ?? (pausaAuto ? "Pausa automática: se reintentará solo, consultando primero al SRI." : null),
      detenido: !!lote.pausa_motivo && lote.estado === "EN_PROCESO",
      enCurso: lote.estado === "EN_PROCESO" && !lote.pausa_motivo,
      hayFallidas: facturas.some((f) => ["DEVUELTA", "NO_AUTORIZADA", "INCIERTO"].includes(f.estado)),
      items: facturas.filter((f) => f.estado !== "REEMPLAZADA").map((f) => ({
        id: f.id, n: f.lote_orden ?? 0, cliente: (JSON.parse(f.datos_json) as DatosFactura).comprador.razonSocial, valor: `$${formato(f.total_centavos)}`,
        estado: f.estado, numero: f.secuencial ? numeroFactura(emisor, f.secuencial) : null,
        detalle: ["DEVUELTA", "NO_AUTORIZADA"].includes(f.estado) ? (f.ultimo_error ?? "").slice(0, 160) : ["CORRECCION_SOLICITADA", "EXCLUIDA"].includes(f.estado) ? f.motivo : null,
      })),
    });
  }
  if (m && req.method === "POST") {
    const f = await req.formData();
    const accion = String(f.get("accion") ?? "");
    if (accion !== "aprobar" && accion !== "cancelar") return new Response("Acción inválida.", { status: 400 });
    const decisiones: Record<string, { decision: DecisionFactura; motivo?: string }> = {};
    for (const [k, v] of f.entries()) {
      const d = /^d_(FAC-[A-Za-z0-9-]+)$/.exec(k);
      if (d) decisiones[d[1]] = { decision: String(v) as DecisionFactura, motivo: String(f.get(`m_${d[1]}`) ?? "") || undefined };
    }
    const r = await decidirLote(env, m[1], String(f.get("token") ?? ""), String(f.get("version") ?? ""), accion, decisiones, actor);
    if (!r.ok) return pagina("No se pudo registrar", `<div class="banda mal">${e(r.error)}</div><a class="btn btn-sec" href="/lotes/${e(m[1])}">Ver lote</a>`, nonce);
    if (r.estado === "EN_PROCESO") ctx.waitUntil(avanzarLote(env, m[1], { maxFacturas: 5, maxMs: 14_000 }));
    return Response.redirect(`${url.origin}/lotes/${m[1]}`, 303);
  }
  m = /^\/lotes\/(LOTE-[A-Za-z0-9-]+)\/reintentar$/.exec(ruta);
  if (m && req.method === "POST") {
    const r = await reintentarFallidas(env, { loteId: m[1] }, actor);
    if (r.facturas) ctx.waitUntil(avanzarLote(env, m[1]));
    return Response.redirect(`${url.origin}/lotes/${m[1]}`, 303);
  }
  m = /^\/lotes\/(LOTE-[A-Za-z0-9-]+)\/reanudar$/.exec(ruta);
  if (m && req.method === "POST") {
    if (await reanudarLote(env, m[1], actor)) ctx.waitUntil(avanzarLote(env, m[1]));
    return Response.redirect(`${url.origin}/lotes/${m[1]}`, 303);
  }
  m = /^\/lotes\/(LOTE-[A-Za-z0-9-]+)\/zip$/.exec(ruta);
  if (m && req.method === "GET") {
    const lote = await obtenerLote(env, m[1]);
    if (!lote) return new Response("No existe.", { status: 404 });
    const facturas = await facturasDelLote(env, lote.id);
    const entradas: EntradaZip[] = [];
    // Cada archivo se lee (y su CRC se calcula) en su propia invocación: el ZIP de 50 o 100 facturas cabe en el plan gratuito.
    for (const f of facturas.filter((x) => x.estado === "AUTORIZADA" && x.clave_acceso)) {
      for (const tipo of ["pdf", "xml"] as const) {
        const a = env.MOTOR ? await env.MOTOR.archivo(f.clave_acceso!, tipo) : await leerArchivo(env, f.clave_acceso!, tipo);
        if (a) entradas.push({ nombre: nombreEnZip(a.ruta, f.lote_orden), datos: a.datos, crc: a.crc });
      }
    }
    if (!entradas.length) return new Response("Este lote aún no tiene facturas autorizadas.", { status: 404 });
    entradas.push({ nombre: "resumen.csv", datos: new TextEncoder().encode(await resumenCsv(env, facturas)) });
    await auditar(env, actor, "lote_descargado", null, { lote: lote.id, archivos: entradas.length });
    return new Response(crearZip(entradas), {
      headers: {
        "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="${lote.id}.zip"`,
        "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
      },
    });
  }
  return null;
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    const nonce = aleatorioBase64Url(16);
    const yo = await verificarAcceso(req, env);
    if (!yo) return noAutorizado();
    const actor = `xavier:${yo.email}`;
    const ruta = url.pathname;

    if (req.method === "POST" && !mismoOrigen(req)) return noAutorizado();

    if (ruta === "/" && req.method === "GET") return panel(env, nonce);

    let m = /^\/aprobar\/([A-Za-z0-9-]+)$/.exec(ruta);
    if (m && req.method === "GET") {
      const s = await obtenerSolicitud(env, m[1]);
      if (!s) return new Response("No existe.", { status: 404 });
      if (s.lote_id && s.estado === "PENDIENTE" && !s.token_hash) return Response.redirect(`${url.origin}/lotes/${s.lote_id}`, 303);
      if (s.estado !== "PENDIENTE") return Response.redirect(`${url.origin}/solicitud/${s.id}`, 303);
      const datos = JSON.parse(s.datos_json) as DatosFactura;
      const duplicados = await posiblesDuplicados(env, s.identificacion, s.total_centavos, s.campo_valor, s.id);
      // Abrir el enlace nunca emite: solo muestra la previsualización.
      return vistaAprobacion({ id: s.id, version: s.version_hash, datos: previsualizacion(await emisorDe(env), datos), expira: s.token_expira!, duplicados, nonce });
    }
    if (m && req.method === "POST") {
      const f = await req.formData();
      const decision = String(f.get("decision") ?? "") as Decision;
      if (!["aprobar", "corregir", "cancelar"].includes(decision)) return new Response("Decisión inválida.", { status: 400 });
      const r = await decidir(env, m[1], String(f.get("token") ?? ""), String(f.get("version") ?? ""), decision, actor, String(f.get("motivo") ?? "") || undefined);
      if (!r.ok) return pagina("No se pudo registrar", `<div class="banda mal">${e(r.error)}</div><a class="btn btn-sec" href="/solicitud/${e(m[1])}">Ver solicitud</a>`, nonce);
      if (decision === "aprobar") ctx.waitUntil(procesar(env, m[1]));
      return Response.redirect(`${url.origin}/solicitud/${m[1]}`, 303);
    }

    if (ruta === "/clientes" && req.method === "GET") {
      const q = url.searchParams.get("q")?.trim() ?? "";
      const lista = q
        ? await buscarClientes(env, q)
        : (await env.DB.prepare("SELECT * FROM clientes ORDER BY nombre LIMIT 200").all<Cliente>()).results;
      const filasHtml = lista.map((c) => `<div class="fila lista"><a class="k" href="/clientes/${e(c.identificacion)}">${e(c.nombre)}<br><span class="chip">${e(c.identificacion)}</span></a><span class="v">${e(c.deportista ?? "")}</span></div>`).join("");
      return pagina("Clientes", `<div class="banda info">Clientes</div>
<form method="get"><input type="search" name="q" value="${e(q)}" placeholder="Buscar por nombre, cédula, RUC o deportista"></form><br>
<div class="tarjeta">${filasHtml || "<p class='nota'>Sin resultados.</p>"}</div><a class="btn btn-sec" href="/">Ir al panel</a>`, nonce);
    }
    m = /^\/clientes\/(\d{10}|\d{13}|[A-Z0-9]{5,20})$/.exec(ruta);
    if (m && req.method === "GET") {
      const c = await obtenerCliente(env, m[1]);
      if (!c) return new Response("No existe.", { status: 404 });
      const hist = (await historialCliente(env, c.identificacion)) as { id: string; numero: string; fecha_emision: string; total_centavos: number; campo_valor: string }[];
      return pagina(c.nombre, `<div class="banda info">Ficha del cliente</div>
<div class="tarjeta"><h2>Datos de facturación</h2>${filas({
        "Nombre / razón social": c.nombre, "Identificación": c.identificacion, "Dirección": c.direccion, "Correo": c.correo,
        "Teléfono": c.telefono ?? "—", "Deportista": c.deportista ?? "—", "Registrado": horaLegible(c.creado_en!), "Última actualización": horaLegible(c.actualizado_en!),
      })}</div>
<div class="tarjeta"><h2>Facturas autorizadas</h2>${hist.map((h) => `<div class="fila lista"><a class="k" href="/solicitud/${e(h.id)}">${e(h.numero)}<br><small>${e(h.campo_valor)}</small></a><span class="v">$${formato(h.total_centavos)}<br><small>${e(h.fecha_emision)}</small></span></div>`).join("") || "<p class='nota'>Aún no tiene facturas autorizadas.</p>"}</div>
<a class="btn btn-sec" href="/clientes">Volver a clientes</a>`, nonce);
    }

    m = /^\/solicitud\/([A-Za-z0-9-]+)$/.exec(ruta);
    if (m && req.method === "GET") return vistaSolicitud(env, m[1], nonce);
    m = /^\/solicitud\/([A-Za-z0-9-]+)\/reintentar$/.exec(ruta);
    if (m && req.method === "POST") {
      const r = await reintentarFallidas(env, { solicitudId: m[1] }, actor);
      if (r.facturas) {
        if (r.loteId) ctx.waitUntil(avanzarLote(env, r.loteId));
        else ctx.waitUntil(procesar(env, m[1]));
      }
      return Response.redirect(`${url.origin}/solicitud/${m[1]}`, 303);
    }

    m = /^\/solicitud\/([A-Za-z0-9-]+)\/enviar$/.exec(ruta);
    if (m && req.method === "POST") {
      const f = await req.formData();
      const previos = await enviosDe(env, m[1]);
      const r = await encolarEnvio(env, m[1], String(f.get("destinatario") ?? ""), previos.length ? "reenvio" : "manual", actor);
      if (!r.ok) return pagina("No se pudo enviar", `<div class="banda mal">${e(r.error)}</div><a class="btn btn-sec" href="/solicitud/${e(m[1])}">Volver a la factura</a>`, nonce);
      ctx.waitUntil(env.MOTOR ? env.MOTOR.correo(r.id) : procesarEnvio(env, r.id));
      return Response.redirect(`${url.origin}/solicitud/${m[1]}`, 303);
    }
    if (ruta === "/configuracion/correo" && req.method === "GET") return vistaCorreo(env, nonce);
    if (ruta === "/configuracion/correo" && req.method === "POST") {
      const f = await req.formData();
      const v = (k: string) => String(f.get(k) ?? "").trim();
      try {
        await guardarConfigCorreo(env, { remitente: v("remitente").toLowerCase(), nombre: v("nombre"), automatico: v("automatico") === "si" }, v("clave") || null, actor);
        const c = await configCorreo(env);
        if (!c?.claveGuardada) return vistaCorreo(env, nonce, "Guardado. Falta la contraseña de aplicación de Gmail.");
        return vistaCorreo(env, nonce, "Configuración de correo guardada.");
      } catch (err) {
        return vistaCorreo(env, nonce, (err as Error).message);
      }
    }
    if (ruta === "/envios" && req.method === "GET") {
      const r = (await env.DB.prepare("SELECT e.id, e.solicitud_id, e.destinatario, e.estado, e.intentos, e.ultimo_error, e.creado_en, s.serie, s.secuencial FROM envios e JOIN solicitudes s ON s.id = e.solicitud_id ORDER BY e.creado_en DESC LIMIT 100")
        .all<{ id: string; solicitud_id: string; destinatario: string; estado: string; intentos: number; ultimo_error: string | null; creado_en: string; serie: string; secuencial: number }>()).results;
      return pagina("Envíos por correo", `<div class="banda info">ENVÍOS POR CORREO</div><div class="tarjeta">${
        r.map((x) => `<div class="fila lista"><a class="k" href="/solicitud/${e(x.solicitud_id)}">${e(x.serie)}-${String(x.secuencial).padStart(9, "0")}<br><small>${e(x.destinatario)} · ${e(horaLegible(x.creado_en))}</small></a><span class="v"><span class="chip">${e(x.estado)}</span>${x.ultimo_error && x.estado !== "ENVIADO" ? `<br><small>${e(x.ultimo_error.slice(0, 120))}</small>` : ""}</span></div>`).join("") || "<p class='nota'>Aún no hay envíos.</p>"
      }</div><a class="btn btn-sec" href="/configuracion/correo">Configurar el correo</a><a class="btn btn-sec" href="/">Ir al panel</a>`, nonce);
    }
    m = /^\/solicitud\/([A-Za-z0-9-]+)\/sri$/.exec(ruta);
    if (m && req.method === "GET") return vistaEvidenciaSri(env, m[1], actor, nonce);
    m = /^\/solicitud\/([A-Za-z0-9-]+)\/sri\/(\d+)$/.exec(ruta);
    if (m && req.method === "GET") {
      const r = await env.DB.prepare("SELECT r.* FROM respuestas_sri r JOIN solicitudes s ON s.clave_acceso = r.clave_acceso WHERE s.id = ? AND r.id = ?")
        .bind(m[1], Number(m[2])).first<{ respuesta: string; operacion: string; id: number }>();
      if (!r) return new Response("No encontrado", { status: 404 });
      return new Response(r.respuesta, { headers: { "Content-Type": "application/xml; charset=utf-8", "Content-Disposition": `attachment; filename="respuesta-sri-${r.operacion}-${r.id}.xml"`, "Cache-Control": "no-store" } });
    }

    const respLote = await rutasLote(req, env, ctx, ruta, actor, nonce);
    if (respLote) return respLote;

    m = /^\/documento\/(\d{49})\/(pdf|xml)$/.exec(ruta);
    if (m && req.method === "GET") {
      await auditar(env, actor, "documento_descargado", null, { clave: m[1], tipo: m[2] });
      return documento(env, m[1], m[2]);
    }

    if (ruta === "/exportar" && req.method === "GET") {
      await auditar(env, actor, "exportacion_completa");
      return new Response(JSON.stringify(await exportarTodo(env), null, 1), {
        headers: { "Content-Type": "application/json", "Content-Disposition": `attachment; filename="kings-riders-exportacion.json"`, "Cache-Control": "no-store" },
      });
    }
    if (ruta === "/respaldos" && req.method === "POST") {
      // Un lote incremental en su propia invocación (límite de CPU del plan gratuito).
      const r = env.MOTOR ? await env.MOTOR.respaldo(0) : await crearRespaldo(env);
      await auditar(env, actor, "respaldo_manual", null, r ?? { sin_cambios: true });
      return Response.redirect(`${url.origin}/respaldos`, 303);
    }
    if (ruta === "/respaldos" && req.method === "GET") {
      const r = (await env.DB.prepare("SELECT id, creado_en, bytes, sha256, filas FROM respaldos ORDER BY creado_en DESC LIMIT 200").all<{ id: string; creado_en: string; bytes: number; sha256: string; filas: number }>()).results;
      return pagina("Respaldos", `<div class="banda info">RESPALDOS CIFRADOS</div><div class="tarjeta">${
        r.map((x) => `<div class="fila"><a class="k" href="/respaldos/${e(x.id)}">${e(horaLegible(x.creado_en))}</a><span class="v">${x.filas} cambios · ${Math.ceil(x.bytes / 1024)} KB</span></div>`).join("") || "<p class='nota'>Sin respaldos todavía.</p>"
      }</div><p class="nota">Respaldos incrementales: cada lote guarda solo lo nuevo; todos juntos forman el respaldo completo. Se crean solos cada 2 minutos si hubo cambios. Se descifran con scripts/restaurar.mjs y la clave de respaldo que guardas fuera de Cloudflare. Los PDF se regeneran a partir de las facturas.</p><a class="btn btn-sec" href="/">Ir al panel</a>`, nonce);
    }
    m = /^\/respaldos\/(respaldo-[A-Za-z0-9-]+)$/.exec(ruta);
    if (m && req.method === "GET") {
      const b = await env.DB.prepare("SELECT contenido FROM respaldos WHERE id=?").bind(m[1]).first<{ contenido: ArrayBuffer }>();
      if (!b) return new Response("No existe.", { status: 404 });
      await auditar(env, actor, "respaldo_descargado", null, { id: m[1] });
      return new Response(aBytes(b.contenido), { headers: { "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename="${m[1]}.krs"`, "Cache-Control": "no-store" } });
    }

    if (ruta === "/diagnostico/sri" && req.method === "GET") {
      // Comprueba desde Cloudflare la conexión con el ambiente de PRUEBAS del SRI (solo lectura de los WSDL).
      const res: Record<string, string> = {};
      for (const s of ["RecepcionComprobantesOffline", "AutorizacionComprobantesOffline"]) {
        const t0 = Date.now();
        try {
          const r = await fetch(`${SRI_ACTIVO}/${s}?wsdl`, { signal: AbortSignal.timeout(20000) });
          const txt = await r.text();
          res[s] = `${r.ok && txt.includes("definitions") ? "OK" : "FALLA"} · HTTP ${r.status} · ${Date.now() - t0} ms`;
        } catch (err) {
          res[s] = `FALLA · ${(err as Error).message}`;
        }
      }
      // Consulta SOAP de solo lectura con una clave FICTICIA (RUC 0999999999001): el SRI responde "0 comprobantes".
      // Prueba el POST SOAP completo desde Cloudflare sin enviar ni crear nada.
      const t1 = Date.now();
      try {
        const a = await consultarAutorizacion(CLAVE_DIAGNOSTICO, { timeoutMs: 20000 });
        res["Consulta de autorización (SOAP)"] = `${a.estado === "SIN RESPUESTA" ? "OK" : "REVISAR"} · ${a.estado} · ${Date.now() - t1} ms`;
      } catch (err) {
        res["Consulta de autorización (SOAP)"] = `FALLA · ${(err as Error).message}`;
      }
      return pagina("Diagnóstico SRI", `<div class="banda info">CONEXIÓN CON EL SRI (${NOMBRE_AMBIENTE})</div><div class="tarjeta">${filas(res)}</div><a class="btn btn-sec" href="/">Ir al panel</a>`, nonce);
    }
    if (ruta === "/firma" && req.method === "GET") return vistaFirma(env, nonce);
    if (ruta === "/configuracion/emisor" && req.method === "GET") return vistaEmisor(env, nonce);
    if (ruta === "/configuracion/emisor" && req.method === "POST") {
      const f = await req.formData();
      const v = (k: string) => String(f.get(k) ?? "").replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();
      const e: Emisor = {
        ruc: v("ruc").replace(/\D/g, ""), razonSocial: v("razonSocial").toUpperCase(), nombreComercial: v("nombreComercial"),
        dirMatriz: v("dirMatriz"), dirEstablecimiento: v("dirEstablecimiento"), estab: v("estab"), ptoEmi: v("ptoEmi"),
        obligadoContabilidad: v("obligadoContabilidad") === "SI" ? "SI" : "NO",
        ...(v("regimen") in REGIMENES ? { regimen: v("regimen") as Regimen } : {}),
        ...(v("regimen") in REGIMENES && leyendaDeRegimen(v("regimen") as Regimen) ? { contribuyenteRimpe: leyendaDeRegimen(v("regimen") as Regimen) } : {}),
        ...(v("contribuyenteEspecial") ? { contribuyenteEspecial: v("contribuyenteEspecial") } : {}),
        ...(v("agenteRetencion") ? { agenteRetencion: v("agenteRetencion") } : {}),
      };
      try {
        if (!e.razonSocial || !e.dirMatriz || !e.dirEstablecimiento) throw new Error("Completa razón social y direcciones.");
        if (v("confirmo") !== "si") throw new Error("Marca la confirmación de que los datos son correctos.");
        if (!e.regimen) throw new Error("Elige tu régimen tributario.");
        await guardarEmisor(env, e, actor);
        return vistaEmisor(env, nonce, `Datos del emisor guardados. Se usarán en las próximas facturas (ambiente de ${NOMBRE_AMBIENTE}).`);
      } catch (err) {
        return vistaEmisor(env, nonce, (err as Error).message, e);
      }
    }
    if (ruta === "/firma/cliente.js" && req.method === "GET") {
      return new Response(firmaCliente, { headers: { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
    }
    if (ruta === "/firma" && req.method === "POST") {
      // Llega solo la clave y el certificado abiertos en el iPad; nunca el .p12 ni la contraseña.
      try {
        if (!(req.headers.get("Content-Type") ?? "").startsWith("application/json")) throw new Error("Formato no admitido.");
        const r = await cargarFirma(env, await req.json());
        await auditar(env, actor, "firma_cargada", null, { titular: r.titular, validoHasta: r.validoHasta });
        return Response.json({ ok: true, mensaje: `Firma de ${r.titular} guardada y cifrada. Válida hasta ${horaLegible(r.validoHasta)}.` });
      } catch (err) {
        await auditar(env, actor, "firma_rechazada", null, { error: (err as Error).message });
        return Response.json({ ok: false, mensaje: (err as Error).message }, { status: 400 });
      }
    }

    return new Response("No existe.", { status: 404 });
  },

  async scheduled(evento: ScheduledController, env: Env, ctx: ExecutionContext) {
    // Un solo cron (cada 2 min): continúa emisiones pendientes y crea un lote de respaldo si hubo cambios.
    // Cada trabajo pesado corre en su propia invocación a través de MOTOR.
    void evento;
    ctx.waitUntil(procesarPendientes(env));
    ctx.waitUntil(procesarEnviosPendientes(env));
    ctx.waitUntil(caducarLotes(env).then(() => avanzarLotesPendientes(env)));
    ctx.waitUntil(env.MOTOR ? env.MOTOR.respaldo(60).then(() => undefined) : crearRespaldo(env, 60).then(() => undefined));
  },
} satisfies ExportedHandler<Env>;

export type { FormaPago };
