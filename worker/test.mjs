// npm test: authentication, role collections, multitenancy, notifications, iFlows
import test from "node:test";
import assert from "node:assert/strict";
import app, { Platform } from "./app.js";
import integration from "./integration.js";

const ISS = "https://idp.test", AUD = "app-aud", NORTHWIND = "https://northwind.test/";
const { publicKey, privateKey } = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const jwk = { ...(await crypto.subtle.exportKey("jwk", publicKey)), kid: "k1" };
const b64 = x => Buffer.from(x).toString("base64url");
const token = async (email, extra = {}) => {
  const h = b64(JSON.stringify({ alg: "RS256", kid: "k1" }));
  const p = b64(JSON.stringify({ iss: ISS, aud: [AUD], email, exp: Date.now() / 1000 + 600, ...extra }));
  return `${h}.${p}.${b64(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(`${h}.${p}`)))}`;
};

const CHAI = { __metadata: { uri: "x" }, ProductID: 1, ProductName: "Chai & <Tea>", UnitPrice: "18.0000", Discontinued: false, Supplier: { __deferred: {} } };
globalThis.fetch = async u => {
  u = String(u);
  if (u.startsWith(ISS)) return Response.json({ keys: [jwk] });
  if (u === `${NORTHWIND}Products(1)?$format=json`) return Response.json({ d: CHAI });
  if (u.startsWith(`${NORTHWIND}Products(`)) return new Response("not found", { status: 404 });
  return new Response("upstream " + u);
};

const store = new Map();
const KV = {
  get: async (k, t) => store.has(k) ? (t === "json" ? JSON.parse(store.get(k).v) : store.get(k).v) : null,
  put: async (k, v, o = {}) => void store.set(k, { v, metadata: o.metadata }),
  delete: async k => void store.delete(k),
  list: async ({ prefix }) => ({ keys: [...store.keys()].filter(k => k.startsWith(prefix)).sort().map(name => ({ name, metadata: store.get(name).metadata })) }),
};
const appEnv = { KV, ACCESS_ISSUER: ISS, ACCESS_AUD: AUD, DESTINATION_NORTHWIND: NORTHWIND, ASSETS: { fetch: async r => new Response("asset " + new URL(r.url).pathname) } };
const apiEnv = { APP: new Platform({}, appEnv), IFLOW_USER: "u", IFLOW_PASS: "p", DESTINATION_NORTHWIND: NORTHWIND, TIMER_RECIPIENT: "alice@a.test",
  TIMER_BODY: '{"firstName":"T","lastName":"T","department":"D","verificationCode":"timer"}' };
const basic = { Authorization: "Basic " + btoa("u:p"), "Content-Type": "application/json" };

const get = async (path, user, headers = {}) => app.fetch(new Request("https://app.test" + path,
  { headers: { ...headers, ...(user ? { "Cf-Access-Jwt-Assertion": await token(user) } : {}) } }), appEnv);
const api = (path, { method = "POST", body, headers = basic } = {}) =>
  integration.fetch(new Request("https://api.test" + path, { method, headers, body: body && JSON.stringify(body) }), apiEnv);

test("setup via technical user: role collections and tenants", async () => {
  assert.equal((await api("/admin/roles", { method: "PUT", body: {}, headers: {} })).status, 401);
  assert.equal((await api("/admin/roles", { method: "PUT", body: { Superuser: ["x@x.test"] } })).status, 400);
  const roles = { Launchpad_Admin: ["Admin@a.test"], HelloWorldDisplay: ["alice@a.test"], SuppliersDisplay: ["sam@s.test"] };
  assert.equal((await api("/admin/roles", { method: "PUT", body: roles })).status, 200);
  assert.equal((await api("/callback/v1.0/tenants/consumer1", { method: "PUT", body: { users: ["carol@c.test"] } })).status, 201);
  assert.equal((await api("/callback/v1.0/tenants/consumer2", { method: "PUT", body: { users: ["dave@d.test"] } })).status, 201);
});

test("authentication: missing, forged, malformed, foreign, expired, not-yet-valid token -> 401", async () => {
  assert.equal((await get("/")).status, 401);
  const forged = (await token("admin@a.test")).replace(/\.[^.]+$/, ".AAAA");
  for (const jwt of [forged, "garbage", "a.b.c"])
    assert.equal((await get("/", null, { "Cf-Access-Jwt-Assertion": jwt })).status, 401);
  for (const extra of [{ aud: ["other"] }, { exp: 1 }, { iss: "https://evil.test" }, { nbf: Date.now() / 1000 + 600 }, { email: undefined }])
    assert.equal((await get("/", null, { "Cf-Access-Jwt-Assertion": await token("admin@a.test", extra) })).status, 401);
});

