# Cloud & GRID Technologies — Practical Works 1–3 (SAP BTP alternative)

**Live:** https://cloud-pr-dec26.cloud-pr-dec26.workers.dev

SAP BTP Trial has been offline since November 2026 and will not return before 2027
([SAP Community announcement](https://community.sap.com/t5/technology-blog-posts-by-sap/update-on-sap-trial-environments/ba-p/14539603)).
These practical works were done with the same SAPUI5 code and OData annotations. The BTP runtime services were replaced with open equivalents.

## Architecture

```
GitHub ──push──▶ GitHub Actions (build: UI5 Tooling) ──deploy──▶ Cloudflare Worker
                                                                 ├─ static assets: Fiori Launchpad + UI5 apps
 Browser ─▶ Fiori Launchpad (Work Zone) ─▶ Hello World / Suppliers
                                             └─ /northwind/* ─▶ Northwind OData V2   (Destination)
 Postman/curl ─▶ POST /http/* (Basic Auth) ─▶ iFlows ─▶ notifications ─▶ 🔔 in Launchpad
 Cron 09:00 ─────────────────────────────────▶ timer iFlow ──┘
 saas-registry ─▶ PUT/DELETE /callback/v1.0/tenants/{id} ─▶ /t/{id}/  (Hello World per tenant)
```

| SAP BTP service | Replacement |
|---|---|
| Business Application Studio, SAPUI5 | UI5 Tooling (`@ui5/cli`), SAPUI5 1.136 CDN |
| HTML5 Application Repository + Cloud Foundry | Cloudflare Workers (static assets + API) |
| `mbt build` / `cf deploy` | `build.sh` / `wrangler deploy` |
| SAP Continuous Integration and Delivery | GitHub Actions (`.github/workflows/deploy.yml`) |
| SAP Build Work Zone | SAP Fiori Launchpad sandbox (`launchpad/`) |
| Destination service | `DESTINATION_NORTHWIND` variable + proxy route |
| Integration Suite (Cloud Integration) | separate Worker `cloud-pr-dec26-api` (`worker/api.js`), Basic Auth |
| iFlow Timer | Cron Trigger (`worker/api.wrangler.toml`) |
| saas-registry + XSUAA (`tenant-mode: shared`) | tenant callback API, tenant routing `/t/{id}/`, per-tenant data in KV |
| XSUAA (OAuth2/JWT) | OIDC identity provider + JWT verification (RS256/JWKS) in the Worker; provider: Cloudflare Access, replaceable by Keycloak/Dex |
| Role collections | provider subaccount members + per-tenant user lists (KV), managed via technical API |
| Communication user (iFlows) | Basic Auth (shared privately) |

## Practical Work 1 — UI5 apps, Git, CI/CD, Work Zone

| Task | Implementation |
|---|---|
| 1.1 Hello World: create, run, deploy | `apps/helloworld` |
| 1.2 Git/GitHub | this repository |
| 1.3 CI/CD | push to `main` → build → deploy ([Actions](../../actions)) |
| 1.4 Publish in Work Zone | Launchpad tile **Hello World** |
| 2.1 Destination → Northwind OData | `/northwind/` → `services.odata.org/V2/Northwind/Northwind.svc` |
| 2.2 Suppliers app | `apps/suppliers` (SAPUI5 smart controls, OData V2) |
| 2.3 List Report + filters via annotations | `UI.SelectionFields`, `UI.LineItem` in `annotations/annotation.xml` |
| 2.4 Object Page, Products, navigation | `UI.HeaderInfo`, `UI.FieldGroup`, Products table, list ↔ object routing |
| 2.5 Build, deploy, publish Suppliers | Launchpad tile **Suppliers** |

## Practical Work 2 — Integration flows

Integration service (separate Worker, like a Cloud Integration tenant): `https://cloud-pr-dec26-api.cloud-pr-dec26.workers.dev`.
All iFlows accept `POST` with a JSON body and Basic Auth.

| Part | Endpoint | Request body | Result |
|---|---|---|---|
| 1. Basic iFlow | `/http/products/details` | `{"productIdentifier":"HT-1000"}` | product details (JSON) |
| 2. Work Zone notification | `/http/notif` | `{"firstName","lastName","department","verificationCode","email"}` | notification in the 🔔 of the user `email` only |
| 3. JSON/XML response | `/http/products/format` | `{"root":{"productIdentifier":"HT-1000","format":"json"}}` | `format=json` → JSON, any other value → XML |
| 4. Scheduled iFlow | Cron `0 9 * * *` (UTC) | `TIMER_BODY` | daily notification in Launchpad |

```bash
B=https://cloud-pr-dec26-api.cloud-pr-dec26.workers.dev
curl -u USER:PASS -H "Content-Type: application/json" \
  -d '{"firstName":"Ivan","lastName":"Petrenko","department":"Demo","verificationCode":"200","email":"user@example.com"}' $B/http/notif
curl -u USER:PASS -H "Content-Type: application/json" \
  -d '{"root":{"productIdentifier":"HT-1000","format":"xml"}}' $B/http/products/format
```

## Practical Work 3 — Multitenant SaaS

| Task | Implementation |
|---|---|
| Hello World as SaaS in Provider | `/t/{tenant}/` serves the same Hello World build; the app shows its tenant; data (`/t/{tenant}/api/info`) is isolated per tenant |
| Consumer subaccount + subscription | `PUT /callback/v1.0/tenants/consumer1` with `{"users":[...]}` (saas-registry callback); `DELETE` unsubscribes |
| Work Zone tile for the consumer | Launchpad tile **Hello World SaaS (consumer1)** → `/t/consumer1/` |

Unsubscribed tenant → `404`; user not assigned to the tenant → `403`; no/invalid token → `401`.

## Security model and tests

```
end user ──login (OIDC)──▶ IdP ──signed JWT──▶ Worker: verify signature, issuer, audience, expiry
                                                  ├─ provider apps: subaccount members only        (403 otherwise)
                                                  ├─ /t/{tenant}/: users assigned to that tenant   (403 otherwise)
                                                  └─ /notifications: only the caller's own notifications
technical clients (Postman, saas-registry) ──Basic Auth──▶ integration service: /http/*, /callback/*, /admin/members
```

`npm test` (`worker/test.mjs`, runs in CI before every deploy) checks:
- forged, expired, foreign-issuer and foreign-audience tokens are rejected;
- only subaccount members reach the provider apps;
- a user reaches only their own tenant, and tenant data is isolated;
- notifications reach only their recipient;
- iFlow Basic Auth and the JSON/XML switch work.

## Repository structure

```
apps/helloworld/        PR1, PR3 — SAPUI5 app
apps/suppliers/         PR1 — List Report / Object Page on Northwind
launchpad/              Work Zone replacement (Fiori Launchpad sandbox + notifications)
worker/index.js         approuter + JWT check, Destination proxy, iFlows (PR2), SaaS provisioning (PR3)
worker/test.mjs         authorization / multitenancy / notification tests
worker/api.js           integration service entry point (iFlows, provisioning, timer)
worker/wrangler.toml    app runtime descriptor (mta.yaml analogue)
worker/api.wrangler.toml  integration service descriptor, cron
build.sh                build of all UI5 apps (mbt build analogue)
.github/workflows/      CI/CD
```

## Run locally

```bash
npm ci
printf 'IFLOW_USER=student\nIFLOW_PASS=local-dev\nDEV_USER=dev@example.com\n' > worker/.dev.vars   # DEV_USER skips the IdP locally
npm run dev                                   # http://localhost:8787
npm run dev:api                               # integration service: http://localhost:8788
curl "http://localhost:8788/__scheduled?cron=0+9+*+*+*"   # trigger the timer iFlow
```

## Deploy

On every push to `main`, the pipeline runs `npm ci`, `npm test` and `./build.sh`, then deploys both Workers.
Repository secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`. Worker secrets: `IFLOW_USER`, `IFLOW_PASS`, `TIMER_RECIPIENT`. User e-mails are kept in KV, not in the repository.

## Differences from SAP BTP

- Suppliers uses SAPUI5 smart controls driven by the same annotations instead of the Fiori Elements V2 template, because that template needs the BTP/ushell runtime.
- The ESPM product API from the SAP tutorial is replaced by a small built-in product catalogue.
- Provider and consumer share one Launchpad deployment; tenant separation is done by routing and authorization.
