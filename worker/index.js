// Cloudflare Worker = Destination + Integration Suite (ПР2) + SaaS provisioning (ПР3)
const PRODUCTS = { // заглушка SAP API Hub (ESPM ProductDetails)
  "HT-1000": { productIdentifier: "HT-1000", name: "Notebook Basic 15", category: "Notebooks", price: 956, currency: "EUR" },
  "HT-1001": { productIdentifier: "HT-1001", name: "Notebook Basic 17", category: "Notebooks", price: 1249, currency: "EUR" },
};
const json = (b, s = 200) => Response.json(b, { status: s });
const xml = o => `<?xml version="1.0" encoding="UTF-8"?>\n<product>${Object.entries(o).map(([k, v]) => `<${k}>${v}</${k}>`).join("")}</product>`;
const authorized = (req, env) => req.headers.get("Authorization") === "Basic " + btoa(`${env.IFLOW_USER}:${env.IFLOW_PASS}`);

async function notify(env, b) { // ПР2.2: iFlow → Work Zone notification
  const n = { title: `${b.firstName} ${b.lastName} (${b.department})`, text: `verificationCode: ${b.verificationCode}`, ts: new Date().toISOString() };
  const list = [n, ...(await env.KV.get("notifications", "json") ?? [])].slice(0, 50);
  await env.KV.put("notifications", JSON.stringify(list));
  return n;
}

const iflows = { // ПР2: POST /http/<name>, Basic Auth як у CPI
  "products/details": async (b) => json(PRODUCTS[b.productIdentifier] ?? { error: "not found" }, PRODUCTS[b.productIdentifier] ? 200 : 404),
  "notif": async (b, env) => json(await notify(env, b), 201),
  "products/format": async ({ root: { productIdentifier, format } }) => {
    const p = PRODUCTS[productIdentifier] ?? { error: "not found" };
    return format === "json" ? json(p) : new Response(xml(p), { headers: { "Content-Type": "application/xml" } });
  },
};

async function tenant(req, env, id) { // ПР3: SaaS
  const key = `tenant:${id}`;
  if (req.method === "PUT") { await env.KV.put(key, JSON.stringify({ id, subscribed: new Date().toISOString() })); return json({ url: `/t/${id}/` }, 201); }
  if (req.method === "DELETE") { await env.KV.delete(key); return new Response(null, { status: 204 }); }
  return null;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url), p = url.pathname;
    if (p.startsWith("/northwind/")) // Destination "Northwind"
      return fetch(env.DESTINATION_NORTHWIND + p.slice(11) + url.search, { headers: { Accept: req.headers.get("Accept") ?? "*/*" } });
    if (p === "/notifications") return json(await env.KV.get("notifications", "json") ?? []);
    if (p.startsWith("/http/") && req.method !== "POST")
      return json({ error: "iFlow endpoint: use POST with a JSON body and Basic Auth", example: "curl -u USER:PASS -H 'Content-Type: application/json' -d '{\"productIdentifier\":\"HT-1000\"}' " + url.origin + "/http/products/details" }, 405);
    if (p.startsWith("/http/") && req.method === "POST") {
      if (!authorized(req, env)) return new Response("Unauthorized", { status: 401, headers: { "WWW-Authenticate": "Basic" } });
      const flow = iflows[p.slice(6)];
      return flow ? flow(await req.json(), env) : json({ error: "no such iFlow" }, 404);
    }
    let m = p.match(/^\/callback\/v1\.0\/tenants\/([\w-]+)$/); // saas-registry callback
    if (m) return authorized(req, env) ? (await tenant(req, env, m[1])) ?? json({ error: "method" }, 405) : new Response("Unauthorized", { status: 401 });
    if ((m = p.match(/^\/t\/([\w-]+)(\/.*)?$/))) { // SaaS: approuter визначає тенанта за шляхом
      const t = await env.KV.get(`tenant:${m[1]}`, "json");
      if (!t) return new Response(`Tenant "${m[1]}" is not subscribed`, { status: 404 });
      const rest = m[2] ?? "/";
      if (rest === "/api/info") { // дані ізольовані по тенанту
        const visits = Number(await env.KV.get(`visits:${m[1]}`) ?? 0) + 1;
        await env.KV.put(`visits:${m[1]}`, String(visits));
        return json({ tenant: m[1], subscribed: t.subscribed, visits });
      }
      return env.ASSETS.fetch(new Request(new URL("/apps/helloworld" + rest, url), req)); // спільний код застосунку
    }
    return env.ASSETS.fetch(req);
  },
  async scheduled(_, env) { await notify(env, JSON.parse(env.TIMER_BODY)); }, // ПР2.4
};
