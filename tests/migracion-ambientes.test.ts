/** Migración 0005: pruebas y producción con numeración independiente, sin perder datos ni protecciones. */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
// @ts-ignore: módulo de Node 22 (sin tipos en este proyecto)
import { DatabaseSync } from "node:sqlite";

const DIR = join(__dirname, "..", "workers", "aprobacion", "migrations");
const archivos = readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();

describe("migración 0005_ambientes", () => {
  it("conserva las facturas, separa contadores y mantiene los bloqueos", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON");
    const previas = archivos.filter((f) => f < "0005");
    for (const f of previas) db.exec(readFileSync(join(DIR, f), "utf8"));
    db.exec(`INSERT INTO clientes (identificacion,tipo,nombre,direccion,correo,busqueda,creado_en,actualizado_en) VALUES ('0100000009','05','X','d','c','x','t','t');
      INSERT INTO solicitudes (id,identificacion,datos_json,version_hash,total_centavos,campo_valor,estado,creado_en,actualizado_en,serie,secuencial,clave_acceso)
        VALUES ('FAC-1','0100000009','{}','h',100,'v','AUTORIZADA','t','t','001-101',1,'1412');
      INSERT INTO solicitudes (id,corrige_a,identificacion,datos_json,version_hash,total_centavos,campo_valor,estado,creado_en,actualizado_en)
        VALUES ('FAC-2','FAC-1','0100000009','{}','h',100,'v','PENDIENTE','t','t');
      INSERT INTO secuenciales VALUES ('001-101', 2);`);
    db.exec("BEGIN;" + readFileSync(join(DIR, "0005_ambientes.sql"), "utf8") + "COMMIT;");

    expect(db.prepare("SELECT id, ambiente, serie, secuencial, corrige_a FROM solicitudes ORDER BY id").all()).toEqual([
      { id: "FAC-1", ambiente: "1", serie: "001-101", secuencial: 1, corrige_a: null },
      { id: "FAC-2", ambiente: "1", serie: null, secuencial: null, corrige_a: "FAC-1" },
    ]);
    expect(db.prepare("SELECT * FROM secuenciales").all()).toEqual([{ ambiente: "1", serie: "001-101", siguiente: 2 }]);
    expect(db.prepare("SELECT numero, ambiente FROM historial_facturas").all()).toEqual([{ numero: "001-101-000000001", ambiente: "1" }]);

    const ins = (id: string, amb: string) => db.exec(`INSERT INTO solicitudes (id,identificacion,datos_json,version_hash,total_centavos,campo_valor,estado,creado_en,actualizado_en,serie,secuencial,ambiente)
      VALUES ('${id}','0100000009','{}','h',100,'v','AUTORIZADA','t','t','001-101',1,'${amb}')`);
    ins("FAC-P1", "2"); // producción 001-101-000000001 convive con la de pruebas
    expect(() => ins("FAC-P2", "2")).toThrow(/UNIQUE/); // nunca dos facturas con el mismo número en un ambiente
    expect(() => db.exec("DELETE FROM solicitudes WHERE id='FAC-1'")).toThrow(/Prohibido/);
    expect(() => db.exec("UPDATE solicitudes SET ambiente='2' WHERE id='FAC-1'")).toThrow(/inmutables/);
    expect(() => db.exec("UPDATE solicitudes SET secuencial=9 WHERE id='FAC-1'")).toThrow(/numeración/);
    expect(() => db.exec("UPDATE secuenciales SET siguiente=1")).toThrow(/retrocede/);
    expect(() => db.exec("DELETE FROM secuenciales")).toThrow(/Prohibido/);
    db.exec("INSERT INTO respuestas_sri (clave_acceso,ambiente,operacion,estado,respuesta,sha256,en) VALUES ('1412','1','autorizacion','AUTORIZADO','<soap/>','x','t')");
    expect(() => db.exec("UPDATE respuestas_sri SET respuesta='x'")).toThrow(/inmutable/);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });
});
