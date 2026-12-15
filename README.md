# Хмарні та GRID-технології — ПР1–ПР3 без SAP BTP Trial

SAP BTP Trial закрито до 2027 р. ([SAP Community](https://community.sap.com/t5/technology-blog-posts-by-sap/update-on-sap-trial-environments/ba-p/14539603)),
тому ПР виконано на відкритому стеку з тим самим UI5-кодом.

| SAP BTP | Тут | Файл |
|---|---|---|
| Business Application Studio + UI5 | UI5 Tooling (`@ui5/cli`), SAPUI5 CDN | `apps/*` |
| Fiori List Report / Object Page | Smart Controls за OData-анотаціями | `apps/suppliers` |
| Destination `Northwind` | проксі `/northwind/*` | `worker/index.js` |
| SAP Build Work Zone (+ Notifications) | Fiori Launchpad sandbox + дзвіночок | `launchpad/` |
| mbt build / Cloud Foundry | `build.sh` / Cloudflare Workers (static assets + API) | `worker/wrangler.toml` |
| SAP CI/CD | GitHub Actions | `.github/workflows/deploy.yml` |
| Integration Suite (iFlow) | маршрути `POST /http/*`, Basic Auth | `worker/index.js` |
| iFlow Timer | Cron Trigger `0 9 * * *` | `worker/wrangler.toml` |
| saas-registry + XSUAA (shared) | `PUT/DELETE /callback/v1.0/tenants/{id}`, `/t/{id}/`, дані ізольовані по тенанту (KV) | `worker/index.js` |

## Запуск
```bash
npm ci
printf 'IFLOW_USER=student\nIFLOW_PASS=local-dev\n' > worker/.dev.vars
npm run dev                       # http://localhost:8787
```

## Перевірка
```bash
B=http://localhost:8787; A="-u student:local-dev -H Content-Type:application/json"
curl $A -d '{"productIdentifier":"HT-1000"}' $B/http/products/details                          # ПР2.1
curl $A -d '{"firstName":"Ivan","lastName":"Petrenko","department":"Demo","verificationCode":"200"}' $B/http/notif   # ПР2.2 → дзвіночок
curl $A -d '{"root":{"productIdentifier":"HT-1000","format":"xml"}}' $B/http/products/format   # ПР2.3 (json|xml)
curl "$B/__scheduled?cron=0+9+*+*+*"                                                          # ПР2.4 (лише локально)
curl $A -X PUT $B/callback/v1.0/tenants/consumer1 && curl $B/t/consumer1/api/info                               # ПР3
```

## Деплой
Push у `main` → GitHub Actions: `npm ci` → `build.sh` → `wrangler deploy`.
Секрети репозиторію: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`; секрети Worker: `wrangler secret put IFLOW_USER|IFLOW_PASS`.
