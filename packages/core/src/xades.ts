/**
 * Firma XAdES-BES (v1.3.2) enveloped, RSA-SHA1, según la Ficha técnica SRI offline v2.34.
 * Funciona en Cloudflare Workers (WebCrypto + node-forge, sin APIs de Node).
 *
 * El comprobante se genera ya en forma canónica (C14N inclusivo), por eso los digests se
 * calculan sobre texto. Para los nodos internos de la firma, C14N inclusivo exige declarar en el
 * elemento raíz del subconjunto todos los namespaces en alcance (ds y etsi), en orden alfabético.
 */
import forge from "node-forge";

const NS_DS = "http://www.w3.org/2000/09/xmldsig#";
const NS_ETSI = "http://uri.etsi.org/01903/v1.3.2#";
const NS_DECL = `xmlns:ds="${NS_DS}" xmlns:etsi="${NS_ETSI}"`;

export interface Certificado {
  /** Clave privada PKCS#8 (DER). Solo vive en memoria del servicio de firma. */
  pkcs8: Uint8Array;
  certDerBase64: string;
  certSha1Base64: string;
  issuerName: string; // RFC 2253
  serialDecimal: string;
  modulusBase64: string;
  exponentBase64: string;
  titular: string;
  validoDesde: Date;
  validoHasta: Date;
}