test("role collections: each app and its tiles only for users holding the role", async () => {
  const tiles = async user => Object.keys(JSON.parse((await (await get("/launchpad-config.js", user)).text()).replace(/^[^=]+= /, "").replace(/;\s*$/, "")).applications);
  assert.deepEqual(await tiles("admin@a.test"), ["HelloWorld-display", "suppliersapp-display"]);
  assert.deepEqual(await tiles("alice@a.test"), ["HelloWorld-display"]);
  assert.deepEqual(await tiles("sam@s.test"), ["suppliersapp-display"]);
  assert.equal((await get("/", "mallory@m.test")).status, 403);
  assert.equal((await get("/apps/helloworld/index.html", "alice@a.test")).status, 200);
  assert.equal((await get("/apps/suppliers/manifest.json", "alice@a.test")).status, 403);
  assert.equal((await get("/northwind/Suppliers", "alice@a.test")).status, 403);
  assert.equal(await (await get("/northwind/Suppliers?$top=1", "sam@s.test")).text(), `upstream ${NORTHWIND}Suppliers?$top=1`);
  assert.equal((await get("/apps/helloworld/index.html", "sam@s.test")).status, 403);
});

test("multitenancy: tenant launchpad, own tenant only, data isolated", async () => {
  assert.equal((await get("/t/consumer1", "carol@c.test")).headers.get("Location"), "https://app.test/t/consumer1/");
  assert.equal(await (await get("/t/consumer1/", "carol@c.test")).text(), "asset /");
  assert.equal(await (await get("/t/consumer1/apps/helloworld/Component.js", "carol@c.test")).text(), "asset /apps/helloworld/Component.js");
  assert.equal((await get("/t/consumer1/apps/suppliers/manifest.json", "carol@c.test")).status, 404); // not part of the SaaS app
  assert.match(await (await get("/t/consumer1/launchpad-config.js", "carol@c.test")).text(), /Hello World \(SaaS\)/);
  assert.equal((await get("/", "carol@c.test")).status, 403);                // consumer user is not a provider user
  assert.equal((await get("/t/consumer1/", "dave@d.test")).status, 403);
  assert.equal((await get("/t/consumer1/", "admin@a.test")).status, 403);    // provider admin is not a consumer user
  assert.equal((await get("/t/nope/", "carol@c.test")).status, 404);
  await get("/t/consumer1/api/info", "carol@c.test");
  const c = await (await get("/t/consumer1/api/info", "carol@c.test")).json();
  const d = await (await get("/t/consumer2/api/info", "dave@d.test")).json();
  assert.deepEqual([c.tenant, c.user, c.visits, d.tenant, d.visits], ["consumer1", "carol@c.test", 2, "consumer2", 1]);
  assert.equal((await api("/callback/v1.0/tenants/consumer2", { method: "DELETE" })).status, 204);
  assert.equal((await get("/t/consumer2/", "dave@d.test")).status, 404);
});

test("notifications: delivered to the recipient only, also in the tenant launchpad", async () => {
  const send = email => api("/http/notif", { body: { firstName: "I", lastName: "P", department: "D", verificationCode: "200", email } });
  assert.equal((await send("Carol@c.test")).status, 201);
  assert.equal((await send(undefined)).status, 400);
  await integration.scheduled({}, apiEnv); // timer -> TIMER_RECIPIENT (alice)
  const texts = async (path, user) => (await (await get(path, user)).json()).map(n => n.text);
  assert.deepEqual(await texts("/t/consumer1/notifications", "carol@c.test"), ["verificationCode: 200"]);
  assert.deepEqual(await texts("/notifications", "alice@a.test"), ["verificationCode: timer"]);
  assert.deepEqual(await texts("/notifications", "admin@a.test"), []);
});

test("iFlows: Basic Auth, request-reply to Northwind, pretty JSON/XML", async () => {
  assert.equal((await api("/http/products/details", { body: { productId: 1 }, headers: {} })).status, 401);
  assert.equal((await api("/http/products/details", { method: "GET" })).status, 405);
  const details = await api("/http/products/details", { body: { productId: 1 } });
  assert.equal(await details.text(), JSON.stringify({ ProductID: 1, ProductName: "Chai & <Tea>", UnitPrice: "18.0000", Discontinued: false }, null, 2) + "\n");
  assert.equal((await api("/http/products/details", { body: { productId: "1) or (2" } })).status, 404); // no OData injection
  const xml = await api("/http/products/format", { body: { root: { productId: 1, format: "csv" } } });
  assert.equal(xml.headers.get("Content-Type"), "application/xml");
  assert.equal(await xml.text(), '<?xml version="1.0" encoding="UTF-8"?>\n<Product>\n  <ProductID>1</ProductID>\n  <ProductName>Chai &amp; &lt;Tea&gt;</ProductName>\n  <UnitPrice>18.0000</UnitPrice>\n  <Discontinued>false</Discontinued>\n</Product>\n');
  const j = await api("/http/products/format", { body: { root: { productId: 1, format: "json" } } });
  assert.equal((await j.json()).ProductName, "Chai & <Tea>");
  assert.equal((await api("/http/products/format", { body: { root: { productId: 999, format: "xml" } } })).status, 404);
});

test("technical user fails closed when its secrets are missing", async () => {
  const res = await integration.fetch(new Request("https://api.test/http/notif", { method: "POST", headers: { Authorization: "Basic " + btoa("undefined:undefined") } }), { ...apiEnv, IFLOW_USER: undefined, IFLOW_PASS: undefined });
  assert.equal(res.status, 401);
});
