/** Interfaz privada de aprobación (iPhone/iPad). Identidad visual de Kings Riders Ecuador. */
import { escaparHtml as e, horaLegible } from "./util";

export const COLORES = {
  fondo: "#0b0b0f",
  tarjeta: "#16161d",
  borde: "#2a2a35",
  texto: "#f4f4f6",
  suave: "#a3a3b2",
  acento: "#d4a72c", // dorado "Kings"
  ok: "#2fbf71",
  alerta: "#e5484d",
  aviso: "#f5a524",
};

const CORONA = `<svg viewBox="0 0 64 40" width="44" height="28" aria-hidden="true"><path fill="${COLORES.acento}" d="M4 34 0 6l16 12L32 0l16 18L64 6l-4 28z"/><rect x="4" y="36" width="56" height="4" rx="1" fill="${COLORES.acento}"/></svg>`;

export function pagina(titulo: string, cuerpo: string, nonce: string, opciones: { refrescar?: number } = {}): Response {
  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex,nofollow">
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="theme-color" content="${COLORES.fondo}">
${opciones.refrescar ? `<meta http-equiv="refresh" content="${opciones.refrescar}">` : ""}
<title>${e(titulo)} · Kings Riders</title>
<style nonce="${nonce}">
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;background:${COLORES.fondo};color:${COLORES.texto};font:16px/1.45 -apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",Roboto,sans-serif;-webkit-text-size-adjust:100%}
.marco{max-width:640px;margin:0 auto;padding:max(16px,env(safe-area-inset-top)) 16px calc(24px + env(safe-area-inset-bottom))}
header{display:flex;align-items:center;gap:12px;padding:8px 0 18px}
header .marca{font-weight:800;letter-spacing:.14em;font-size:15px}
header .sub{color:${COLORES.suave};font-size:12px;letter-spacing:.08em}
.banda{border-radius:14px;padding:14px 16px;font-weight:800;letter-spacing:.02em;margin-bottom:16px;text-align:center}
.pendiente{background:rgba(245,165,36,.12);border:1px solid ${COLORES.aviso};color:${COLORES.aviso}}
.ok{background:rgba(47,191,113,.12);border:1px solid ${COLORES.ok};color:${COLORES.ok}}
.mal{background:rgba(229,72,77,.12);border:1px solid ${COLORES.alerta};color:${COLORES.alerta}}
.info{background:rgba(212,167,44,.10);border:1px solid ${COLORES.acento};color:${COLORES.acento}}
.tarjeta{background:${COLORES.tarjeta};border:1px solid ${COLORES.borde};border-radius:16px;padding:6px 16px;margin-bottom:14px}
.tarjeta h2{font-size:12px;letter-spacing:.12em;color:${COLORES.suave};margin:12px 0 4px;text-transform:uppercase}
.fila{display:flex;justify-content:space-between;gap:16px;padding:11px 0;border-bottom:1px solid ${COLORES.borde}}
.fila:last-child{border-bottom:0}
.fila .k{color:${COLORES.suave};font-size:14px;flex:0 0 42%}
.fila .v{text-align:right;font-weight:600;word-break:break-word}
.total{display:flex;justify-content:space-between;align-items:baseline;padding:16px 0}
.total .v{font-size:32px;font-weight:800;color:${COLORES.acento}}
.btn{display:block;width:100%;border:0;border-radius:14px;padding:17px;font-size:17px;font-weight:800;margin:10px 0;cursor:pointer;letter-spacing:.02em;text-align:center;text-decoration:none}
.btn-aprobar{background:${COLORES.ok};color:#04140b}
.btn-corregir{background:transparent;color:${COLORES.aviso};border:2px solid ${COLORES.aviso}}
.btn-cancelar{background:transparent;color:${COLORES.alerta};border:2px solid ${COLORES.alerta}}
.btn-sec{background:${COLORES.borde};color:${COLORES.texto}}
.btn[disabled]{opacity:.4}
textarea{width:100%;min-height:96px;border-radius:12px;border:1px solid ${COLORES.borde};background:#0f0f14;color:${COLORES.texto};padding:12px;font:inherit}
.nota{color:${COLORES.suave};font-size:13px;text-align:center;margin:14px 0}
.oculto{display:none}
.lista a{color:${COLORES.texto};text-decoration:none}
.chip{display:inline-block;font-size:12px;font-weight:700;border-radius:999px;padding:3px 10px;border:1px solid ${COLORES.borde};color:${COLORES.suave}}
</style></head><body><div class="marco">
<header>${CORONA}<div><div class="marca">KINGS RIDERS · ECUADOR</div><div class="sub">SECRETARÍA IA · FACTURACIÓN</div></div></header>
${cuerpo}
<p class="nota">Ambiente de PRUEBAS del SRI · Producción deshabilitada</p>
</div></body></html>`;
  return new Response(html, { headers: cabecerasSeguras(nonce) });
}

export function cabecerasSeguras(nonce: string): HeadersInit {
  return {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; form-action 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'`,
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
  };
}

export function filas(datos: Record<string, string>, excluir: string[] = []): string {
  return Object.entries(datos)
    .filter(([k]) => !excluir.includes(k))
    .map(([k, v]) => `<div class="fila"><span class="k">${e(k)}</span><span class="v">${e(v)}</span></div>`)
    .join("");
}

export function vistaAprobacion(p: {
  id: string; version: string; datos: Record<string, string>; expira: string; duplicados: { id: string; estado: string }[]; nonce: string;
}): Response {
  const d = p.datos;
  const grupo = (t: string, claves: string[]) =>
    `<div class="tarjeta"><h2>${e(t)}</h2>${filas(Object.fromEntries(claves.filter((k) => k in d).map((k) => [k, d[k]])))}</div>`;
  const idClave = "RUC" in d ? "RUC" : "Cédula";
  const dup = p.duplicados.length
    ? `<div class="banda mal">POSIBLE DUPLICADO: ya existe ${p.duplicados.map((x) => `${e(x.id)} (${e(x.estado)})`).join(", ")} con el mismo cliente, valor y descripción.</div>`
    : "";
  const cuerpo = `
<div class="banda pendiente">PENDIENTE DE APROBACIÓN — FACTURA NO EMITIDA</div>
${dup}
<div class="tarjeta"><div class="total"><span class="k">Valor total</span><span class="v">${e(d["Valor total"])}</span></div></div>
${grupo("Cliente", ["Cliente", idClave, "Dirección", "Correo electrónico"])}
${grupo("Comprobante", ["Fecha de emisión", "Nombre comercial", "Establecimiento", "Punto de emisión", "Guía de remisión", "Ambiente"])}
${grupo("Detalle", ["Código y descripción", "Cantidad", "Precio unitario", "Descuento", "Impuestos", "Valor total"])}
${grupo("Pago y campo adicional", ["Forma de pago", "Campo adicional", "Descripción adicional"])}
<p class="nota">Solicitud ${e(p.id)} · Enlace de un solo uso, válido hasta ${e(horaLegible(p.expira))}</p>
<div id="sin-token" class="banda mal oculto">Abre el enlace completo que te envió la secretaría para poder decidir.</div>
<form method="post" id="f">
  <input type="hidden" name="token" id="token"><input type="hidden" name="version" value="${e(p.version)}">
  <input type="hidden" name="decision" id="decision">
  <button type="button" class="btn btn-aprobar" id="b-aprobar">APROBAR Y EMITIR FACTURA</button>
  <div id="confirmar" class="oculto"><div class="banda ok">¿Confirmas la emisión de esta factura por ${e(d["Valor total"])}?</div>
    <button type="submit" class="btn btn-aprobar" data-decision="aprobar">SÍ, EMITIR AHORA</button>
    <button type="button" class="btn btn-sec" id="b-volver">Volver</button></div>
  <button type="button" class="btn btn-corregir" id="b-corregir">SOLICITAR CORRECCIÓN</button>
  <div id="motivo-caja" class="oculto"><textarea name="motivo" id="motivo" placeholder="¿Qué hay que corregir?"></textarea>
    <button type="submit" class="btn btn-corregir" data-decision="corregir">ENVIAR CORRECCIÓN</button></div>
  <button type="button" class="btn btn-cancelar" id="b-cancelar">CANCELAR SOLICITUD</button>
  <div id="cancelar-caja" class="oculto"><button type="submit" class="btn btn-cancelar" data-decision="cancelar">SÍ, CANCELAR</button></div>
</form>
<script nonce="${p.nonce}">
(function(){
  var m = /(?:^|[#&])t=([A-Za-z0-9_-]{20,})/.exec(location.hash);
  if (m) { document.getElementById('token').value = m[1]; history.replaceState(null, '', location.pathname); }
  else { document.getElementById('sin-token').classList.remove('oculto'); document.querySelectorAll('#f button').forEach(function(b){b.disabled=true}); }
  function mostrar(id){ document.getElementById(id).classList.toggle('oculto'); }
  document.getElementById('b-aprobar').onclick = function(){ mostrar('confirmar'); this.classList.add('oculto'); };
  document.getElementById('b-volver').onclick = function(){ mostrar('confirmar'); document.getElementById('b-aprobar').classList.remove('oculto'); };
  document.getElementById('b-corregir').onclick = function(){ mostrar('motivo-caja'); };
  document.getElementById('b-cancelar').onclick = function(){ mostrar('cancelar-caja'); };
  document.querySelectorAll('[data-decision]').forEach(function(b){ b.addEventListener('click', function(){ document.getElementById('decision').value = b.getAttribute('data-decision'); }); });
  document.getElementById('f').addEventListener('submit', function(){ document.querySelectorAll('#f button').forEach(function(b){ setTimeout(function(){b.disabled=true},0) }); });
})();
</script>`;
  return pagina("Aprobar factura", cuerpo, p.nonce);
}

export const NOMBRE_ESTADO: Record<string, { t: string; c: string }> = {
  PENDIENTE: { t: "PENDIENTE DE APROBACIÓN — FACTURA NO EMITIDA", c: "pendiente" },
  CORRECCION_SOLICITADA: { t: "CORRECCIÓN SOLICITADA — FACTURA NO EMITIDA", c: "pendiente" },
  REEMPLAZADA: { t: "REEMPLAZADA POR UNA CORRECCIÓN — NO EMITIDA", c: "info" },
  CANCELADA: { t: "SOLICITUD CANCELADA — NO EMITIDA", c: "mal" },
  CADUCADA: { t: "ENLACE CADUCADO — NO EMITIDA", c: "mal" },
  APROBADA: { t: "APROBADA — PREPARANDO EMISIÓN", c: "info" },
  FIRMADA: { t: "FIRMADA — ENVIANDO AL SRI", c: "info" },
  ENVIADA: { t: "ENVIADA AL SRI — ESPERANDO RESPUESTA", c: "info" },
  RECIBIDA: { t: "RECIBIDA POR EL SRI — ESPERANDO AUTORIZACIÓN", c: "info" },
  INCIERTO: { t: "CONEXIÓN INTERRUMPIDA — CONSULTANDO AL SRI ANTES DE REINTENTAR", c: "pendiente" },
  DEVUELTA: { t: "DEVUELTA POR EL SRI — NO AUTORIZADA", c: "mal" },
  NO_AUTORIZADA: { t: "NO AUTORIZADA POR EL SRI", c: "mal" },
  AUTORIZADA: { t: "AUTORIZADA POR EL SRI (AMBIENTE DE PRUEBAS)", c: "ok" },
};
