# Cloud & GRID Technologies — Practical Works 1–3 (SAP BTP alternative)

**Live:** https://cloud-pr-dec26.cloud-pr-dec26.workers.dev

SAP BTP Trial has been offline since November 2026 and will not return before 2027
([SAP Community announcement](https://community.sap.com/t5/technology-blog-posts-by-sap/update-on-sap-trial-environments/ba-p/14539603)).
These practical works were done with the same SAPUI5 code and OData annotations. The BTP runtime services were replaced with open equivalents.

## Architecture

```
GitHub ──PR──▶ GitHub Actions: test + build
       ──push main──▶ test + build ──deploy──▶ app runtime (cloud-pr-dec26) ──▶ integration service (cloud-pr-dec26-api)

 Browser ─login (OIDC)─▶ app runtime: JWT check, role collections
                           ├─ /                 provider Launchpad (Work Zone): tiles by role ─▶ Hello World / Suppliers
                           │                      └─ /northwind/* ─▶ Northwind OData V2 (Destination)
                           └─ /t/{tenant}/      consumer Launchpad: tile ─▶ Hello World (SaaS), tenant users only

 Postman/curl ─POST /http/* (Basic Auth)─▶ integration service: iFlows ─request-reply─▶ Northwind
 Cron 09:00 Kyiv ────────────────────────▶ timer iFlow ─┐
 saas-registry ─PUT/DELETE /callback/…──▶ ──────────────┴─ service binding (RPC) ─▶ app runtime: notifications 🔔, tenants, roles
```

| SAP BTP service | Replacement |
|---|---|
| Business Application Studio, SAPUI5 | UI5 Tooling (`@ui5/cli`), SAPUI5 1.136 CDN |
| HTML5 Application Repository + Cloud Foundry | Cloudflare Workers (static assets + API) |
| `mbt build` / `cf deploy` | `build.sh` / `wrangler deploy` |
| SAP Continuous Integration and Delivery | GitHub Actions (`.github/workflows/deploy.yml`) |
| SAP Build Work Zone | SAP Fiori Launchpad sandbox (`launchpad/`) |
| Destination service | `DESTINATION_NORTHWIND` variable + proxy route |
| Integration Suite (Cloud Integration) | separate Worker `cloud-pr-dec26-api` (`worker/integration.js`), Basic Auth, no storage of its own |
| iFlow Timer | Cron Trigger (`worker/api.wrangler.toml`) |
| Work Zone Notifications API | `Platform.notify` RPC entrypoint of the app runtime, called through a service binding |
| saas-registry + XSUAA (`tenant-mode: shared`) | tenant callback API, tenant routing `/t/{id}/` (path instead of subdomain: no custom domain on workers.dev), per-tenant data in KV |
| Work Zone in the consumer subaccount | consumer Launchpad at `/t/{id}/` with its own tile |
| XSUAA (OAuth2/JWT) | OIDC identity provider + JWT verification (RS256/JWKS) in the Worker; provider: Cloudflare Access, replaceable by Keycloak/Dex |
| Role collections | `Launchpad_Admin`, `HelloWorldDisplay`, `SuppliersDisplay` (KV), assigned via `PUT /admin/roles`; tiles and apps are filtered by role; per-tenant user lists |
| Communication user (iFlows) | Basic Auth (shared privately) |

## Practical Work 1 — UI5 apps, Git, CI/CD, Work Zone

| Task | Implementation |
|---|---|
| 1.1 Hello World: create, run, deploy | `apps/helloworld` |
| 1.2 Git/GitHub | this repository |
| 1.3 CI/CD | push to `main` → build → deploy ([Actions](../../actions)) |
| 1.4 Publish in Work Zone | Launchpad tile **Hello World** (role `HelloWorldDisplay`) |
| 2.1 Destination → Northwind OData | `/northwind/` → `services.odata.org/V2/Northwind/Northwind.svc` |
| 2.2 Suppliers app | `apps/suppliers`: SAP Fiori Elements V2 List Report + Object Page, OData V2 |
| 2.3 List Report + filters via annotations | `UI.SelectionFields`, `UI.LineItem` in `annotations/annotation.xml` |
| 2.4 Object Page, Products, navigation | `UI.HeaderInfo`, `UI.FieldGroup`, `UI.Facets`; Suppliers → Supplier → Products → Product |
| 2.5 Build, deploy, publish Suppliers | Launchpad tile **Suppliers** / KPI, intent `suppliersapp-display` (role `SuppliersDisplay`) |

## Practical Work 2 — Integration flows

Integration service (separate Worker, like a Cloud Integration tenant): `https://cloud-pr-dec26-api.cloud-pr-dec26.workers.dev`.
All iFlows accept `POST` with a JSON body and Basic Auth.

| Part | Endpoint | Request body | Result |
|---|---|---|---|
| 1. Basic iFlow | `/http/products/details` | `{"productId":1}` | request-reply to Northwind `Products(1)`, product details (JSON) |
| 2. Work Zone notification | `/http/notif` | `{"firstName","lastName","department","verificationCode","email"}` | notification in the 🔔 of the user `email` only |
| 3. JSON/XML response | `/http/products/format` | `{"root":{"productId":1,"format":"json"}}` | iFlow 1 + `format`: `json` → JSON, any other value → XML, both pretty-printed |
| 4. Scheduled iFlow | Cron `0 7 * * *` (UTC = 09:00 Kyiv in winter) | `TIMER_BODY` | daily notification in Launchpad |

```bash
B=https://cloud-pr-dec26-api.cloud-pr-dec26.workers.dev
curl -u USER:PASS -H "Content-Type: application/json" \
  -d '{"firstName":"Ivan","lastName":"Petrenko","department":"Demo","verificationCode":"200","email":"user@example.com"}' $B/http/notif
curl -u USER:PASS -H "Content-Type: application/json" \
  -d '{"root":{"productId":1,"format":"xml"}}' $B/http/products/format
```

## Practical Work 3 — Multitenant SaaS

| Task | Implementation |
|---|---|
| Hello World as SaaS in Provider | `/t/{tenant}/apps/helloworld/` serves the same Hello World build; the app shows its tenant; data (`/t/{tenant}/api/info`) is isolated per tenant |
| Consumer subaccount + subscription | `PUT /callback/v1.0/tenants/consumer1` with `{"users":[...]}` (saas-registry callback); `DELETE` unsubscribes |
| Work Zone tile for the consumer | consumer Launchpad `/t/consumer1/` with tile **Hello World (SaaS)**; provider users without a tenant assignment get `403` |

Unsubscribed tenant → `404`; user not assigned to the tenant → `403`; no/invalid token → `401`.

## Security model and tests

```
end user ──login (OIDC)──▶ IdP ──signed JWT──▶ Worker: verify signature, issuer, audience, expiry
                                                  ├─ provider launchpad: users with any role collection    (403 otherwise)
                                                  ├─ each app, its tile and its Destination: its role only (403 otherwise)
                                                  ├─ /t/{tenant}/: users assigned to that tenant           (403 otherwise)
                                                  └─ notifications: only the caller's own
technical clients (Postman, saas-registry) ──Basic Auth──▶ integration service: /http/*, /callback/*, /admin/roles
integration service ──service binding (RPC, not reachable from the internet)──▶ app runtime: Platform
```

`npm test` (`worker/test.mjs`, runs in CI before every deploy) checks:
- missing, forged, malformed, expired, not-yet-valid, foreign-issuer and foreign-audience tokens are rejected;
- each app, tile and the Northwind Destination are reachable only with their role collection;
- a user reaches only their own tenant and its launchpad, and tenant data is isolated;
- notifications reach only their recipient;
- iFlows: Basic Auth (fails closed without secrets), Northwind request-reply, pretty JSON/XML, XML escaping.

## Repository structure

```
apps/helloworld/        PR1, PR3 — SAPUI5 app
apps/suppliers/         PR1 — List Report / Object Page on Northwind
launchpad/              Work Zone replacement (Fiori Launchpad sandbox + notifications)
worker/app.js           app runtime: approuter, role collections, launchpads, Destination, tenants; Platform RPC entrypoint
worker/integration.js   integration service: iFlows (PR2), subscription callbacks (PR3), role assignment, timer
worker/lib/             JWT verification, HTTP helpers
worker/test.mjs         authentication / roles / multitenancy / notification / iFlow tests
worker/wrangler.toml    app runtime descriptor (mta.yaml analogue)
worker/api.wrangler.toml  integration service descriptor, cron
build.sh                build of all UI5 apps (mbt build analogue)
.github/workflows/      CI/CD
```

## Run locally

```bash
npm ci
printf 'IFLOW_USER=student\nIFLOW_PASS=local-dev\nDEV_USER=dev@example.com\nTIMER_RECIPIENT=dev@example.com\n' > worker/.dev.vars   # DEV_USER skips the IdP locally
npx wrangler kv key put --local -c worker/wrangler.toml --binding KV roles '{"Launchpad_Admin":["dev@example.com"]}'
npm run dev                                   # app runtime: http://localhost:8787
npm run dev:api                               # integration service (+ app runtime for the binding): http://localhost:8788
curl "http://localhost:8788/__scheduled?cron=0+7+*+*+*"   # trigger the timer iFlow
```

## Deploy

Every pull request runs `npm ci`, `npm test` and `./build.sh`. A push to `main` does the same and then deploys the app runtime, then the integration service (it binds to the app runtime).
After the first deploy, assign role collections (this replaces the old `PUT /admin/members`):

```bash
curl -X PUT -u USER:PASS -H "Content-Type: application/json" \
  -d '{"Launchpad_Admin":["admin@example.com"],"HelloWorldDisplay":["viewer@example.com"],"SuppliersDisplay":["viewer@example.com"]}' \
  https://cloud-pr-dec26-api.cloud-pr-dec26.workers.dev/admin/roles
```
Repository secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`. Worker secrets: `IFLOW_USER`, `IFLOW_PASS`, `TIMER_RECIPIENT`. User e-mails are kept in KV, not in the repository.

## Differences from SAP BTP

- Suppliers runs inside the Fiori Launchpad sandbox (Fiori Elements needs the ushell runtime), so open it from its tile, not standalone.
- Northwind is used through OData V2 (`V2/Northwind/Northwind.svc`) instead of V3: the Fiori Elements V2 template expects an OData V2 model. The annotations are the same.
- The ESPM product API from the SAP tutorial is replaced by Northwind `Products` through the same Destination.
- Provider and consumer launchpads are one deployment; the tenant comes from the path `/t/{id}/`, separation is done by routing and authorization.
