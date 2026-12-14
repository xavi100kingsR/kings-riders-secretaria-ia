/**
 * Se ejecuta en el navegador de Xavier (Safari del iPad/iPhone), no en Cloudflare.
 * Abre el .p12 localmente con la contraseña y envía SOLO la clave privada y el certificado al servicio, que los
 * cifra. El archivo .p12 y la contraseña nunca salen del dispositivo. Motivo adicional: abrir un .p12 cuesta
 * 30–80 ms de CPU, más que el límite de 10 ms del plan gratuito de Cloudflare.
 */
import { abrirP12 } from "../../../packages/core/src/xades";

function b64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

const form = document.getElementById("form-firma") as HTMLFormElement | null;
const estado = document.getElementById("estado-firma")!;
form?.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const archivo = (form.elements.namedItem("p12") as HTMLInputElement).files?.[0];
  const campoClave = form.elements.namedItem("clave") as HTMLInputElement;
  const boton = form.querySelector("button")!;
  if (!archivo || !campoClave.value) return;
  // Sin atributo "accept" (iOS Safari no abre el selector con .p12): el tipo se comprueba aquí.
  if (!/\.(p12|pfx)$/i.test(archivo.name) || archivo.size > 200_000) {
    estado.textContent = "Elige el archivo de tu firma electrónica (.p12 o .pfx).";
    return;
  }
  boton.disabled = true;
  estado.textContent = "Abriendo la firma en este dispositivo…";
  let c: ReturnType<typeof abrirP12>;
  try {
    c = abrirP12(new Uint8Array(await archivo.arrayBuffer()), campoClave.value);
  } catch (e) {
    const m = (e as Error).message;
    estado.textContent = `No se pudo abrir la firma: ${/MAC|password|contrase|Invalid/i.test(m) ? "contraseña incorrecta o archivo no válido" : m}`;
    boton.disabled = false;
    return;
  } finally {
    campoClave.value = ""; // la contraseña no se guarda ni se envía
  }
  try {
    const material = { ...c, pkcs8: b64(c.pkcs8), validoDesde: c.validoDesde.toISOString(), validoHasta: c.validoHasta.toISOString() };
    estado.textContent = `Firma de ${c.titular} abierta. Guardando de forma cifrada…`;
    const r = await fetch("/firma", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(material) });
    const j = (await r.json()) as { ok: boolean; mensaje: string };
    estado.textContent = j.mensaje;
    if (j.ok) form.remove();
  } catch (e) {
    estado.textContent = `La firma se abrió, pero no se pudo guardar: ${(e as Error).message}. Revisa la conexión e inténtalo de nuevo.`;
  } finally {
    boton.disabled = false;
  }
});
