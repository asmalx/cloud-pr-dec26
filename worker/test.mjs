// node --test worker/test.mjs — authorization, multitenancy and notification isolation
import test from "node:test";
import assert from "node:assert/strict";
import worker, { integration } from "./index.js";

const ISS = "https://idp.test", AUD = "app-aud";
const { publicKey, privateKey } = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const jwk = { ...(await crypto.subtle.exportKey("jwk", publicKey)), kid: "k1" };
const b64 = x => Buffer.from(x).toString("base64url");
const token = async (email, extra = {}) => {
  const h = b64(JSON.stringify({ alg: "RS256", kid: "k1" }));
  const p = b64(JSON.stringify({ iss: ISS, aud: [AUD], email, exp: Date.now() / 1000 + 600, ...extra }));
  return `${h}.${p}.${b64(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(`${h}.${p}`)))}`;
};
globalThis.fetch = async u => String(u).startsWith(ISS) ? Response.json({ keys: [jwk] }) : new Response("upstream");

const store = new Map();
const KV = {
  get: async (k, t) => store.has(k) ? (t === "json" ? JSON.parse(store.get(k).v) : store.get(k).v) : null,
  put: async (k, v, o = {}) => void store.set(k, { v, metadata: o.metadata }),
  delete: async k => void store.delete(k),
  list: async ({ prefix }) => ({ keys: [...store.keys()].filter(k => k.startsWith(prefix)).sort().map(name => ({ name, metadata: store.get(name).metadata })) }),
};
const env = { KV, ACCESS_ISSUER: ISS, ACCESS_AUD: AUD, IFLOW_USER: "u", IFLOW_PASS: "p", TIMER_BODY: '{"firstName":"T","lastName":"T","department":"D","verificationCode":"timer"}',
  TIMER_RECIPIENT: "alice@a.test", DESTINATION_NORTHWIND: "https://northwind.test/", ASSETS: { fetch: async r => new Response("asset " + new URL(r.url).pathname) } };
const basic = { Authorization: "Basic " + btoa("u:p"), "Content-Type": "application/json" };
const call = async (path, { user, ...init } = {}) => (/^\/(http|callback|admin)\//.test(path) ? integration : worker).fetch(new Request("https://app.test" + path,
  { ...init, headers: { ...init.headers, ...(user ? { "Cf-Access-Jwt-Assertion": await token(user) } : {}) } }), env);

test("setup: members and tenants via technical user", async () => {
  assert.equal((await call("/admin/members", { method: "PUT", body: '{"users":["alice@a.test"]}', headers: { "Content-Type": "application/json" } })).status, 401);
  assert.equal((await call("/admin/members", { method: "PUT", body: '{"users":["Alice@a.test","bob@b.test"]}', headers: basic })).status, 200);
  assert.equal((await call("/callback/v1.0/tenants/consumer1", { method: "PUT", body: '{"users":["alice@a.test"]}', headers: basic })).status, 201);
  assert.equal((await call("/callback/v1.0/tenants/consumer2", { method: "PUT", body: '{"users":["bob@b.test"]}', headers: basic })).status, 201);
});

test("authentication: no / forged / foreign-audience / expired token -> 401", async () => {
  assert.equal((await call("/")).status, 401);
  const forged = (await token("alice@a.test")).replace(/\.[^.]+$/, ".AAAA");
  assert.equal((await worker.fetch(new Request("https://app.test/", { headers: { "Cf-Access-Jwt-Assertion": forged } }), env)).status, 401);
  for (const extra of [{ aud: ["other"] }, { exp: 1 }, { iss: "https://evil.test" }])
    assert.equal((await worker.fetch(new Request("https://app.test/", { headers: { "Cf-Access-Jwt-Assertion": await token("alice@a.test", extra) } }), env)).status, 401);
});

test("provider subaccount: members only", async () => {
  assert.equal((await call("/", { user: "alice@a.test" })).status, 200);
  assert.equal((await call("/", { user: "mallory@m.test" })).status, 403);
});

test("multitenancy: each user only reaches own tenant, data isolated", async () => {
  assert.equal((await call("/t/consumer1/", { user: "alice@a.test" })).status, 200);
  assert.equal((await call("/t/consumer1/", { user: "bob@b.test" })).status, 403);
  assert.equal((await call("/t/consumer2/", { user: "alice@a.test" })).status, 403);
  assert.equal((await call("/t/nope/", { user: "alice@a.test" })).status, 404);
  await call("/t/consumer1/api/info", { user: "alice@a.test" });
  const a = await (await call("/t/consumer1/api/info", { user: "alice@a.test" })).json();
  const b = await (await call("/t/consumer2/api/info", { user: "bob@b.test" })).json();
  assert.deepEqual([a.tenant, a.user, a.visits, b.tenant, b.visits], ["consumer1", "alice@a.test", 2, "consumer2", 1]);
  await call("/callback/v1.0/tenants/consumer2", { method: "DELETE", headers: basic });
  assert.equal((await call("/t/consumer2/", { user: "bob@b.test" })).status, 404);
});

test("notifications: delivered to the recipient only", async () => {
  const send = email => call("/http/notif", { method: "POST", headers: basic, body: JSON.stringify({ firstName: "I", lastName: "P", department: "D", verificationCode: "200", email }) });
  assert.equal((await send("bob@b.test")).status, 201);
  assert.equal((await send(undefined)).status, 400);                 // recipient is mandatory
  await integration.scheduled({}, env);                                    // timer -> TIMER_RECIPIENT (alice)
  const bob = await (await call("/notifications", { user: "bob@b.test" })).json();
  const alice = await (await call("/notifications", { user: "alice@a.test" })).json();
  assert.deepEqual(bob.map(n => n.text), ["verificationCode: 200"]);
  assert.deepEqual(alice.map(n => n.text), ["verificationCode: timer"]);
});

test("iFlows: Basic Auth, JSON/XML switch", async () => {
  assert.equal((await call("/http/products/details", { method: "POST", body: "{}" })).status, 401);
  const x = await call("/http/products/format", { method: "POST", headers: basic, body: '{"root":{"productIdentifier":"HT-1000","format":"csv"}}' });
  assert.match(await x.text(), /^<\?xml/);
  const j = await call("/http/products/format", { method: "POST", headers: basic, body: '{"root":{"productIdentifier":"HT-1000","format":"json"}}' });
  assert.equal((await j.json()).name, "Notebook Basic 15");
});
