// Cloudflare Worker = approuter + XSUAA check + Destination + Integration Suite (PR2) + SaaS provisioning (PR3).
// Identity: any OIDC provider that puts a signed JWT (RS256, JWKS) in front of the app — here Cloudflare Access,
// replaceable by Keycloak/Dex via ACCESS_ISSUER / ACCESS_AUD / ACCESS_JWT_HEADER.

const PRODUCTS = { // stand-in for the SAP API Hub ESPM ProductDetails service
  "HT-1000": { productIdentifier: "HT-1000", name: "Notebook Basic 15", category: "Notebooks", price: 956, currency: "EUR" },
  "HT-1001": { productIdentifier: "HT-1001", name: "Notebook Basic 17", category: "Notebooks", price: 1249, currency: "EUR" },
};
const json = (b, s = 200) => Response.json(b, { status: s });
const deny = (s, msg) => json({ error: msg }, s);
const xml = o => `<?xml version="1.0" encoding="UTF-8"?>\n<product>${Object.entries(o).map(([k, v]) => `<${k}>${v}</${k}>`).join("")}</product>`;
const basicAuth = (req, env) => req.headers.get("Authorization") === "Basic " + btoa(`${env.IFLOW_USER}:${env.IFLOW_PASS}`);
const lower = a => (a ?? []).map(e => String(e).trim().toLowerCase()).filter(Boolean);

// ---- identity (XSUAA analogue): verify the IdP-issued JWT -----------------------------------------------
const b64url = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), c => c.charCodeAt(0));
let jwks = null;
async function currentUser(req, env) {
  if (env.DEV_USER) return env.DEV_USER.toLowerCase();                    // local development only (.dev.vars)
  const jwt = req.headers.get(env.ACCESS_JWT_HEADER ?? "Cf-Access-Jwt-Assertion");
  if (!jwt) return null;
  const [h, p, s] = jwt.split(".");
  const head = JSON.parse(new TextDecoder().decode(b64url(h))), claims = JSON.parse(new TextDecoder().decode(b64url(p)));
  const certs = async () => (jwks = await (await fetch(`${env.ACCESS_ISSUER}/cdn-cgi/access/certs`)).json());
  const jwk = (jwks ?? await certs()).keys.find(k => k.kid === head.kid) ?? (await certs()).keys.find(k => k.kid === head.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64url(s), new TextEncoder().encode(`${h}.${p}`));
  const fresh = claims.exp * 1000 > Date.now();
  return valid && fresh && claims.iss === env.ACCESS_ISSUER && [].concat(claims.aud).includes(env.ACCESS_AUD) ? claims.email?.toLowerCase() ?? null : null;
}

// ---- authorization (role collections analogue), stored in KV --------------------------------------------
const members = async env => lower(await env.KV.get("subaccount:members", "json"));   // provider subaccount users

// ---- PR2.2: notifications, one KV entry per notification, addressed to a recipient (Work Zone Notifications API)
async function notify(env, b, recipient = b.email) {
  recipient = String(recipient ?? "").trim().toLowerCase();
  if (!recipient) return null;
  const n = { title: `${b.firstName} ${b.lastName} (${b.department})`, text: `verificationCode: ${b.verificationCode}`, ts: new Date().toISOString() };
  const newestFirst = String(1e13 - Date.now()).padStart(13, "0") + crypto.randomUUID().slice(0, 8);
  await env.KV.put(`notif:${recipient}:${newestFirst}`, "", { metadata: n, expirationTtl: 30 * 86400 });
  return { recipient, ...n };
}
const notificationsOf = async (env, user) => (await env.KV.list({ prefix: `notif:${user}:`, limit: 50 })).keys.map(k => k.metadata);

const iflows = { // PR2: POST /http/<name>, Basic Auth as in Cloud Integration
  "products/details": async b => PRODUCTS[b.productIdentifier] ? json(PRODUCTS[b.productIdentifier]) : deny(404, "not found"),
  "notif": async (b, env) => { const n = await notify(env, b); return n ? json(n, 201) : deny(400, "email (recipient) is required"); },
  "products/format": async ({ root: { productIdentifier, format } = {} }) => {
    const p = PRODUCTS[productIdentifier] ?? { error: "not found" };
    return format === "json" ? json(p) : new Response(xml(p), { headers: { "Content-Type": "application/xml" } });
  },
};

