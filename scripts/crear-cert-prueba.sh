#!/usr/bin/env bash
# Crea un certificado FICTICIO autofirmado para pruebas locales (nunca usar con el SRI real).
# Uso: scripts/crear-cert-prueba.sh <carpeta-salida>
set -euo pipefail
OUT="${1:-salida/cert-prueba}"
mkdir -p "$OUT"
openssl req -x509 -newkey rsa:2048 -nodes -days 3650 \
  -subj "/C=EC/O=CERTIFICADO FICTICIO DE PRUEBA/OU=PRUEBAS/CN=FIRMA FICTICIA KINGS RIDERS" \
  -addext "keyUsage=critical,digitalSignature,nonRepudiation" \
  -keyout "$OUT/clave.pem" -out "$OUT/cert.pem" 2>/dev/null
# Formato moderno (AES/PBKDF2) y formato heredado (3DES/RC2), como muchos .p12 emitidos en Ecuador.
openssl pkcs12 -export -inkey "$OUT/clave.pem" -in "$OUT/cert.pem" -passout pass:prueba123 -out "$OUT/moderno.p12"
openssl pkcs12 -export -legacy -inkey "$OUT/clave.pem" -in "$OUT/cert.pem" -passout pass:prueba123 -out "$OUT/heredado.p12" 2>/dev/null \
  || openssl pkcs12 -export -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1 -inkey "$OUT/clave.pem" -in "$OUT/cert.pem" -passout pass:prueba123 -out "$OUT/heredado.p12"
echo "Certificado ficticio en $OUT (contraseña de prueba: prueba123)"
