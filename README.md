# KINGS RIDERS — SECRETARÍA IA

Secretaría administrativa privada de **BMX KINGS RIDERS ECUADOR**. Primera función: facturación electrónica
con los servicios web oficiales del SRI (esquema offline, Ficha técnica **v2.34**, julio 2026), operada desde
la app de Claude en iPhone/iPad, sin computador encendido.

> **Fase actual: PRUEBAS.** La producción está bloqueada en el código (`PRODUCCION_HABILITADA = false`,
> ambiente `1`, la URL de producción del SRI no existe en el código). Solo datos ficticios.

## Piezas

| Pieza | Qué hace | Qué NO puede hacer |
|---|---|---|
| `workers/mcp` (kr-secretaria-mcp) | Conector MCP para Claude: buscar/registrar clientes, preparar previsualizaciones, consultar estados | Aprobar, firmar, emitir. No tiene base de datos ni secretos |
| `workers/aprobacion` (kr-aprobacion) | Interfaz privada de aprobación (Cloudflare Access), base de datos D1, custodia cifrada de la firma, firma XAdES-BES, envío al SRI, RIDE, respaldos | Nada se emite sin la decisión de Xavier en su interfaz |
| `packages/core` | XML de factura 1.1.0, clave de acceso (módulo 11), XAdES-BES, cliente SOAP del SRI, RIDE PDF | — |

```
Xavier (iPhone) ──voz/texto──▶ Claude ──MCP/OAuth──▶ kr-secretaria-mcp ──RPC limitada──▶ kr-aprobacion ──▶ D1
     │                                                                                        │
     └──── enlace de un solo uso (Cloudflare Access) ──▶ APROBAR / CORREGIR / CANCELAR ───────┴──▶ SRI (pruebas)
```

## Documentación

- [docs/SEGURIDAD.md](docs/SEGURIDAD.md): controles y por qué Claude no puede emitir.
- [docs/PUESTA-EN-MARCHA.md](docs/PUESTA-EN-MARCHA.md): pasos para desplegar (desde iPad).
- [docs/PRUEBAS.md](docs/PRUEBAS.md): cómo correr las pruebas.
- [docs/OPERACION.md](docs/OPERACION.md): procedimiento de cada factura.
- [docs/AUDITORIA.md](docs/AUDITORIA.md): auditoría de seguridad y estado de las pruebas.

## Comandos

```sh
npm install
npm test               # pruebas unitarias (requiere xmlsec1 para verificar la firma)
npm run typecheck
scripts/e2e.sh         # prueba completa en workerd con simulador del SRI
```