// ---- PR3: SaaS provisioning (saas-registry callback) and tenant routing -----------------------------------
async function provisioning(req, env, id) {
  if (req.method === "PUT") {
    const { users = [] } = await req.json().catch(() => ({}));
    await env.KV.put(`tenant:${id}`, JSON.stringify({ id, users: lower(users), subscribed: new Date().toISOString() }));
    return json({ url: `/t/${id}/`, users: lower(users).length }, 201);
  }
  if (req.method === "DELETE") { await env.KV.delete(`tenant:${id}`); return new Response(null, { status: 204 }); }
  return deny(405, "use PUT or DELETE");
}

async function tenantApp(req, env, url, user, id, rest) {
  const t = await env.KV.get(`tenant:${id}`, "json");
  if (!t) return deny(404, `tenant "${id}" is not subscribed`);
  if (!t.users.includes(user)) return deny(403, `user is not assigned to tenant "${id}"`);
  if (rest === "/api/info") { // tenant-isolated data
    const visits = Number(await env.KV.get(`visits:${id}`) ?? 0) + 1;
    await env.KV.put(`visits:${id}`, String(visits));
    return json({ tenant: id, user, subscribed: t.subscribed, visits });
  }
  return env.ASSETS.fetch(new Request(new URL("/apps/helloworld" + rest, url), req)); // shared application code
}

const unauthorized = () => new Response("Unauthorized", { status: 401, headers: { "WWW-Authenticate": "Basic" } });

// ---- Integration Suite analogue: separate service (worker/api.js), Basic Auth, no end-user login ----------
export const integration = {
  async fetch(req, env) {
    const p = new URL(req.url).pathname;
    let m;
    if (p.startsWith("/http/")) {
      if (req.method !== "POST") return deny(405, "iFlow endpoint: use POST with a JSON body and Basic Auth");
      if (!basicAuth(req, env)) return unauthorized();
      const flow = iflows[p.slice(6)];
      return flow ? flow(await req.json().catch(() => ({})), env) : deny(404, "no such iFlow");
    }
    if ((m = p.match(/^\/callback\/v1\.0\/tenants\/([\w-]+)$/))) return basicAuth(req, env) ? provisioning(req, env, m[1]) : unauthorized();
    if (p === "/admin/members" && req.method === "PUT") { // assign users to the provider subaccount
      if (!basicAuth(req, env)) return unauthorized();
      const { users = [] } = await req.json().catch(() => ({}));
      await env.KV.put("subaccount:members", JSON.stringify(lower(users)));
      return json({ members: lower(users).length });
    }
    return deny(404, "endpoints: POST /http/products/details | /http/notif | /http/products/format; PUT|DELETE /callback/v1.0/tenants/{id}; PUT /admin/members");
  },
  async scheduled(_, env) { await notify(env, JSON.parse(env.TIMER_BODY), env.TIMER_RECIPIENT); }, // PR2.4
};

// ---- application runtime (approuter): authenticated end users only ---------------------------------------
export default {
  async fetch(req, env) {
    const url = new URL(req.url), p = url.pathname;
    const user = await currentUser(req, env);
    if (!user) return deny(401, "login required");
    const m = p.match(/^\/t\/([\w-]+)(\/.*)?$/);
    if (m) return tenantApp(req, env, url, user, m[1], m[2] ?? "/");
    if (!(await members(env)).includes(user)) return deny(403, "user is not a member of the provider subaccount");
    if (p === "/me") return json({ email: user });
    if (p === "/notifications") return json(await notificationsOf(env, user));
    if (p.startsWith("/northwind/")) // Destination "Northwind"
      return fetch(env.DESTINATION_NORTHWIND + p.slice(11) + url.search, { headers: { Accept: req.headers.get("Accept") ?? "*/*" } });
    return env.ASSETS.fetch(req);
  },
};
