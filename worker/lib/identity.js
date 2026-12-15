// XSUAA analogue: verify the JWT that the OIDC identity provider (Cloudflare Access, or Keycloak/Dex) puts in front of the app.
const b64url = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), c => c.charCodeAt(0));
const decode = s => JSON.parse(new TextDecoder().decode(b64url(s)));

let jwks = null;
const certs = async env => (jwks = await (await fetch(`${env.ACCESS_ISSUER}/cdn-cgi/access/certs`)).json());

export async function currentUser(req, env) {
  if (env.DEV_USER) return env.DEV_USER.toLowerCase(); // local development only (.dev.vars)
  const jwt = req.headers.get(env.ACCESS_JWT_HEADER ?? "Cf-Access-Jwt-Assertion");
  if (!jwt) return null;
  try {
    const [h, p, s] = jwt.split(".");
    const head = decode(h), claims = decode(p);
    const byKid = keys => keys.find(k => k.kid === head.kid);
    const jwk = byKid((jwks ?? await certs(env)).keys) ?? byKid((await certs(env)).keys); // refetch once on key rotation
    if (!jwk) return null;
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64url(s), new TextEncoder().encode(`${h}.${p}`));
    const now = Date.now() / 1000;
    const timely = claims.exp > now && (claims.nbf ?? 0) <= now;
    const ours = claims.iss === env.ACCESS_ISSUER && [].concat(claims.aud).includes(env.ACCESS_AUD);
    return valid && timely && ours && claims.email ? String(claims.email).toLowerCase() : null;
  } catch {
    return null; // malformed token
  }
}
