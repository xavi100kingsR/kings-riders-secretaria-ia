/**
 * Medición de CPU de las piezas del lote que corren en UNA sola invocación (plan gratuito: 10 ms).
 * Se ejecuta con MEDIR_CPU=1 (proceso nuevo, en frío). Las consultas a D1 no cuentan: corren fuera del Worker.
 */
import { describe, it, expect } from "vitest";
import { crearZip, crc32 } from "../packages/core/src";
import { construirVersion, type Cliente } from "../workers/aprobacion/src/datos";
import { resumir } from "../workers/aprobacion/src/lotes";
import { vistaAprobacionLote } from "../workers/aprobacion/src/ui";
import { EMISOR_FICTICIO, cedulaFicticia } from "./ficticios";

const medir = process.env.MEDIR_CPU ? describe : describe.skip;
// Tiempo de CPU del proceso (no de reloj): esperar a la base de datos o al hilo de cifrado no cuenta, como en Workers.
const ms = async (f: () => unknown) => { const t = process.cpuUsage(); await f(); const d = process.cpuUsage(t); return +((d.user + d.system) / 1000).toFixed(2); };

medir("CPU por invocación (lote de 100 facturas)", () => {
  it("cada pieza queda bajo 10 ms", async () => {
    const env = { EMISOR_JSON: JSON.stringify(EMISOR_FICTICIO) } as never;
    const clientes: Cliente[] = Array.from({ length: 100 }, (_, i) => ({
      identificacion: cedulaFicticia(`17${String(i).padStart(7, "0")}`), tipo: "05", nombre: `CLIENTE FICTICIO ${i}`,
      direccion: "Calle Ficticia", correo: `c${i}@example.com`,
    }));
    const r: Record<string, number> = {};
    // Se prepara en partes de 20 facturas, cada una en su propia invocación (MOTOR.versiones).
    await crypto.subtle.digest("SHA-256", new Uint8Array(1)); // inicialización interna de Node, no existe en Workers
    await new Response("x").text();
    r["preparar 20 versiones (una parte)"] = await ms(async () => {
      for (const c of clientes.slice(0, 20)) await construirVersion(env, EMISOR_FICTICIO, c, { precioUnitario: "45.50", formaPago: "20", descripcionAdicional: "Enero 2027" });
    });
    const items = clientes.map((c, i) => ({ id: `FAC-20261214-${i}`, n: i + 1, cliente: c.nombre, identificacion: c.identificacion, correo: c.correo, valor: "$45.50", centavos: 4550, formaPago: "20 — Otros", descripcion: "Enero 2027", descuento: null, alerta: null }));
    r["página de aprobación (100)"] = await ms(() => vistaAprobacionLote({ id: "LOTE-X", version: "0".repeat(64), expira: new Date().toISOString(), total: "$4550.00", comunes: {}, items, nonce: "n" }));
    r["resumen (100)"] = await ms(() => resumir(items.map(() => ({ estado: "AUTORIZADA", total_centavos: 4550 }))));
    const pdf = new Uint8Array(12_000).fill(65);
    const xml = new Uint8Array(9_000).fill(66);
    r["CRC de 1 RIDE + 1 XML (invocación aparte)"] = await ms(() => { crc32(pdf); crc32(xml); });
    const entradas = Array.from({ length: 200 }, (_, i) => ({ nombre: `${i}.pdf`, datos: i % 2 ? xml : pdf, crc: 1 }));
    r["ensamblar ZIP de 100 facturas (2 MB)"] = await ms(() => crearZip(entradas));
    console.table(r);
    for (const v of Object.values(r)) expect(v).toBeLessThan(10);
  });
});
