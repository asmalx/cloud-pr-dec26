// App runtime (approuter analogue): end-user login, role collections, launchpads, Destination proxy, SaaS tenants.
// Platform: RPC entrypoint reachable only through a service binding (used by the integration service).
import { WorkerEntrypoint } from "cloudflare:workers";
import { currentUser } from "./lib/identity.js";
import { json, deny, emails } from "./lib/http.js";

// Role collections. Launchpad_Admin includes every app role.
export const ROLES = ["Launchpad_Admin", "HelloWorldDisplay", "SuppliersDisplay"];

// Launchpad tiles (Work Zone content). `url` is relative to the launchpad, so the same app works under /t/{tenant}/.
const PROVIDER_TILES = [
  { intent: "HelloWorld-display", title: "Hello World", component: "helloworld", url: "apps/helloworld", role: "HelloWorldDisplay" },
  { intent: "suppliersapp-display", title: "Suppliers", subtitle: "KPI", component: "suppliers", url: "apps/suppliers", role: "SuppliersDisplay" },
];
const TENANT_TILES = [{ intent: "HelloWorld-display", title: "Hello World (SaaS)", component: "helloworld", url: "apps/helloworld" }];

const rolesOf = async (env, user) => {
  const assigned = (await env.KV.get("roles", "json")) ?? {};
  const mine = ROLES.filter(r => emails(assigned[r]).includes(user));
  return mine.includes("Launchpad_Admin") ? ROLES : mine;
};

// ---- notifications (Work Zone Notifications API analogue), one KV entry per notification and recipient ----
async function notify(env, b) {
  const recipient = String(b.email ?? "").trim().toLowerCase();
  if (!recipient) return null;
  const n = { title: `${b.firstName} ${b.lastName} (${b.department})`, text: `verificationCode: ${b.verificationCode}`, ts: new Date().toISOString() };
  const newestFirst = String(1e13 - Date.now()).padStart(13, "0") + crypto.randomUUID().slice(0, 8);
  await env.KV.put(`notif:${recipient}:${newestFirst}`, "", { metadata: n, expirationTtl: 30 * 86400 });
  return { recipient, ...n };
}
const notificationsOf = async (env, user) => (await env.KV.list({ prefix: `notif:${user}:`, limit: 50 })).keys.map(k => k.metadata);

export class Platform extends WorkerEntrypoint {
  notify(body) { return notify(this.env, body); }

  async subscribe(id, users) { // saas-registry onSubscription
    const t = { id, users: emails(users), subscribed: new Date().toISOString() };
    await this.env.KV.put(`tenant:${id}`, JSON.stringify(t));
    return { url: `/t/${id}/`, users: t.users.length };
  }

  async unsubscribe(id) { await this.env.KV.delete(`tenant:${id}`); }

  async setRoles(assignments) { // role collection -> users
    const unknown = Object.keys(assignments ?? {}).filter(r => !ROLES.includes(r));
    if (unknown.length) return { error: `unknown role collections: ${unknown.join(", ")}; known: ${ROLES.join(", ")}` };
    const roles = Object.fromEntries(ROLES.map(r => [r, emails(assignments[r])]));
    await this.env.KV.put("roles", JSON.stringify(roles));
    return Object.fromEntries(ROLES.map(r => [r, roles[r].length]));
  }
}

// ---- launchpad (Work Zone site): the tiles are built per user, so a user sees only the apps they may open ----
const launchpadConfig = tiles => new Response(`window["sap-ushell-config"] = ${JSON.stringify({
  defaultRenderer: "fiori2",
  applications: Object.fromEntries(tiles.map(t => [t.intent, {
    title: t.title, description: t.subtitle ?? "", additionalInformation: `SAPUI5.Component=${t.component}`, applicationType: "URL", url: t.url,
  }])),
})};\n`, { headers: { "Content-Type": "text/javascript", "Cache-Control": "no-store" } });

const LAUNCHPAD_FILES = ["/", "/index.html", "/main.js"];

// Routes shared by the provider site (/) and every tenant site (/t/{id}/). `path` is relative to the site root.
async function site(req, env, url, user, path, tiles) {
  if (path === "/me") return json({ email: user });
  if (path === "/notifications") return json(await notificationsOf(env, user));
  if (path === "/launchpad-config.js") return launchpadConfig(tiles);
  if (LAUNCHPAD_FILES.includes(path) || tiles.some(t => path.startsWith(`/${t.url}/`)))
    return env.ASSETS.fetch(new Request(new URL(path, url), req));
  return deny(404, "not found");
}

// ---- SaaS: one deployment, tenant from the path (TENANT_HOST_PATTERN analogue), data isolated per tenant ----
async function tenantSite(req, env, url, user, id, path) {
  const t = await env.KV.get(`tenant:${id}`, "json");
  if (!t) return deny(404, `tenant "${id}" is not subscribed`);
  if (!t.users.includes(user)) return deny(403, `user is not assigned to tenant "${id}"`);
  if (path === "/api/info") {
    const visits = Number(await env.KV.get(`visits:${id}`) ?? 0) + 1;
    await env.KV.put(`visits:${id}`, String(visits));
    return json({ tenant: id, user, subscribed: t.subscribed, visits });
  }
  return site(req, env, url, user, path, TENANT_TILES);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url), p = url.pathname;
    const user = await currentUser(req, env);
    if (!user) return deny(401, "login required");

    const t = p.match(/^\/t\/([\w-]+)(\/.*)?$/);
    if (t && !t[2]) return Response.redirect(`${url.origin}${p}/`, 302); // relative URLs need the trailing slash
    if (t) return tenantSite(req, env, url, user, t[1], t[2]);

    const roles = await rolesOf(env, user);
    if (!roles.length) return deny(403, "user has no role collection in the provider subaccount");
    if (p.startsWith("/northwind/")) { // Destination "Northwind"
      if (!roles.includes("SuppliersDisplay")) return deny(403, "role collection SuppliersDisplay required");
      return fetch(env.DESTINATION_NORTHWIND + p.slice("/northwind/".length) + url.search, { headers: { Accept: req.headers.get("Accept") ?? "*/*" } });
    }
    const app = PROVIDER_TILES.find(a => p.startsWith(`/${a.url}/`));
    if (app && !roles.includes(app.role)) return deny(403, `role collection ${app.role} required`);
    return site(req, env, url, user, p, PROVIDER_TILES.filter(a => roles.includes(a.role)));
  },
};
