// Integration service (SAP Integration Suite / Cloud Integration analogue), deployed as its own Worker.
// iFlows: HTTPS sender (POST + Basic Auth) -> steps -> response. It owns no storage: notifications, tenants and
// roles go to the app runtime through the APP service binding (Platform RPC entrypoint).
import { json, deny, unauthorized, basicAuth } from "./lib/http.js";

// ---- request-reply to the Northwind Destination ----------------------------------------------------------
async function fetchProduct(env, productId) {
  if (!/^\d+$/.test(String(productId ?? ""))) return null;
  const r = await fetch(`${env.DESTINATION_NORTHWIND}Products(${productId})?$format=json`, { headers: { Accept: "application/json" } });
  if (!r.ok) return null;
  const { d } = await r.json();
  return Object.fromEntries(Object.entries(d).filter(([, v]) => v === null || typeof v !== "object")); // drop __metadata, navigation links
}

// ---- converters: pretty JSON or pretty XML ---------------------------------------------------------------
const escapeXml = v => String(v ?? "").replace(/[<>&'"]/g, c => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]);
const toXml = (root, o) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<${root}>\n${Object.entries(o).map(([k, v]) => `  <${k}>${escapeXml(v)}</${k}>`).join("\n")}\n</${root}>\n`;
const render = (root, body, format, status = 200) => format === "json"
  ? new Response(JSON.stringify(body, null, 2) + "\n", { status, headers: { "Content-Type": "application/json" } })
  : new Response(toXml(root, body), { status, headers: { "Content-Type": "application/xml" } });

async function productFlow(env, productId, format) {
  const p = await fetchProduct(env, productId);
  return p ? render("Product", p, format) : render("Error", { error: `product "${productId}" not found` }, format, 404);
}

const iflows = { // POST /http/<name>
  "products/details": (b, env) => productFlow(env, b.productId, "json"),                                   // PR2.1
  "notif": async (b, env) => { const n = await env.APP.notify(b); return n ? json(n, 201) : deny(400, "email (recipient) is required"); }, // PR2.2
  "products/format": (b, env) => productFlow(env, b.root?.productId, b.root?.format),                     // PR2.3: json -> JSON, else XML
};

export default {
  async fetch(req, env) {
    const p = new URL(req.url).pathname;
    const body = () => req.json().catch(() => ({}));
    let m;
    if (p.startsWith("/http/")) {
      if (req.method !== "POST") return deny(405, "iFlow endpoint: use POST with a JSON body and Basic Auth");
      if (!basicAuth(req, env)) return unauthorized();
      const flow = iflows[p.slice("/http/".length)];
      return flow ? flow(await body(), env) : deny(404, "no such iFlow");
    }
    if ((m = p.match(/^\/callback\/v1\.0\/tenants\/([\w-]+)$/))) { // saas-registry subscription callbacks
      if (!basicAuth(req, env)) return unauthorized();
      if (req.method === "PUT") return json(await env.APP.subscribe(m[1], (await body()).users), 201);
      if (req.method === "DELETE") { await env.APP.unsubscribe(m[1]); return new Response(null, { status: 204 }); }
      return deny(405, "use PUT or DELETE");
    }
    if (p === "/admin/roles" && req.method === "PUT") { // assign role collections to users
      if (!basicAuth(req, env)) return unauthorized();
      const r = await env.APP.setRoles(await body());
      return r.error ? deny(400, r.error) : json(r);
    }
    return deny(404, "endpoints: POST /http/products/details | /http/notif | /http/products/format; PUT|DELETE /callback/v1.0/tenants/{id}; PUT /admin/roles");
  },

  async scheduled(_, env) { await env.APP.notify({ ...JSON.parse(env.TIMER_BODY), email: env.TIMER_RECIPIENT }); }, // PR2.4
};
