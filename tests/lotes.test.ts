/**
 * Facturación por lotes: lógica de análisis, aprobación atómica de un solo uso, decisión de continuar, ZIP.
 * Usa SQLite real (node:sqlite) con las MISMAS migraciones que D1, para probar transacciones y disparadores.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, writeFileSync, mkdtempSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crearZip, crc32 } from "../packages/core/src";
import { guardarCliente } from "../workers/aprobacion/src/datos";
import {
  analizarLote, prepararLote, decidirLote, decidirContinuacion, limpiarValor, resumir, nombreEnZip, consultarLote,
  reintentarFallidas, avanzarLote, codigoError,
} from "../workers/aprobacion/src/lotes";
import { sha256Hex } from "../workers/aprobacion/src/util";
import { EMISOR_FICTICIO, cedulaFicticia } from "./ficticios";

/** Adaptador mínimo con la interfaz de D1 sobre SQLite. `batch` es una transacción, como en D1. */
function d1(db: DatabaseSync) {
  const preparar = (sql: string, valores: unknown[] = []) => ({
    bind: (...v: unknown[]) => preparar(sql, v),
    async all() { return { results: db.prepare(sql).all(...(valores as never[])) }; },
    async first() { return db.prepare(sql).get(...(valores as never[])) ?? null; },
    async run() { const r = db.prepare(sql).run(...(valores as never[])); return { meta: { changes: Number(r.changes) } }; },
    ejecutar() { return db.prepare(sql).run(...(valores as never[])); },
  });
  return {
    prepare: (sql: string) => preparar(sql),
    async batch(stmts: ReturnType<typeof preparar>[]) {
      db.exec("BEGIN");
      try {
        const r = stmts.map((s) => ({ meta: { changes: Number(s.ejecutar().changes) } }));
        db.exec("COMMIT");
        return r;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}

function entorno() {
  const db = new DatabaseSync(":memory:");
  const dir = join(__dirname, "..", "workers", "aprobacion", "migrations");
  for (const f of readdirSync(dir).sort()) db.exec(readFileSync(join(dir, f), "utf8"));
  return { db, env: { DB: d1(db), ENTORNO: "local", EMISOR_JSON: JSON.stringify(EMISOR_FICTICIO), URL_PUBLICA: "https://aprobacion.ejemplo" } as never };
}

const ced = (n: number) => cedulaFicticia(`17${String(n).padStart(7, "0")}`);

async function registrar(env: never, n: number, nombre: string) {
  const r = await guardarCliente(env, { identificacion: ced(n), nombre, direccion: `Calle Ficticia ${n}`, correo: `cliente${n}@example.com`, deportista: `Deportista ${n}` }, "prueba");
  expect(r.ok).toBe(true);
}

describe("valores dictados o de Excel", () => {
  it("limpia símbolos y separadores", () => {
    expect(limpiarValor("$ 660")).toBe("660");
    expect(limpiarValor("USD 45,50")).toBe("45.50");
    expect(limpiarValor("1,250.00")).toBe("1250.00");
    expect(limpiarValor(" 30 ")).toBe("30");
  });
});

describe("¿seguir con la siguiente factura?", () => {
  const rechazo = (c: string) => JSON.stringify([{ identificador: c, mensaje: "x" }]);
  it("sigue tras una autorizada o una que espera al SRI", () => {
    expect(decidirContinuacion("AUTORIZADA", null, null).accion).toBe("continuar");
    expect(decidirContinuacion("RECIBIDA", null, null).accion).toBe("continuar");
  });
  it("sigue tras un primer rechazo; se detiene si el mismo rechazo se repite", () => {
    expect(decidirContinuacion("DEVUELTA", rechazo("65"), null).accion).toBe("continuar");
    expect(decidirContinuacion("DEVUELTA", rechazo("65"), "35").accion).toBe("continuar");
    expect(decidirContinuacion("NO_AUTORIZADA", rechazo("35"), "35").accion).toBe("detener");
    expect(codigoError(rechazo("35"))).toBe("35");
  });
  it("pausa (sin gastar más números) si no hay conexión con el SRI o hay un error interno", () => {
    expect(decidirContinuacion("INCIERTO", "timeout", null)).toMatchObject({ accion: "esperar", segundos: 120 });
    expect(decidirContinuacion("APROBADA", "Firma no cargada", null).accion).toBe("esperar");
  });
});

describe("resumen final", () => {
  it("cuenta autorizadas, rechazadas, pendientes y no emitidas; ignora las reemplazadas", () => {
    const r = resumir([
      { estado: "AUTORIZADA", total_centavos: 5000 }, { estado: "AUTORIZADA", total_centavos: 3000 },
      { estado: "DEVUELTA", total_centavos: 100 }, { estado: "INCIERTO", total_centavos: 100 },
      { estado: "EXCLUIDA", total_centavos: 100 }, { estado: "REEMPLAZADA", total_centavos: 999 },
    ]);
    expect(r).toMatchObject({ facturas: 5, autorizadas: 2, rechazadas: 1, pendientes: 1, noEmitidas: 1, totalAutorizado: "$80.00" });
  });
});

describe("ZIP del lote", () => {
  it("produce un ZIP válido con nombres ordenados", () => {
    const a = new TextEncoder().encode("%PDF-1.4 ficticio");
    const b = new TextEncoder().encode("<xml>ficticio ñ</xml>");
    const zip = crearZip([
      { nombre: nombreEnZip("2026/12/1700000001/001-101-000000001.pdf", 1), datos: a, crc: crc32(a) },
      { nombre: nombreEnZip("2026/12/1700000001/001-101-000000001.xml", 1), datos: b },
      { nombre: "resumen.csv", datos: new TextEncoder().encode("N;Cliente\r\n") },
    ]);
    const dir = mkdtempSync(join(tmpdir(), "zip-"));
    writeFileSync(join(dir, "l.zip"), zip);
    const prueba = execFileSync("unzip", ["-t", join(dir, "l.zip")], { encoding: "utf8" });
    expect(prueba).toContain("No errors detected");
    const lista = execFileSync("unzip", ["-Z1", join(dir, "l.zip")], { encoding: "utf8" }).trim().split("\n");
    expect(lista).toEqual(["001_1700000001_001-101-000000001.pdf", "001_1700000001_001-101-000000001.xml", "resumen.csv"]);
    expect(execFileSync("unzip", ["-p", join(dir, "l.zip"), lista[1]], { encoding: "utf8" })).toBe("<xml>ficticio ñ</xml>");
  });
  it("CRC-32 estándar", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });
});

describe("lote en base de datos (SQLite con las migraciones reales)", () => {
  let env: never;
  let db: DatabaseSync;
  beforeEach(async () => {
    ({ env, db } = entorno());
    await registrar(env, 1, "María Fernanda Pérez López");
    await registrar(env, 2, "Juan Ficticio Andrade");
    await registrar(env, 3, "Juan Ficticio Borja");
  });

  it("analizar no crea nada y detecta clientes nuevos, ambiguos, datos faltantes, cédulas inválidas y duplicados", async () => {
    const r = await analizarLote(env, [
      { cliente: "maria perez", valor: "$660", formaPago: "01", descripcion: "Diciembre 2026 – noviembre 2027" },
      { cliente: ced(2), valor: "50", formaPago: "20", descripcion: "Enero 2027" },
      { cliente: ced(2), valor: "50.00", formaPago: "20", descripcion: "enero 2027" },
      { cliente: "Juan Ficticio", valor: "40", formaPago: "01", descripcion: "Enero 2027" },
      { cliente: ced(9), valor: "40", formaPago: "01", descripcion: "Enero 2027" },
      { cliente: ced(3), valor: "", formaPago: "", descripcion: "Enero 2027" },
      { cliente: "1700000000", valor: "40", formaPago: "01", descripcion: "Enero 2027" },
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.filas.map((f) => f.estado)).toEqual(["listo", "listo", "listo", "ambiguo", "cliente_nuevo", "datos_incompletos", "identificacion_invalida"]);
    expect(r.filas[0].cliente?.identificacion).toBe(ced(1));
    expect(r.filas[2].duplicadoDeFila).toBe(2);
    expect(r.filas[5].problemas.join(" ")).toMatch(/valor.*forma de pago/);
    expect(r.resumen).toMatchObject({ filas: 7, listas: 3, clientesNuevos: 1, ambiguas: 1, totalListas: "$760.00" });
    expect((db.prepare("SELECT count(*) n FROM solicitudes").get() as { n: number }).n).toBe(0);
  });

  it("preparar es todo o nada", async () => {
    const r = await prepararLote(env, [
      { identificacion: ced(1), precioUnitario: "660", formaPago: "01", descripcionAdicional: "Dic 2026" },
      { identificacion: ced(9), precioUnitario: "40", formaPago: "01", descripcionAdicional: "Ene 2027" },
    ], "voz", undefined, "secretaria");
    expect(r.ok).toBe(false);
    expect((db.prepare("SELECT count(*) n FROM lotes").get() as { n: number }).n).toBe(0);
    expect((db.prepare("SELECT count(*) n FROM solicitudes").get() as { n: number }).n).toBe(0);
  });

  it("aprueba de una vez con decisiones individuales, un solo uso y versión exacta", async () => {
    const p = await prepararLote(env, [
      { identificacion: ced(1), precioUnitario: "660", formaPago: "01", descripcionAdicional: "Dic 2026 – nov 2027" },
      { identificacion: ced(2), precioUnitario: "50", formaPago: "20", descripcionAdicional: "Enero 2027" },
      { identificacion: ced(2), precioUnitario: "50", formaPago: "20", descripcionAdicional: "Enero 2027" },
      { identificacion: ced(3), precioUnitario: "45", formaPago: "16", descripcionAdicional: "Enero 2027" },
    ], "excel", "pagos-enero.xlsx", "secretaria");
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.estado).toBe("PENDIENTE DE APROBACIÓN — FACTURAS NO EMITIDAS");
    expect(p.total).toBe("$805.00");
    expect(p.facturas[2].posibleDuplicado).toMatch(/repite la factura 2/);
    const token = /#t=(.+)$/.exec(p.enlaceAprobacion)![1];
    const lote = db.prepare("SELECT * FROM lotes WHERE id=?").get(p.id) as { version_hash: string; token_hash: string };
    expect(lote.token_hash).toBe(await sha256Hex(token));
    expect(lote.token_hash).not.toContain(token);
    // Las facturas del lote no tienen enlace propio.
    expect((db.prepare("SELECT count(*) n FROM solicitudes WHERE lote_id=? AND token_hash IS NULL").get(p.id) as { n: number }).n).toBe(4);

    const ids = p.facturas.map((f) => f.solicitud);
    const dec = { [ids[0]]: { decision: "aprobar" as const }, [ids[1]]: { decision: "aprobar" as const }, [ids[2]]: { decision: "excluir" as const }, [ids[3]]: { decision: "corregir" as const, motivo: "El valor es 40" } };
    expect((await decidirLote(env, p.id, "x".repeat(43), lote.version_hash, "aprobar", dec, "xavier")).ok).toBe(false);
    expect((await decidirLote(env, p.id, token, "0".repeat(64), "aprobar", dec, "xavier")).ok).toBe(false);
    const sinDecision = await decidirLote(env, p.id, token, lote.version_hash, "aprobar", { [ids[0]]: { decision: "aprobar" } }, "xavier");
    expect(sinDecision.ok).toBe(false);
    const r = await decidirLote(env, p.id, token, lote.version_hash, "aprobar", dec, "xavier");
    expect(r).toMatchObject({ ok: true, estado: "EN_PROCESO", aprobadas: 2 });
    const estados = Object.fromEntries((db.prepare("SELECT id, estado FROM solicitudes").all() as { id: string; estado: string }[]).map((x) => [x.id, x.estado]));
    expect([estados[ids[0]], estados[ids[1]], estados[ids[2]], estados[ids[3]]]).toEqual(["APROBADA", "APROBADA", "EXCLUIDA", "CORRECCION_SOLICITADA"]);
    // Un solo uso
    const otra = await decidirLote(env, p.id, token, lote.version_hash, "cancelar", {}, "xavier");
    expect(otra.ok).toBe(false);
    // Los datos aprobables y el lote de cada factura son inmutables; nada se borra.
    expect(() => db.prepare("UPDATE solicitudes SET lote_id='OTRO' WHERE id=?").run(ids[0])).toThrow(/no puede cambiar/);
    expect(() => db.prepare("UPDATE lotes SET total_centavos=1 WHERE id=?").run(p.id)).toThrow(/inmutables/);
    expect(() => db.prepare("DELETE FROM lotes").run()).toThrow(/Prohibido/);
    const c = await consultarLote(env, p.id);
    expect(c?.resumen).toMatchObject({ facturas: 4, enProceso: 2, noEmitidas: 2 });
    expect(c?.facturas[3].motivo).toBe("El valor es 40");
  });

  it("cancelar el lote no emite nada", async () => {
    const p = await prepararLote(env, [{ identificacion: ced(1), precioUnitario: "10", formaPago: "01", descripcionAdicional: "X" }], "texto", undefined, "secretaria");
    if (!p.ok) throw new Error("no preparó");
    const token = /#t=(.+)$/.exec(p.enlaceAprobacion)![1];
    const v = (db.prepare("SELECT version_hash v FROM lotes").get() as { v: string }).v;
    expect((await decidirLote(env, p.id, token, v, "cancelar", {}, "xavier")).ok).toBe(true);
    expect(db.prepare("SELECT estado FROM solicitudes").all()).toEqual([{ estado: "CANCELADA" }]);
    expect((db.prepare("SELECT estado FROM lotes").get() as { estado: string }).estado).toBe("CANCELADO");
  });

  it("procesa en orden, sigue tras un rechazo, se detiene ante rechazos repetidos y reintenta solo las fallidas", async () => {
    const items = [1, 2, 3, 1, 2].map((n, i) => ({ identificacion: ced(n), precioUnitario: String(10 + i), formaPago: "01" as const, descripcionAdicional: `Mes ${i}` }));
    const p = await prepararLote(env, items, "texto", undefined, "secretaria");
    if (!p.ok) throw new Error("no preparó");
    const token = /#t=(.+)$/.exec(p.enlaceAprobacion)![1];
    const v = (db.prepare("SELECT version_hash v FROM lotes").get() as { v: string }).v;
    await decidirLote(env, p.id, token, v, "aprobar", Object.fromEntries(p.facturas.map((f) => [f.solicitud, { decision: "aprobar" as const }])), "xavier");

    // Motor simulado: la factura 2 es rechazada (código 65); las 3 y 4 con el mismo código 35 → se detiene.
    const resultado: Record<number, { estado: string; ultimo_error: string | null }> = {
      1: { estado: "AUTORIZADA", ultimo_error: null },
      2: { estado: "DEVUELTA", ultimo_error: JSON.stringify([{ identificador: "65" }]) },
      3: { estado: "DEVUELTA", ultimo_error: JSON.stringify([{ identificador: "35" }]) },
      4: { estado: "DEVUELTA", ultimo_error: JSON.stringify([{ identificador: "35" }]) },
      5: { estado: "AUTORIZADA", ultimo_error: null },
    };
    const orden: number[] = [];
    (env as { MOTOR: unknown }).MOTOR = {
      async procesar(id: string) {
        const n = (db.prepare("SELECT lote_orden n FROM solicitudes WHERE id=?").get(id) as { n: number }).n;
        orden.push(n);
        db.prepare("UPDATE solicitudes SET estado=?, ultimo_error=? WHERE id=?").run(resultado[n].estado, resultado[n].ultimo_error, id);
        db.prepare("UPDATE solicitudes SET clave_acceso=?, xml_firmado='<x/>' WHERE id=? AND xml_firmado IS NULL").run(String(n).padStart(49, "0"), id);
        return resultado[n];
      },
    };
    const r1 = await avanzarLote(env, p.id, { maxFacturas: 10, maxMs: 5000 });
    expect(orden).toEqual([1, 2, 3, 4]);
    expect(r1.procesadas).toBe(4);
    const lote = db.prepare("SELECT estado, pausa_motivo FROM lotes").get() as { estado: string; pausa_motivo: string };
    expect(lote.estado).toBe("EN_PROCESO");
    expect(lote.pausa_motivo).toMatch(/código 35/);
    // Detenido: otra ronda no procesa nada hasta que Xavier reanude o reintente.
    expect((await avanzarLote(env, p.id)).procesadas).toBe(0);

    // Reintentar solo las fallidas: vuelven a "incierto" (se consulta primero al SRI), sin tocar las autorizadas.
    const re = await reintentarFallidas(env, { loteId: p.id }, "xavier");
    expect(re.facturas).toBe(3);
    expect(db.prepare("SELECT lote_orden n, estado FROM solicitudes ORDER BY lote_orden").all()).toEqual([
      { n: 1, estado: "AUTORIZADA" }, { n: 2, estado: "INCIERTO" }, { n: 3, estado: "INCIERTO" }, { n: 4, estado: "INCIERTO" }, { n: 5, estado: "APROBADA" },
    ]);
    resultado[2] = resultado[3] = resultado[4] = { estado: "AUTORIZADA", ultimo_error: null };
    orden.length = 0;
    await avanzarLote(env, p.id, { maxFacturas: 10, maxMs: 5000 });
    expect(orden).toEqual([2, 3, 4, 5]);
    expect((db.prepare("SELECT estado FROM lotes").get() as { estado: string }).estado).toBe("TERMINADO");
    expect((await consultarLote(env, p.id))?.resumen).toMatchObject({ autorizadas: 5, rechazadas: 0, pendientes: 0 });
  });

  it("sin conexión con el SRI: pausa automática sin seguir gastando números", async () => {
    const p = await prepararLote(env, [1, 2, 3].map((n) => ({ identificacion: ced(n), precioUnitario: "10", formaPago: "01" as const, descripcionAdicional: "X" })), "texto", undefined, "secretaria");
    if (!p.ok) throw new Error("no preparó");
    const token = /#t=(.+)$/.exec(p.enlaceAprobacion)![1];
    const v = (db.prepare("SELECT version_hash v FROM lotes").get() as { v: string }).v;
    await decidirLote(env, p.id, token, v, "aprobar", Object.fromEntries(p.facturas.map((f) => [f.solicitud, { decision: "aprobar" as const }])), "xavier");
    let llamadas = 0;
    (env as { MOTOR: unknown }).MOTOR = {
      async procesar(id: string) {
        llamadas++;
        db.prepare("UPDATE solicitudes SET estado='INCIERTO', proximo_intento=? WHERE id=?").run(new Date(Date.now() + 120_000).toISOString(), id);
        return { estado: "INCIERTO", ultimo_error: "Sin conexión" };
      },
    };
    await avanzarLote(env, p.id, { maxFacturas: 10, maxMs: 5000 });
    expect(llamadas).toBe(1);
    const l = db.prepare("SELECT pausa_hasta, pausa_motivo FROM lotes").get() as { pausa_hasta: string; pausa_motivo: string | null };
    expect(l.pausa_motivo).toBeNull();
    expect(l.pausa_hasta > new Date().toISOString()).toBe(true);
    expect((await avanzarLote(env, p.id)).reservado).toBe(false);
  });
});
