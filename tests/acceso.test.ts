import { describe, it, expect, vi, beforeAll } from "vitest";
import { verificarAcceso } from "../workers/aprobacion/src/auth";

const b64u = (b: ArrayBuffer | Uint8Array | string) =>
  Buffer.from(typeof b === "string" ? b : new Uint8Array(b as ArrayBuffer)).toString("base64url");

let claves: CryptoKeyPair;
let jwk: JsonWebKey;
const ENV = { ACCESS_TEAM_DOMAIN: "kr-ficticio.cloudflareaccess.com", ACCESS_AUD: "aud-ficticia", ADMIN_EMAIL: "xavier.ficticio@example.com" };

async function jwt(claims: Record<string, unknown>, kid = "k1", par = claves) {
  const h = b64u(JSON.stringify({ alg: "RS256", kid }));
  const p = b64u(JSON.stringify(claims));
  const s = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", par.privateKey, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64u(s)}`;
}
const req = (token?: string, host = "kr-aprobacion.ejemplo.workers.dev") =>
  new Request(`https://${host}/`, { headers: token ? { "Cf-Access-Jwt-Assertion": token } : {} });
const base = () => ({ aud: [ENV.ACCESS_AUD], email: ENV.ADMIN_EMAIL, exp: Math.floor(Date.now() / 1000) + 600, iss: `https://${ENV.ACCESS_TEAM_DOMAIN}` });

beforeAll(async () => {
  claves = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  jwk = await crypto.subtle.exportKey("jwk", claves.publicKey);
  vi.stubGlobal("fetch", async (url: string) => {
    expect(url).toBe(`https://${ENV.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`);
    return Response.json({ keys: [{ ...jwk, kid: "k1" }] });
  });
});

describe("Cloudflare Access (aprobación)", () => {
  it("acepta solo el JWT válido de Xavier", async () => {
    expect(await verificarAcceso(req(await jwt(base())), ENV)).toEqual({ email: ENV.ADMIN_EMAIL });
  });
  it("rechaza sin JWT (por ejemplo, Claude con el enlace pero sin sesión de Xavier)", async () => {
    expect(await verificarAcceso(req(), ENV)).toBeNull();
  });
  it("rechaza otro correo", async () => {
    expect(await verificarAcceso(req(await jwt({ ...base(), email: "otra.persona@example.com" })), ENV)).toBeNull();
  });
  it("rechaza otra audiencia", async () => {
    expect(await verificarAcceso(req(await jwt({ ...base(), aud: ["otra-app"] })), ENV)).toBeNull();
  });
  it("rechaza un JWT caducado", async () => {
    expect(await verificarAcceso(req(await jwt({ ...base(), exp: Math.floor(Date.now() / 1000) - 10 })), ENV)).toBeNull();
  });
  it("rechaza una firma falsificada", async () => {
    const otro = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    expect(await verificarAcceso(req(await jwt(base(), "k1", otro)), ENV)).toBeNull();
  });
  it("rechaza alg=none", async () => {
    const t = `${b64u(JSON.stringify({ alg: "none", kid: "k1" }))}.${b64u(JSON.stringify(base()))}.`;
    expect(await verificarAcceso(req(t), ENV)).toBeNull();
  });
  it("el modo local no funciona fuera de localhost", async () => {
    expect(await verificarAcceso(req(), { ...ENV, ENTORNO: "local", AUTH_LOCAL_EMAIL: ENV.ADMIN_EMAIL })).toBeNull();
  });
  it("falla cerrado si falta configuración", async () => {
    expect(await verificarAcceso(req(await jwt(base())), { ...ENV, ADMIN_EMAIL: undefined })).toBeNull();
  });
});
