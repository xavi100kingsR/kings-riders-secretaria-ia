# Pruebas

1. `npm install` y `sudo apt-get install -y xmlsec1 sqlite3`.
2. Certificado FICTICIO: `scripts/crear-cert-prueba.sh tests/.cert`.
3. Crea `workers/aprobacion/.dev.vars` (no se versiona) con:
   `ENTORNO=local`, `AUTH_LOCAL_EMAIL`, `ADMIN_EMAIL`, `EMISOR_JSON` (ficticio, `ptoEmi` 101),
   `URL_PUBLICA=http://localhost:8787`, `SRI_URL_LOCAL=http://127.0.0.1:8799`, `FIRMA_P12_B64_LOCAL`
   (base64 de `tests/.cert/heredado.p12`), `FIRMA_P12_CLAVE_LOCAL=prueba123`,
   `RESPALDO_CLAVE=clave-de-respaldo-ficticia-solo-para-pruebas-locales` (la e2e restaura el respaldo con ese valor) y `FIRMA_KEK` (32+ caracteres).
   Y `workers/mcp/.dev.vars` con `ENTORNO=local`, `AUTH_LOCAL_EMAIL`, `ADMIN_EMAIL`.
4. `npm test` (40 pruebas) y `scripts/e2e.sh` (50 verificaciones en workerd, ≈3 min).

La prueba de extremo a extremo cubre: OAuth como Claude, herramientas sin poder de emisión, registro con
confirmación, previsualización con los 16 campos, corrección, enlace de un solo uso, anti-CSRF, emisión, firma
validada con xmlsec1, RIDE y XML, duplicados, corte de red sin duplicar, respaldo cifrado y restauración en SQLite.

## Ambiente de pruebas real del SRI
Desde una sesión en el entorno `kings-riders-secretaria-ia` (acceso a celcer.sri.gob.ec):
`SRI_REAL=1 npx vitest run tests/sri-real.test.ts` descarga los WSDL, envía un comprobante firmado con el certificado
ficticio y consulta su autorización. El SRI lo **devuelve** (código 35, RUC inexistente) sin crear nada real.
Resultados del 11/12/2026: [PRUEBAS-SRI-REAL.md](PRUEBAS-SRI-REAL.md).

Desde Cloudflare (lo que de verdad importa): una vez desplegado, abre `/diagnostico/sri` en el servicio de
aprobación. Muestra si el Worker alcanza los servicios de recepción y autorización de pruebas del SRI y hace una consulta
SOAP de solo lectura con una clave ficticia (respuesta esperada: SIN RESPUESTA).
