#!/usr/bin/env node
// Empaqueta el script del navegador que abre el .p12 en el dispositivo de Xavier (ver cliente/firma-cliente.ts).
// Lo ejecutan automáticamente `npm test`, `npm run typecheck` y wrangler (build.command) antes de dev/deploy.
import { build } from "esbuild";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const raiz = join(dirname(fileURLToPath(import.meta.url)), "..");
const r = await build({
  entryPoints: [join(raiz, "workers/aprobacion/cliente/firma-cliente.ts")],
  bundle: true, minify: true, format: "iife", platform: "browser", target: "safari15", write: false, legalComments: "none",
});
const destino = join(raiz, "workers/aprobacion/src/generado/firma-cliente.ts");
mkdirSync(dirname(destino), { recursive: true });
writeFileSync(destino, `// GENERADO por scripts/construir-firma-cliente.mjs. No editar.\nexport default ${JSON.stringify(r.outputFiles[0].text)};\n`);
console.log(`firma-cliente: ${(r.outputFiles[0].text.length / 1024).toFixed(0)} KB`);
