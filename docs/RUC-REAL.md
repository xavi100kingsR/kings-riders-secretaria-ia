# Uso del RUC real en el ambiente de PRUEBAS — explicación previa (no ejecutado)

Estado: **no se ha usado el RUC real**. Esto se hará solo con autorización expresa de Xavier.

## Por qué hace falta
El SRI de pruebas revisa primero si el RUC existe. Con el RUC ficticio responde "No existe un contribuyente registrado"
y no llega a revisar la firma ni el formato. Con el RUC real se puede comprobar el resto, sin validez tributaria.

## Dónde se guarda
- Xavier lo escribe en el panel protegido por Cloudflare Access: **Panel → Datos del emisor** (`/configuracion/emisor`).
- Queda en la base privada D1 de la cuenta independiente de Cloudflare; cada cambio queda en la auditoría.
- Nunca en GitHub, ni en el chat, ni en el conector MCP. Claude no puede cambiarlo.
- No se puede cambiar mientras haya facturas pendientes o en proceso; el punto 100 está prohibido.

## Qué se transmite al SRI (solo a celcer.sri.gob.ec, ambiente de pruebas)
Un comprobante XML de prueba con:
- **Emisor (tus datos):** RUC, razón social, nombre comercial, dirección matriz y del establecimiento, obligado a
  llevar contabilidad, establecimiento 001 y punto 101. El RUC también va dentro de la clave de acceso.
- **Comprador:** ficticio (cédula de prueba válida, "CLIENTE FICTICIO DE PRUEBA").
- **Factura:** 0001 ENSEÑANZA, valor ficticio, IVA 0 %, ambiente = 1 (pruebas).
- **Firma:** con el certificado ficticio (no tu firma real). Por eso el SRI debería rechazar la firma.

## Qué NO se transmite
Tu certificado, contraseñas, datos de clientes reales, ni nada al ambiente de producción (no existe en el código).

## Resultado esperado
`DEVUELTA` con un error de firma o de certificado. Eso confirma que el formato y el RUC pasan los controles. Un
comprobante devuelto en pruebas no se registra ni tiene efecto tributario. Puede que el SRI exija antes habilitar
tu RUC para el ambiente de pruebas en SRI en línea; si es así, lo indicará la respuesta y te guiaré.