function bytesDeBinario(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

function binario(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return s;
}

function base64(bytes: Uint8Array | ArrayBuffer): string {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

function bigIntABase64(hex: string): string {
  let h = hex.length % 2 ? "0" + hex : hex;
  while (h.startsWith("00") && h.length > 2) h = h.slice(2);
  return base64(bytesDeBinario(forge.util.hexToBytes(h)));
}

/** Nombre del emisor del certificado en formato RFC 2253 (orden inverso, valores escapados). */
function nombreRfc2253(attrs: forge.pki.CertificateField[]): string {
  const corto: Record<string, string> = {
    commonName: "CN", countryName: "C", localityName: "L", stateOrProvinceName: "ST",
    organizationName: "O", organizationalUnitName: "OU", serialNumber: "SERIALNUMBER",
  };
  return [...attrs]
    .reverse()
    .map((a) => {
      const tipo = (a.shortName && a.shortName !== "E" ? a.shortName : undefined) ?? (a.name ? corto[a.name] : undefined) ?? a.type;
      const valor = String(a.value).replace(/([,+"\\<>;])/g, "\\$1");
      return `${tipo}=${valor}`;
    })
    .join(",");
}

/**
 * Abre un archivo .p12 (como los de Banco Central, Security Data, etc.).
 * Si contiene varios certificados, elige el que corresponde a la clave y permite firma digital.
 */
export function abrirP12(p12: Uint8Array, contrasena: string): Certificado {
  const asn1 = forge.asn1.fromDer(forge.util.createBuffer(binario(p12)));
  const pkcs12 = forge.pkcs12.pkcs12FromAsn1(asn1, false, contrasena);
  const claves = [
    ...(pkcs12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] ?? []),
    ...(pkcs12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] ?? []),
  ].filter((b) => b.key);
  const certs = (pkcs12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ?? []).filter((b) => b.cert);
  if (!claves.length || !certs.length) throw new Error("El archivo .p12 no contiene clave privada y certificado.");

  let elegido: { key: forge.pki.rsa.PrivateKey; cert: forge.pki.Certificate } | undefined;
  for (const kb of claves) {
    const key = kb.key as forge.pki.rsa.PrivateKey;
    for (const cb of certs) {
      const cert = cb.cert!;
      const pub = cert.publicKey as forge.pki.rsa.PublicKey;
      if (!pub.n || pub.n.compareTo(key.n) !== 0) continue;
      const uso = cert.getExtension("keyUsage") as { digitalSignature?: boolean; nonRepudiation?: boolean } | null;
      const firma = !uso || uso.digitalSignature || uso.nonRepudiation;
      if (firma && (!elegido || (uso?.digitalSignature ?? false))) elegido = { key, cert };
    }
  }
  if (!elegido) throw new Error("No se encontró un certificado de firma que corresponda a la clave privada.");

  const { key, cert } = elegido;
  const pkcs8Asn1 = forge.pki.wrapRsaPrivateKey(forge.pki.privateKeyToAsn1(key));
  const pkcs8 = bytesDeBinario(forge.asn1.toDer(pkcs8Asn1).getBytes());
  const certDer = forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes();
  const sha1 = forge.md.sha1.create();
  sha1.update(certDer);
  const pub = cert.publicKey as forge.pki.rsa.PublicKey;
  const cn = cert.subject.getField("CN");
  return {
    pkcs8,
    certDerBase64: forge.util.encode64(certDer),
    certSha1Base64: forge.util.encode64(sha1.digest().getBytes()),
    issuerName: nombreRfc2253(cert.issuer.attributes),
    serialDecimal: BigInt("0x" + cert.serialNumber).toString(10),
    modulusBase64: bigIntABase64(pub.n.toString(16)),
    exponentBase64: bigIntABase64(pub.e.toString(16)),
    titular: cn ? String(cn.value) : "",
    validoDesde: cert.validity.notBefore,
    validoHasta: cert.validity.notAfter,
  };
}

async function sha1Base64(texto: string): Promise<string> {
  return base64(await crypto.subtle.digest("SHA-1", new TextEncoder().encode(texto)));
}

function sinDecl(xml: string): string {
  return xml.replace(/^<\?xml[^>]*\?>\s*/, "");
}

/** Hora local de Ecuador (UTC-05:00) en formato xsd:dateTime. */
export function horaEcuador(fecha = new Date()): string {
  const local = new Date(fecha.getTime() - 5 * 3600_000);
  return local.toISOString().replace(/\.\d{3}Z$/, "-05:00");
}

/**
 * Firma el comprobante. `comprobante` debe ser el XML canónico producido por construirFacturaXml.
 * Devuelve el documento completo con declaración XML.
 */
export async function firmarComprobante(comprobante: string, cert: Certificado, opciones?: { ahora?: Date; id?: string }): Promise<string> {
  const comp = sinDecl(comprobante);
  if (!/^<factura id="comprobante"/.test(comp)) throw new Error("Comprobante inesperado.");
  if (comp.includes("<ds:Signature")) throw new Error("El comprobante ya está firmado.");
  const ahora = opciones?.ahora ?? new Date();
  if (ahora < cert.validoDesde || ahora > cert.validoHasta) throw new Error("El certificado de firma no está vigente.");

  const n = opciones?.id ?? String(Math.floor(100000 + Math.random() * 899999));
  const idFirma = `Signature${n}`;
  const idSignedInfo = `Signature-SignedInfo${n}`;
  const idSignedProps = `${idFirma}-SignedProperties${n}`;
  const idRefSignedProps = `SignedPropertiesID${n}`;
  const idCert = `Certificate${n}`;
  const idRefComp = `Reference-ID-${n}`;
  const idValor = `SignatureValue${n}`;
  const idObjeto = `${idFirma}-Object${n}`;

  const signedPropsContenido =
    `<etsi:SignedSignatureProperties>` +
    `<etsi:SigningTime>${horaEcuador(ahora)}</etsi:SigningTime>` +
    `<etsi:SigningCertificate><etsi:Cert><etsi:CertDigest>` +
    `<ds:DigestMethod Algorithm="http://www.w3.org/2000/09/xmldsig#sha1"></ds:DigestMethod>` +
    `<ds:DigestValue>${cert.certSha1Base64}</ds:DigestValue>` +
    `</etsi:CertDigest><etsi:IssuerSerial>` +
    `<ds:X509IssuerName>${cert.issuerName.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</ds:X509IssuerName>` +
    `<ds:X509SerialNumber>${cert.serialDecimal}</ds:X509SerialNumber>` +
    `</etsi:IssuerSerial></etsi:Cert></etsi:SigningCertificate>` +
    `</etsi:SignedSignatureProperties>` +
    `<etsi:SignedDataObjectProperties>` +
    `<etsi:DataObjectFormat ObjectReference="#${idRefComp}">` +
    `<etsi:Description>contenido comprobante</etsi:Description>` +
    `<etsi:MimeType>text/xml</etsi:MimeType>` +
    `</etsi:DataObjectFormat>` +
    `</etsi:SignedDataObjectProperties>`;

  const keyInfoContenido =
    `<ds:X509Data><ds:X509Certificate>${cert.certDerBase64}</ds:X509Certificate></ds:X509Data>` +
    `<ds:KeyValue><ds:RSAKeyValue><ds:Modulus>${cert.modulusBase64}</ds:Modulus>` +
    `<ds:Exponent>${cert.exponentBase64}</ds:Exponent></ds:RSAKeyValue></ds:KeyValue>`;

  const digestComp = await sha1Base64(comp);
  const digestSignedProps = await sha1Base64(`<etsi:SignedProperties ${NS_DECL} Id="${idSignedProps}">${signedPropsContenido}</etsi:SignedProperties>`);
  const digestKeyInfo = await sha1Base64(`<ds:KeyInfo ${NS_DECL} Id="${idCert}">${keyInfoContenido}</ds:KeyInfo>`);

  const signedInfoContenido =
    `<ds:CanonicalizationMethod Algorithm="http://www.w3.org/TR/2001/REC-xml-c14n-20010315"></ds:CanonicalizationMethod>` +
    `<ds:SignatureMethod Algorithm="http://www.w3.org/2000/09/xmldsig#rsa-sha1"></ds:SignatureMethod>` +
    `<ds:Reference Id="${idRefSignedProps}" Type="http://uri.etsi.org/01903#SignedProperties" URI="#${idSignedProps}">` +
    `<ds:DigestMethod Algorithm="http://www.w3.org/2000/09/xmldsig#sha1"></ds:DigestMethod>` +
    `<ds:DigestValue>${digestSignedProps}</ds:DigestValue></ds:Reference>` +
    `<ds:Reference URI="#${idCert}">` +
    `<ds:DigestMethod Algorithm="http://www.w3.org/2000/09/xmldsig#sha1"></ds:DigestMethod>` +
    `<ds:DigestValue>${digestKeyInfo}</ds:DigestValue></ds:Reference>` +
    `<ds:Reference Id="${idRefComp}" URI="#comprobante">` +
    `<ds:Transforms><ds:Transform Algorithm="http://www.w3.org/2000/09/xmldsig#enveloped-signature"></ds:Transform></ds:Transforms>` +
    `<ds:DigestMethod Algorithm="http://www.w3.org/2000/09/xmldsig#sha1"></ds:DigestMethod>` +
    `<ds:DigestValue>${digestComp}</ds:DigestValue></ds:Reference>`;

  const signedInfoCanonico = `<ds:SignedInfo ${NS_DECL} Id="${idSignedInfo}">${signedInfoContenido}</ds:SignedInfo>`;
  const clave = await crypto.subtle.importKey("pkcs8", cert.pkcs8 as Uint8Array<ArrayBuffer>, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-1" }, false, ["sign"]);
  const valor = base64(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", clave, new TextEncoder().encode(signedInfoCanonico)));

  const firma =
    `<ds:Signature ${NS_DECL} Id="${idFirma}">` +
    `<ds:SignedInfo Id="${idSignedInfo}">${signedInfoContenido}</ds:SignedInfo>` +
    `<ds:SignatureValue Id="${idValor}">${valor}</ds:SignatureValue>` +
    `<ds:KeyInfo Id="${idCert}">${keyInfoContenido}</ds:KeyInfo>` +
    `<ds:Object Id="${idObjeto}"><etsi:QualifyingProperties Target="#${idFirma}">` +
    `<etsi:SignedProperties Id="${idSignedProps}">${signedPropsContenido}</etsi:SignedProperties>` +
    `</etsi:QualifyingProperties></ds:Object>` +
    `</ds:Signature>`;

  return `<?xml version="1.0" encoding="UTF-8"?>` + comp.replace(/<\/factura>$/, firma + "</factura>");
}
