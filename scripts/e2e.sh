#!/usr/bin/env bash
# Levanta el simulador del SRI y los dos Workers en workerd (local) y ejecuta la prueba de extremo a extremo.
# Requiere: tests/.cert (scripts/crear-cert-prueba.sh tests/.cert) y los archivos .dev.vars (ver docs/PRUEBAS.md).
set -euo pipefail
cd "$(dirname "$0")/.."
export WRANGLER_SEND_METRICS=false
pkill -f "wrangler dev" 2>/dev/null || true; pkill -f "smtp-prueba.mjs" 2>/dev/null || true; sleep 2
rm -rf workers/aprobacion/.wrangler workers/mcp/.wrangler tests/simulador-sri/.wrangler
(cd workers/aprobacion && npx wrangler d1 migrations apply kr-secretaria --local >/dev/null)
mkdir -p /tmp/kr
rm -rf /tmp/kr/smtp; node tests/smtp-prueba.mjs 2525 /tmp/kr/smtp > /tmp/kr/smtp.log 2>&1 &
npx wrangler dev -c tests/simulador-sri/wrangler.jsonc --port 8799 --ip 127.0.0.1 --inspector-port 9231 > /tmp/kr/sri.log 2>&1 &
npx wrangler dev -c workers/aprobacion/wrangler.jsonc --port 8787 --ip 127.0.0.1 --inspector-port 9230 --test-scheduled --var SMTP_LOCAL_PUERTO:2525 > /tmp/kr/apr.log 2>&1 &
sleep 12
npx wrangler dev -c workers/mcp/wrangler.jsonc --port 8788 --ip 127.0.0.1 --inspector-port 9232 > /tmp/kr/mcp.log 2>&1 &
sleep 15
set +e
node tests/e2e-local.mjs; r=$?
if [ -n "${MANTENER:-}" ]; then exit $r; fi
pkill -f "wrangler dev"; pkill -f "smtp-prueba.mjs"
exit $r
