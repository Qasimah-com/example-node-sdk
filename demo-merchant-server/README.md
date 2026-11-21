# Demo merchant server (Node.js)

For the overall flow see [Getting started](../../../../docs/getting-started.md); for installing and
configuring the SDK in your own server see the [Node.js SDK README](../../README.md).

The backend of the Angular and React demo stores — the part every merchant writes. It is the only
place the secret key lives.

| Endpoint | Does |
|---|---|
| `GET /api/qasimha/config` | Returns what the web SDK needs: publishable key, language, presentation and the return URLs. |
| `GET /api/products` | The store catalogue (`catalogue.mjs`). |
| `POST /api/checkout` | `{ items: [{ productId, quantity }], customer, language }` → prices the basket from the catalogue, calls `checkout.createSession` with `merchantUrl`, returns `{ orderId, orderReferenceId, paymentUrl }`. |
| `GET /api/orders/:id` | `orders.get` with the secret key → `{ status, paid, … }`. The store shows "paid" only from this. |
| `POST /api/webhooks/qasimha` | Verifies the signature on the raw body with `webhooks.constructEvent` and logs the event. |

```bash
npm install
npm start                       # mock mode: also starts a mock Qasimha on :4301
QASIMHA_API_KEY=sk_test_… QASIMHA_PUBLISHABLE_KEY=pk_test_… npm start   # live sandbox
```

| Variable | Default | |
|---|---|---|
| `QASIMHA_API_KEY` | — | `sk_test_…`. Unset → mock mode. |
| `QASIMHA_PUBLISHABLE_KEY` | — | `pk_test_…`, for the plan quotes in the browser. |
| `QASIMHA_BASE_URL` | per key | API host override. |
| `QASIMHA_WEBHOOK_SECRET` | — | `whsec_…` of your webhook endpoint. |
| `STORE_ORIGIN` | `http://localhost:4200` | Origin used to build the return URLs (`/checkout/return`, `/cart`). |
| `HOST` | `127.0.0.1` | Listen address; `0.0.0.0` in a container behind a reverse proxy. |
| `PORT` / `MOCK_QASIMHA_PORT` | `4300` / `4301` | |

`npm start` builds the SDK (`../..`) and the widget first; the server imports it as `@qasimha/sdk`. Logs are one
JSON line per event (`CHECKOUT_SESSION_CREATED`, `ORDER_CONFIRMATION_READ`, `WEBHOOK_RECEIVED`, …)
and never contain customer data or keys.
