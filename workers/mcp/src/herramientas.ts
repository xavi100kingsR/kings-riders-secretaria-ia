/** Herramientas MCP de la secretaría. Ninguna aprueba, firma ni emite. */
import type { SecretariaAPI } from "../../aprobacion/src/index";

const FORMAS = ["01", "15", "16", "17", "18", "19", "20", "21"];

export const HERRAMIENTAS = [
  {
    name: "estado_sistema",
    title: "Estado del sistema",
    description: "Muestra el ambiente (PRUEBAS), si la producción está deshabilitada, la serie de emisión, el estado de la firma y las formas de pago.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "buscar_cliente",
    title: "Buscar cliente",
    description: "Busca clientes registrados por cédula/RUC (exacto) o por nombre, deportista o correo (parcial). Úsalo siempre antes de pedir datos a Xavier.",
    inputSchema: { type: "object", properties: { consulta: { type: "string", description: "Cédula, RUC, nombre, deportista o correo" } }, required: ["consulta"], additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "registrar_cliente",
    title: "Registrar o actualizar cliente",
    description: "Registra o actualiza un cliente identificado por su cédula o RUC. SOLO después de mostrar los datos a Xavier y recibir su confirmación expresa (confirmado_por_xavier=true). Nunca inventes datos.",
    inputSchema: {
      type: "object",
      properties: {
        identificacion: { type: "string", description: "Cédula (10 dígitos) o RUC (13 dígitos)" },
        nombre: { type: "string", description: "Nombres y apellidos o razón social" },
        direccion: { type: "string" },
        correo: { type: "string" },
        telefono: { type: "string" },
        deportista: { type: "string", description: "Deportista asociado, si corresponde" },
        notas: { type: "string" },
        confirmado_por_xavier: { type: "boolean", description: "true solo si Xavier confirmó estos datos exactos" },
      },
      required: ["identificacion", "nombre", "direccion", "correo", "confirmado_por_xavier"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  {
    name: "historial_cliente",
    title: "Historial de facturación",
    description: "Lista las facturas AUTORIZADAS de un cliente.",
    inputSchema: { type: "object", properties: { identificacion: { type: "string" } }, required: ["identificacion"], additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "preparar_factura",
    title: "Preparar previsualización de factura",
    description:
      "Crea la previsualización completa (NO emite). Parámetros fijos: 0001 ENSEÑANZA, cantidad 1, IVA 0%, ICE 0, sin propina, campo adicional 'Enseñanza y clases de ciclismo'. " +
      "Devuelve el enlace privado donde SOLO Xavier puede aprobar. Muestra a Xavier toda la previsualización y el enlace. Revisa los posibles duplicados que devuelve.",
    inputSchema: {
      type: "object",
      properties: {
        identificacion: { type: "string", description: "Cédula o RUC del cliente ya registrado" },
        precio_unitario: { type: "string", description: "Valor exacto indicado por Xavier, p. ej. 50 o 50.00" },
        forma_pago: { type: "string", enum: FORMAS, description: "Forma de pago REAL: 01 efectivo, 16 débito, 19 crédito, 20 transferencia/otros sistema financiero, etc." },
        descripcion_adicional: { type: "string", description: "Texto exacto que dio Xavier para el campo adicional (p. ej. Diciembre 2026 – noviembre 2027)" },
        descuento: { type: "string", description: "Solo si Xavier lo indicó. Por defecto 0" },
        corrige_a: { type: "string", description: "Id de la solicitud que se corrige (la invalida)" },
      },
      required: ["identificacion", "precio_unitario", "forma_pago", "descripcion_adicional"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: "consultar_factura",
    title: "Consultar estado de una factura",
    description: "Estado real de una solicitud: número, clave de acceso, autorización del SRI y enlaces al RIDE (PDF) y XML cuando está AUTORIZADA.",
    inputSchema: { type: "object", properties: { solicitud_id: { type: "string" } }, required: ["solicitud_id"], additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "listar_facturas",
    title: "Listar solicitudes",
    description: "Lista solicitudes recientes, opcionalmente por estado (PENDIENTE, AUTORIZADA, CORRECCION_SOLICITADA, CANCELADA, INCIERTO...).",
    inputSchema: {
      type: "object",
      properties: { estado: { type: "string" }, limite: { type: "number", minimum: 1, maximum: 100 } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
];

function texto(v: unknown): string {
  return JSON.stringify(v, null, 2);
}

function str(a: Record<string, unknown>, k: string, requerido = true): string {
  const v = a[k];
  if (v === undefined || v === null || v === "") {
    if (requerido) throw new Error(`Falta el parámetro ${k}.`);
    return "";
  }
  return String(v);
}

export async function ejecutarHerramienta(api: Service<SecretariaAPI>, nombre: string, a: Record<string, unknown>): Promise<string> {
  switch (nombre) {
    case "estado_sistema":
      return texto(await api.estadoSistema());
    case "buscar_cliente": {
      const r = await api.buscarClientes(str(a, "consulta"));
      return r.length ? texto(r) : "No hay clientes que coincidan. Pide a Xavier los datos (o una foto/documento) y confírmalos antes de registrar.";
    }
    case "registrar_cliente":
      return texto(await api.guardarCliente({
        identificacion: str(a, "identificacion"), nombre: str(a, "nombre"), direccion: str(a, "direccion"), correo: str(a, "correo"),
        telefono: str(a, "telefono", false) || undefined, deportista: str(a, "deportista", false) || undefined, notas: str(a, "notas", false) || undefined,
      }, a.confirmado_por_xavier === true));
    case "historial_cliente":
      return texto(await api.historialCliente(str(a, "identificacion")));
    case "preparar_factura": {
      const forma = str(a, "forma_pago");
      if (!FORMAS.includes(forma)) throw new Error("Forma de pago inválida.");
      const r = await api.prepararFactura({
        identificacion: str(a, "identificacion"), precioUnitario: str(a, "precio_unitario"), formaPago: forma as never,
        descripcionAdicional: str(a, "descripcion_adicional"), descuento: str(a, "descuento", false) || undefined, corrigeA: str(a, "corrige_a", false) || undefined,
      });
      if (!r.ok) return texto(r);
      const lineas = Object.entries(r.previsualizacion).map(([k, v]) => `• ${k}: ${v}`);
      const dup = r.posiblesDuplicados.length ? `\n⚠️ POSIBLE DUPLICADO: ${r.posiblesDuplicados.map((d) => `${d.id} (${d.estado})`).join(", ")}\n` : "";
      return `${r.estado}\n${dup}\n${lineas.join("\n")}\n\nAprobar, corregir o cancelar (solo Xavier, enlace de un solo uso): ${r.enlaceAprobacion}\nVálido hasta: ${r.expira}\nSolicitud: ${r.id}`;
    }
    case "consultar_factura": {
      const r = await api.consultarSolicitud(str(a, "solicitud_id"));
      return r ? texto(r) : "No existe esa solicitud.";
    }
    case "listar_facturas":
      return texto(await api.listarSolicitudes(str(a, "estado", false) || undefined, typeof a.limite === "number" ? a.limite : undefined));
    default:
      throw new Error(`Herramienta desconocida: ${nombre}`);
  }
}
