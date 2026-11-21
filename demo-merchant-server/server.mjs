// The merchant's backend for the demo stores. It is the only place the secret key lives.
//
//   GET  /api/qasimha/config   → what the web SDK needs (publishable key, language, return URLs)
//   GET  /api/products         → the store catalogue
//   POST /api/checkout         → prices the basket and creates the Qasimha session (secret key)
//   GET  /api/orders/:id       → confirms an outcome with orders.get before the store shows "paid"
//   POST /api/webhooks/qasimha → verifies and logs Qasimha webhooks
//   GET  /api/qasimha/widget.js → the on-site messaging widget bundle (a CDN in production)
//
// Live mode: set QASIMHA_API_KEY (sk_test_…) and QASIMHA_PUBLISHABLE_KEY (pk_test_…); optionally
// QASIMHA_BASE_URL for a non-default API host. Without a key the server starts a mock Qasimha.
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import Qasimha, { QasimhaError } from '@qasimha/sdk';
import { PRODUCTS, priceBasket } from './catalogue.mjs';
import { startMockQasimha } from './mock-qasimha.mjs';

const PORT = Number(process.env.PORT) || 4300;
const MOCK_PORT = Number(process.env.MOCK_QASIMHA_PORT) || 4301;
const STORE_ORIGIN = (process.env.STORE_ORIGIN || 'http://localhost:4200').replace(/\/$/, '');
const WIDGET_BUNDLE = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../widget/dist/qasimha-widget.js');
const RETURN_PATH = process.env.RETURN_PATH || '/checkout/return';
const CANCEL_PATH = process.env.CANCEL_PATH || '/cart';

const log = (level, message, fields = {}) =>
  console.log(JSON.stringify({ at: new Date().toISOString(), level, message, ...fields }));

let mode = 'live';
let options;
let publicKey = process.env.QASIMHA_PUBLISHABLE_KEY || undefined;
let plansBaseUrl = process.env.QASIMHA_BASE_URL || undefined;

if (process.env.QASIMHA_API_KEY) {
  options = {
    apiKey: process.env.QASIMHA_API_KEY,
    baseUrl: process.env.QASIMHA_BASE_URL || undefined,
    publishableKey: publicKey,
    webhookSecret: process.env.QASIMHA_WEBHOOK_SECRET || undefined,
    userAgentSuffix: 'web-demo-store/0.1.0',
    logger: (level, message, fields) => log(level, `[sdk] ${message}`, fields),
  };
} else {
  mode = 'mock';
  const mock = startMockQasimha({ port: MOCK_PORT, log: (m) => log('info', m) });
  options = { apiKey: 'sk_test_mockdemo', baseUrl: mock.origin, userAgentSuffix: 'web-demo-store/0.1.0', webhookSecret: process.env.QASIMHA_WEBHOOK_SECRET || undefined };
  publicKey = 'pk_test_mockdemo';
  plansBaseUrl = mock.origin;
}

// One client per language: Accept-Language decides the language of the hosted checkout and of
// API error messages.
const clients = { ar: new Qasimha({ ...options, language: 'ar' }), en: new Qasimha({ ...options, language: 'en' }) };
const qasimha = clients.ar;

const APP_SCHEME = process.env.APP_RETURN_SCHEME || 'qasimhademo';

// A mobile app gets the shopper back through its own URL scheme instead of a web page.
const appMerchantUrl = {
  success: `${APP_SCHEME}://qasimha/return`,
  failure: `${APP_SCHEME}://qasimha/return`,
  cancel: `${APP_SCHEME}://qasimha/cancel`,
};

const merchantUrl = {
  success: `${STORE_ORIGIN}${RETURN_PATH}`,
  failure: `${STORE_ORIGIN}${RETURN_PATH}`,
  cancel: `${STORE_ORIGIN}${CANCEL_PATH}`,
};

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) reject(Object.assign(new Error('body too large'), { status: 413 }));
      else chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sdkError(res, error, action) {
  if (error instanceof QasimhaError) {
    log('warn', `${action}_FAILED`, { code: error.code, httpStatus: error.httpStatus, requestId: error.requestId });
    // No HTTP status means the SDK refused the request before sending it: still the caller's input.
    const status = error.httpStatus == null ? (error.name === 'ConnectionError' ? 502 : 422) : error.httpStatus < 500 ? 422 : 502;
    return send(res, status, {
      error: error.code ?? 'QASIMHA_ERROR',
      message: error.message,
      fields: error.errors ?? [],
      requestId: error.requestId ?? null,
    });
  }
  log('error', `${action}_FAILED`, { message: error?.message });
  return send(res, 500, { error: 'INTERNAL_ERROR', message: 'Unexpected error' });
}

