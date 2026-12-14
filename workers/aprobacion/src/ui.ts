/** Interfaz privada de aprobación (iPhone/iPad). Identidad visual de Kings Riders Ecuador. */
import { escaparHtml as e, horaLegible } from "./util";
import { AMBIENTE } from "../../../packages/core/src/factura";

export const COLORES = {
  fondo: "#0A0A0A",
  tarjeta: "#141414",
  tarjeta2: "#1B1B1B",
  borde: "#2A2A2A",
  texto: "#FFFFFF",
  suave: "#9A9AA3",
  acento: "#FFD100", // amarillo Kings Riders
  ok: "#34D399",
  alerta: "#F87171",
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
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
body{margin:0;background:${COLORES.fondo};color:${COLORES.texto};font:16px/1.45 -apple-system,BlinkMacSystemFont,"SF Pro Text","Helvetica Neue",Roboto,sans-serif;-webkit-text-size-adjust:100%;font-variant-numeric:tabular-nums}
.marco{max-width:620px;margin:0 auto;padding:calc(12px + env(safe-area-inset-top)) 18px calc(28px + env(safe-area-inset-bottom))}
header{display:flex;align-items:center;gap:14px;padding:10px 0 20px;border-bottom:1px solid ${COLORES.borde};margin-bottom:20px}
header .marca{font-weight:900;letter-spacing:.18em;font-size:15px}
header .sub{color:${COLORES.acento};font-size:11px;letter-spacing:.22em;font-weight:700;margin-top:2px}
.banda{border-radius:14px;padding:13px 16px;font-weight:800;font-size:14px;letter-spacing:.06em;margin-bottom:16px;text-align:center;text-transform:uppercase}
.pendiente{background:${COLORES.acento};color:#000}
.ok{background:rgba(52,211,153,.12);border:1px solid ${COLORES.ok};color:${COLORES.ok}}
.mal{background:rgba(248,113,113,.10);border:1px solid ${COLORES.alerta};color:${COLORES.alerta}}
.info{background:transparent;border:1px solid ${COLORES.acento};color:${COLORES.acento}}
.hero{background:linear-gradient(160deg,#1c1c1c 0%,#0f0f0f 100%);border:1px solid ${COLORES.borde};border-radius:22px;padding:22px 20px;margin-bottom:16px;position:relative;overflow:hidden}
.hero:before{content:"";position:absolute;left:0;top:0;bottom:0;width:5px;background:${COLORES.acento}}
.hero .et{color:${COLORES.suave};font-size:12px;letter-spacing:.16em;text-transform:uppercase;font-weight:700}
.hero .monto{font-size:44px;font-weight:900;color:${COLORES.acento};letter-spacing:-.02em;line-height:1.1;margin:6px 0 8px}
.hero .cliente{font-size:18px;font-weight:700}
.hero .det{color:${COLORES.suave};font-size:14px;margin-top:2px}
.tarjeta{background:${COLORES.tarjeta};border:1px solid ${COLORES.borde};border-radius:18px;padding:4px 18px;margin-bottom:14px}
.tarjeta h2{font-size:11px;letter-spacing:.2em;color:${COLORES.acento};margin:16px 0 4px;text-transform:uppercase;font-weight:800}
.fila{display:flex;justify-content:space-between;gap:16px;padding:12px 0;border-bottom:1px solid ${COLORES.borde}}
.fila:last-child{border-bottom:0}
.fila .k{color:${COLORES.suave};font-size:14px;flex:0 0 40%}
.fila .v{text-align:right;font-weight:600;word-break:break-word}
.btn{display:block;width:100%;border:0;border-radius:16px;padding:18px;font-size:16px;font-weight:900;margin:10px 0;cursor:pointer;letter-spacing:.08em;text-align:center;text-decoration:none;text-transform:uppercase}
.btn-aprobar{background:${COLORES.acento};color:#000;box-shadow:0 8px 24px rgba(255,209,0,.18)}
.btn-corregir{background:transparent;color:${COLORES.texto};border:1.5px solid ${COLORES.texto}}
.btn-cancelar{background:transparent;color:${COLORES.alerta};border:1.5px solid rgba(248,113,113,.6)}
.btn-sec{background:${COLORES.tarjeta2};color:${COLORES.texto};border:1px solid ${COLORES.borde};letter-spacing:.04em;text-transform:none;font-weight:700}
.btn[disabled]{opacity:.35}
textarea,input[type=search],input[type=password],input[type=file]{width:100%;border-radius:14px;border:1px solid ${COLORES.borde};background:#0f0f0f;color:${COLORES.texto};padding:14px;font:inherit}
textarea{min-height:96px}
.nota{color:${COLORES.suave};font-size:12.5px;text-align:center;margin:16px 0;line-height:1.5}
.oculto{display:none}
.lista a{color:${COLORES.texto};text-decoration:none}
.chip{display:inline-block;font-size:11px;font-weight:800;border-radius:999px;padding:3px 10px;background:${COLORES.tarjeta2};border:1px solid ${COLORES.borde};color:${COLORES.suave};letter-spacing:.06em}
.lote-item{background:${COLORES.tarjeta};border:1px solid ${COLORES.borde};border-radius:18px;padding:14px 16px;margin-bottom:12px}
.lote-item.dup{border-color:${COLORES.alerta}}
.lote-item .cab{display:flex;justify-content:space-between;gap:12px;align-items:flex-start}
.lote-item .n{color:${COLORES.acento};font-weight:900;font-size:13px;letter-spacing:.1em}
.lote-item .nom{font-weight:800;font-size:16px}
.lote-item .monto{font-weight:900;font-size:20px;color:${COLORES.acento};white-space:nowrap}
.lote-item .det{color:${COLORES.suave};font-size:13.5px;margin-top:4px;word-break:break-word}
.lote-item .alerta{color:${COLORES.alerta};font-size:13px;font-weight:700;margin-top:6px}
.opciones{display:flex;gap:6px;margin-top:12px}
.opciones label{flex:1;text-align:center;border:1px solid ${COLORES.borde};border-radius:12px;padding:10px 4px;font-size:13px;font-weight:800;cursor:pointer;background:${COLORES.tarjeta2}}
.opciones input{position:absolute;opacity:0;pointer-events:none}
.opciones input:checked+span{color:#000}
.opciones label:has(input:checked){background:${COLORES.acento};border-color:${COLORES.acento};color:#000}
.opciones label.corr:has(input:checked){background:${COLORES.texto};border-color:${COLORES.texto}}
.opciones label.excl:has(input:checked){background:${COLORES.alerta};border-color:${COLORES.alerta}}
.motivo-item{margin-top:8px}
.motivo-item input{width:100%;border-radius:12px;border:1px solid ${COLORES.borde};background:#0f0f0f;color:${COLORES.texto};padding:12px;font:inherit}
.nota.izq{margin:8px 0 0;text-align:left}
.nota a{color:inherit}
.cifras{display:grid;grid-template-columns:repeat(2,1fr);gap:10px;margin-bottom:14px}
.cifra{background:${COLORES.tarjeta};border:1px solid ${COLORES.borde};border-radius:16px;padding:12px 14px}
.cifra b{display:block;font-size:26px;font-weight:900}
.cifra span{color:${COLORES.suave};font-size:12px;letter-spacing:.08em;text-transform:uppercase;font-weight:700}
.cifra.ok b{color:${COLORES.ok}}.cifra.mal b{color:${COLORES.alerta}}.cifra.pend b{color:${COLORES.acento}}
.pie{border-top:1px solid ${COLORES.borde};margin-top:22px;padding-top:12px}
</style></head><body><div class="marco">
<header>${CORONA}<div><div class="marca">KINGS RIDERS · ECUADOR</div><div class="sub">SECRETARÍA IA</div></div></header>
${cuerpo}
<p class="nota pie">${AMBIENTE === "2" ? "Ambiente de PRODUCCIÓN del SRI · serie 001-101" : "Ambiente de PRUEBAS del SRI · Producción deshabilitada"}<br>BMX KINGS RIDERS ECUADOR</p>
</div></body></html>`;
  return new Response(html, { headers: cabecerasSeguras(nonce) });
}

export function cabecerasSeguras(nonce: string): HeadersInit {
  return {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; form-action 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'`,
    "Referrer-Policy": "same-origin",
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
<div class="hero"><div class="et">Valor total</div><div class="monto">${e(d["Valor total"])}</div>
<div class="cliente">${e(d["Cliente"])}</div><div class="det">0001 · ENSEÑANZA · ${e(d["Descripción adicional"])}</div></div>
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
  EXCLUIDA: { t: "EXCLUIDA DEL LOTE — NO EMITIDA", c: "info" },
  CADUCADA: { t: "ENLACE CADUCADO — NO EMITIDA", c: "mal" },
  APROBADA: { t: "APROBADA — PREPARANDO EMISIÓN", c: "info" },
  FIRMADA: { t: "FIRMADA — ENVIANDO AL SRI", c: "info" },
  ENVIADA: { t: "ENVIADA AL SRI — ESPERANDO RESPUESTA", c: "info" },
  RECIBIDA: { t: "RECIBIDA POR EL SRI — ESPERANDO AUTORIZACIÓN", c: "info" },
  INCIERTO: { t: "CONEXIÓN INTERRUMPIDA — CONSULTANDO AL SRI ANTES DE REINTENTAR", c: "pendiente" },
  DEVUELTA: { t: "DEVUELTA POR EL SRI — NO AUTORIZADA", c: "mal" },
  NO_AUTORIZADA: { t: "NO AUTORIZADA POR EL SRI", c: "mal" },
  AUTORIZADA: { t: "AUTORIZADA POR EL SRI", c: "ok" },
};

export interface ItemVistaLote {
  id: string;
  n: number;
  cliente: string;
  identificacion: string;
  correo: string;
  valor: string;
  formaPago: string;
  descripcion: string;
  descuento: string | null;
  centavos: number;
  alerta: string | null;
}

/** Página de aprobación del lote. Abrirla nunca emite: solo muestra la previsualización consolidada. */
export function vistaAprobacionLote(p: {
  id: string; version: string; expira: string; total: string; comunes: Record<string, string>; items: ItemVistaLote[]; nonce: string;
}): Response {
  const alertas = p.items.filter((i) => i.alerta).length;
  const tarjetas = p.items.map((i) => `
<div class="lote-item${i.alerta ? " dup" : ""}" data-centavos="${i.centavos}">
  <div class="cab"><div><div class="n">FACTURA ${i.n}</div><div class="nom">${e(i.cliente)}</div></div><div class="monto">${e(i.valor)}</div></div>
  <div class="det">${e(i.identificacion)} · ${e(i.correo)}<br>${e(i.formaPago)}${i.descuento ? ` · Descuento ${e(i.descuento)}` : ""}<br>«${e(i.descripcion)}»</div>
  ${i.alerta ? `<div class="alerta">⚠ POSIBLE DUPLICADO: ${e(i.alerta)}</div>` : ""}
  <div class="opciones">
    <label><input type="radio" name="d_${e(i.id)}" value="aprobar"${i.alerta ? "" : " checked"}><span>Aprobar</span></label>
    <label class="corr"><input type="radio" name="d_${e(i.id)}" value="corregir"><span>Corregir</span></label>
    <label class="excl"><input type="radio" name="d_${e(i.id)}" value="excluir"${i.alerta ? " checked" : ""}><span>Excluir</span></label>
  </div>
  <div class="motivo-item oculto"><input type="text" name="m_${e(i.id)}" maxlength="500" placeholder="¿Qué hay que corregir?"></div>
  <p class="nota izq"><a href="/solicitud/${e(i.id)}">Ver la previsualización completa de esta factura</a></p>
</div>`).join("");
  const cuerpo = `
<div class="banda pendiente">PENDIENTE DE APROBACIÓN — FACTURAS NO EMITIDAS</div>
${alertas ? `<div class="banda mal">${alertas} posible(s) duplicado(s): quedan marcados como «Excluir». Revísalos.</div>` : ""}
<div class="hero"><div class="et">Lote de facturas</div><div class="monto">${e(p.total)}</div>
<div class="cliente">${p.items.length} facturas</div><div class="det">Cada factura es independiente: su propio número, su propio RIDE y XML.</div></div>
<div class="tarjeta"><h2>Datos comunes a todas</h2>${filas(p.comunes)}</div>
<form method="post" id="f">
<input type="hidden" name="token" id="token"><input type="hidden" name="version" value="${e(p.version)}"><input type="hidden" name="accion" id="accion">
${tarjetas}
<p class="nota">Lote ${e(p.id)} · Enlace de un solo uso, válido hasta ${e(horaLegible(p.expira))}</p>
<div id="sin-token" class="banda mal oculto">Abre el enlace completo que te envió la secretaría para poder decidir.</div>
<button type="button" class="btn btn-aprobar" id="b-aprobar">APROBAR Y EMITIR LAS FACTURAS MARCADAS</button>
<div id="confirmar" class="oculto"><div class="banda ok" id="texto-confirmar"></div>
  <button type="submit" class="btn btn-aprobar" data-accion="aprobar">SÍ, EMITIR AHORA</button>
  <button type="button" class="btn btn-sec" id="b-volver">Volver</button></div>
<button type="button" class="btn btn-cancelar" id="b-cancelar">CANCELAR LOTE COMPLETO</button>
<div id="cancelar-caja" class="oculto"><button type="submit" class="btn btn-cancelar" data-accion="cancelar">SÍ, CANCELAR TODO EL LOTE</button></div>
</form>
<script nonce="${p.nonce}">
(function(){
  var m = /(?:^|[#&])t=([A-Za-z0-9_-]{20,})/.exec(location.hash);
  var botones = document.querySelectorAll('#f button');
  if (m) { document.getElementById('token').value = m[1]; history.replaceState(null, '', location.pathname); }
  else { document.getElementById('sin-token').classList.remove('oculto'); botones.forEach(function(b){b.disabled=true}); }
  function conteo(){
    var n=0,c=0,corr=0,ex=0;
    document.querySelectorAll('.lote-item').forEach(function(it){
      var v=(it.querySelector('input[type=radio]:checked')||{}).value;
      it.querySelector('.motivo-item').classList.toggle('oculto', v!=='corregir');
      if(v==='aprobar'){n++;c+=+it.getAttribute('data-centavos')} else if(v==='corregir'){corr++} else {ex++}
    });
    return {n:n,c:c,corr:corr,ex:ex};
  }
  function dinero(c){ return '$'+Math.floor(c/100)+'.'+String(c%100).padStart(2,'0'); }
  document.querySelectorAll('input[type=radio]').forEach(function(r){ r.addEventListener('change', function(){ conteo(); document.getElementById('confirmar').classList.add('oculto'); document.getElementById('b-aprobar').classList.remove('oculto'); }); });
  conteo();
  document.getElementById('b-aprobar').onclick = function(){
    var k=conteo();
    if(!k.n){ document.getElementById('texto-confirmar').textContent='No hay facturas marcadas para aprobar.'; document.getElementById('confirmar').classList.remove('oculto'); document.querySelector('[data-accion=aprobar]').disabled=true; return; }
    document.querySelector('[data-accion=aprobar]').disabled=false;
    document.getElementById('texto-confirmar').textContent='¿Confirmas la emisión de '+k.n+' factura(s) por '+dinero(k.c)+'?'+(k.corr?' '+k.corr+' a corregir.':'')+(k.ex?' '+k.ex+' excluida(s).':'');
    document.getElementById('confirmar').classList.remove('oculto'); this.classList.add('oculto');
  };
  document.getElementById('b-volver').onclick = function(){ document.getElementById('confirmar').classList.add('oculto'); document.getElementById('b-aprobar').classList.remove('oculto'); };
  document.getElementById('b-cancelar').onclick = function(){ document.getElementById('cancelar-caja').classList.toggle('oculto'); };
  document.querySelectorAll('[data-accion]').forEach(function(b){ b.addEventListener('click', function(){ document.getElementById('accion').value = b.getAttribute('data-accion'); }); });
  document.getElementById('f').addEventListener('submit', function(){ botones.forEach(function(b){ setTimeout(function(){b.disabled=true},0) }); });
})();
</script>`;
  return pagina("Aprobar lote", cuerpo, p.nonce);
}

/** Resumen del lote ya decidido: cifras, estado de cada factura, ZIP y reintentos. */
export function vistaEstadoLote(p: {
  id: string; titulo: string; clase: string; resumen: { autorizadas: number; rechazadas: number; pendientes: number; noEmitidas: number; totalAutorizado: string; totalLote: string };
  pausa: string | null; detenido: boolean; enCurso: boolean; hayFallidas: boolean;
  items: { id: string; n: number; cliente: string; valor: string; estado: string; numero: string | null; detalle: string | null }[];
  nonce: string;
}): Response {
  const r = p.resumen;
  const lista = p.items.map((i) => {
    const est = NOMBRE_ESTADO[i.estado] ?? { t: i.estado, c: "info" };
    return `<div class="fila lista"><a class="k" href="/solicitud/${e(i.id)}">${i.n}. ${e(i.cliente)}<br><span class="chip">${e(i.numero ?? est.t.split(" — ")[0])}</span>${i.detalle ? `<br><small>${e(i.detalle)}</small>` : ""}</a><span class="v">${e(i.valor)}<br><small>${e(i.estado === "AUTORIZADA" ? "AUTORIZADA" : est.t.split(" — ")[0])}</small></span></div>`;
  }).join("");
  const cuerpo = `
<div class="banda ${e(p.clase)}">${e(p.titulo)}</div>
${p.pausa ? `<div class="banda ${p.detenido ? "mal" : "pendiente"}">${e(p.pausa)}</div>` : ""}
<div class="cifras">
  <div class="cifra ok"><b>${r.autorizadas}</b><span>Autorizadas</span></div>
  <div class="cifra mal"><b>${r.rechazadas}</b><span>Rechazadas</span></div>
  <div class="cifra pend"><b>${r.pendientes}</b><span>Pendientes</span></div>
  <div class="cifra"><b>${r.noEmitidas}</b><span>No emitidas</span></div>
</div>
<div class="tarjeta">${filas({ "Total autorizado": r.totalAutorizado, "Total del lote": r.totalLote })}</div>
${r.autorizadas ? `<a class="btn btn-aprobar" href="/lotes/${e(p.id)}/zip">Descargar todo (ZIP: RIDE y XML)</a>` : ""}
${p.detenido ? `<form method="post" action="/lotes/${e(p.id)}/reanudar"><button class="btn btn-corregir">Reanudar el lote</button></form>` : ""}
${p.hayFallidas ? `<form method="post" action="/lotes/${e(p.id)}/reintentar" id="f-re"><button type="button" class="btn btn-corregir" id="b-re">Reintentar solo las fallidas</button>
<div id="re-caja" class="oculto"><div class="banda pendiente">Se consultará primero al SRI cada factura fallida; solo si el SRI no la tiene se reenvía el mismo comprobante (mismo número).</div><button class="btn btn-corregir">SÍ, REINTENTAR</button></div></form>
<script nonce="${p.nonce}">document.getElementById('b-re').onclick=function(){document.getElementById('re-caja').classList.toggle('oculto')};</script>` : ""}
<div class="tarjeta"><h2>Facturas del lote</h2>${lista}</div>
<p class="nota">Lote ${e(p.id)}${p.enCurso ? " · Esta página se actualiza sola mientras se emiten las facturas" : ""}</p>
<a class="btn btn-sec" href="/lotes">Todos los lotes</a><a class="btn btn-sec" href="/">Ir al panel</a>`;
  return pagina("Lote de facturas", cuerpo, p.nonce, { refrescar: p.enCurso ? 5 : undefined });
}
