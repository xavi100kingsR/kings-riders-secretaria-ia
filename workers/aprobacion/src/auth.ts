/**
 * Autenticación con Cloudflare Access: se verifica el JWT firmado por Access (RS256) y que el correo sea el de Xavier.
 * El modo local solo funciona con ENTORNO=local y en localhost.
 */
import type { Env } from "./env";

type EnvAcceso = Pick<Env, "ENTORNO" | "AUTH_LOCAL_EMAIL" | "ACCESS_TEAM_DOMAIN" | "ACCESS_AUD" | "ADMIN_EMAIL">;

interface Jwk { kid: string; kty: string; n: string; e: string; alg?: string }
let cacheJwks: { en: number; claves: Jwk[]; dominio: string } | undefined;

function b64urlABytes(s: string): Uint8Array<ArrayBuffer> {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

async function jwks(dominio: string): Promise<Jwk[]> {
  if (cacheJwks && cacheJwks.dominio === dominio && Date.now() - cacheJwks.en < 3600_000) return cacheJwks.claves;
  const r = await fetch(`https://${dominio}/cdn-cgi/access/certs`);
  if (!r.ok) throw new Error("No se pudieron obtener las claves de Cloudflare Access");
  const { keys } = (await r.json()) as { keys: Jwk[] };
  cacheJwks = { en: Date.now(), claves: keys, dominio };
  return keys;
}

export interface Identidad { email: string }

export async function verificarAcceso(req: Request, env: EnvAcceso): Promise<Identidad | null> {
  const url = new URL(req.url);
  if (env.ENTORNO === "local") {
    if (!["localhost", "127.0.0.1"].includes(url.hostname) || !env.AUTH_LOCAL_EMAIL) return null;
    return { email: env.AUTH_LOCAL_EMAIL };
  }
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD || !env.ADMIN_EMAIL) return null;
  const token = req.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) return null;
  const [h, p, s] = token.split(".");
  if (!h || !p || !s) return null;
  try {
    const cab = JSON.parse(new TextDecoder().decode(b64urlABytes(h))) as { kid: string; alg: string };
    if (cab.alg !== "RS256") return null;
    const jwk = (await jwks(env.ACCESS_TEAM_DOMAIN)).find((k) => k.kid === cab.kid);
    if (!jwk) return null;
    const clave = await crypto.subtle.importKey("jwk", { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", clave, b64urlABytes(s), new TextEncoder().encode(`${h}.${p}`));
    if (!ok) return null;
    const c = JSON.parse(new TextDecoder().decode(b64urlABytes(p))) as { aud: string | string[]; exp: number; email?: string; iss?: string };
    const auds = Array.isArray(c.aud) ? c.aud : [c.aud];
    if (!auds.includes(env.ACCESS_AUD)) return null;
    if (c.exp * 1000 < Date.now()) return null;
    if (c.iss && c.iss !== `https://${env.ACCESS_TEAM_DOMAIN}`) return null;
    if (!c.email || c.email.toLowerCase() !== env.ADMIN_EMAIL.toLowerCase()) return null;
    return { email: c.email };
  } catch {
    return null;
  }
}