async function createCheckout(req, res) {
  let body;
  try {
    body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
  } catch (error) {
    if (error?.status === 413) return send(res, 413, { error: 'BODY_TOO_LARGE', message: 'Request body is too large' });
    return send(res, 400, { error: 'INVALID_JSON', message: 'Request body is not valid JSON' });
  }
  const lang = body.language === 'en' ? 'en' : 'ar';
  const returnTo = body.client === 'app' ? appMerchantUrl : merchantUrl;
  let basket;
  try {
    basket = priceBasket(body.items);
  } catch (error) {
    return send(res, 400, { error: 'INVALID_BASKET', message: error.message });
  }
  const c = body.customer ?? {};
  const orderReferenceId = `DEMO-${Date.now().toString(36).toUpperCase()}-${randomUUID().slice(0, 4).toUpperCase()}`;
  const address = {
    firstName: c.firstName,
    lastName: c.lastName,
    line1: c.line1 || 'King Fahd Road',
    city: c.city || 'Riyadh',
    countryCode: 'SA',
    phoneNumber: c.phoneNumber,
  };
  try {
    const session = await clients[lang].checkout.createSession(
      {
        orderReferenceId,
        totalAmount: basket.total,
        shippingAmount: basket.shipping,
        description: 'Web SDK demo order',
        items: basket.items.map(({ product, quantity, totalAmount }) => ({
          referenceId: product.id,
          name: product.name[lang],
          type: 'physical',
          sku: product.sku,
          quantity,
          unitPrice: product.price,
          totalAmount,
        })),
        consumer: { firstName: c.firstName, lastName: c.lastName, phoneNumber: c.phoneNumber, email: c.email || undefined },
        shippingAddress: address,
        billingAddress: address,
        merchantUrl: returnTo,
      },
    );
    log('info', 'CHECKOUT_SESSION_CREATED', { orderId: session.orderId, orderReferenceId, total: basket.total, mode });
    send(res, 201, { orderId: session.orderId, orderReferenceId, paymentUrl: session.paymentUrl, merchantUrl: returnTo });
  } catch (error) {
    sdkError(res, error, 'CHECKOUT_SESSION');
  }
}

async function getOrder(res, id) {
  try {
    const order = await qasimha.orders.get(id);
    const paid = ['Confirmed', 'FullyFulfilled', 'PartiallyFulfilled'].includes(order.status);
    log('info', 'ORDER_CONFIRMATION_READ', { orderId: id, status: order.status });
    send(res, 200, {
      id: order.id,
      orderReferenceId: order.orderReferenceId,
      status: order.status,
      paid,
      totalAmount: order.totalAmount,
      instalments: order.instalments,
      createdAt: order.createdAt,
      confirmedAt: order.confirmedAt,
    });
  } catch (error) {
    sdkError(res, error, 'ORDER_READ');
  }
}

async function webhook(req, res) {
  const raw = await readBody(req);
  try {
    const event = qasimha.webhooks.constructEvent(raw, req.headers);
    log('info', 'WEBHOOK_RECEIVED', { eventId: event.id, type: event.type, orderId: event.orderId ?? null });
    send(res, 200, { received: true });
  } catch (error) {
    log('warn', 'WEBHOOK_REJECTED', { reason: error?.reason ?? error?.message });
    send(res, 400, { error: 'INVALID_SIGNATURE' });
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host ?? 'localhost'}`);
  try {
    if (req.method === 'GET' && url.pathname === '/api/qasimha/config') {
      return send(res, 200, {
        publicKey: publicKey ?? null,
        language: 'ar',
        presentation: 'redirect',
        merchantUrl,
        widget: { scriptUrl: '/api/qasimha/widget.js' },
        ...(plansBaseUrl ? { apiBaseUrl: plansBaseUrl } : {}),
      });
    }
    const font = /^\/api\/qasimha\/fonts\/([A-Za-z-]+\.woff2)$/.exec(url.pathname);
    if (req.method === 'GET' && font) {
      const file = resolve(dirname(WIDGET_BUNDLE), 'fonts', font[1]);
      if (!existsSync(file)) return send(res, 404, { error: 'NOT_FOUND' });
      res.writeHead(200, { 'Content-Type': 'font/woff2', 'Cache-Control': 'max-age=86400' });
      return res.end(readFileSync(file));
    }
    if (req.method === 'GET' && url.pathname === '/api/qasimha/widget.js') {
      if (!existsSync(WIDGET_BUNDLE)) return send(res, 404, { error: 'WIDGET_NOT_BUILT', message: 'Run npm --prefix ../../widget run build' });
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' });
      return res.end(readFileSync(WIDGET_BUNDLE));
    }
    if (req.method === 'GET' && url.pathname === '/api/demo/info') return send(res, 200, { mode, backend: 'node' });
    if (req.method === 'GET' && url.pathname === '/api/products') return send(res, 200, { products: PRODUCTS });
    if (req.method === 'POST' && url.pathname === '/api/checkout') return await createCheckout(req, res);
    const order = /^\/api\/orders\/([0-9a-fA-F-]{36})$/.exec(url.pathname);
    if (req.method === 'GET' && order) return await getOrder(res, order[1]);
    if (req.method === 'POST' && url.pathname === '/api/webhooks/qasimha') return await webhook(req, res);
    send(res, 404, { error: 'NOT_FOUND' });
  } catch (error) {
    log('error', 'REQUEST_FAILED', { path: url.pathname, message: error?.message });
    send(res, 500, { error: 'INTERNAL_ERROR' });
  }
});

server.listen(PORT, process.env.HOST || '127.0.0.1', () => {
  log('info', 'DEMO_MERCHANT_SERVER_STARTED', {
    port: PORT,
    mode,
    api: qasimha.baseUrl,
    key: qasimha.maskedKey(),
    storeOrigin: STORE_ORIGIN,
  });
});
