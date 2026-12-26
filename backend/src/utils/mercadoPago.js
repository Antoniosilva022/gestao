const { createHmac, timingSafeEqual } = require('node:crypto');

const API_URL = 'https://api.mercadopago.com';

function accessToken() {
  const token = process.env.MERCADO_PAGO_ACCESS_TOKEN;
  if (!token) throw new Error('MERCADO_PAGO_ACCESS_TOKEN não configurado');
  return token;
}

function checkoutConfiguration() {
  accessToken();
  if (!process.env.MERCADO_PAGO_WEBHOOK_SECRET) {
    throw new Error('MERCADO_PAGO_WEBHOOK_SECRET não configurado');
  }
  const sandboxSetting = process.env.MERCADO_PAGO_SANDBOX?.trim().toLowerCase();
  if (sandboxSetting !== 'true' && sandboxSetting !== 'false') {
    throw new Error('Defina MERCADO_PAGO_SANDBOX como true para teste ou false para produção');
  }

  let frontend;
  let notification;
  try {
    frontend = new URL(process.env.FRONTEND_URL);
    notification = new URL(process.env.MERCADO_PAGO_NOTIFICATION_URL);
  } catch {
    throw new Error('Configure FRONTEND_URL e MERCADO_PAGO_NOTIFICATION_URL com URLs válidas');
  }
  if (!['http:', 'https:'].includes(frontend.protocol) || notification.protocol !== 'https:') {
    throw new Error('FRONTEND_URL deve usar HTTP/HTTPS e a URL do webhook deve usar HTTPS');
  }
  if (process.env.NODE_ENV === 'production' && frontend.protocol !== 'https:') {
    throw new Error('FRONTEND_URL deve usar HTTPS em produção');
  }

  return {
    frontendUrl: frontend.toString().replace(/\/$/, ''),
    notificationUrl: notification.toString(),
    sandbox: sandboxSetting === 'true',
  };
}

async function request(path, { method = 'GET', body, idempotencyKey } = {}) {
  const token = accessToken();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  let response;
  let result;
  try {
    response = await fetch(`${API_URL}${path}`, {
      method,
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(idempotencyKey ? { 'X-Idempotency-Key': idempotencyKey } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw new Error('Não foi possível conectar ao Mercado Pago');
  } finally {
    clearTimeout(timeout);
  }

  try {
    result = await response.json();
  } catch {
    if (response.ok) throw new Error('Mercado Pago retornou uma resposta inválida');
    result = {};
  }
  if (!response.ok) {
    throw new Error(`Mercado Pago respondeu com status ${response.status}`);
  }
  return result;
}

function createPreference(preference, idempotencyKey) {
  return request('/checkout/preferences', {
    method: 'POST',
    body: preference,
    idempotencyKey,
  });
}

function getPayment(paymentId) {
  return request(`/v1/payments/${encodeURIComponent(paymentId)}`);
}

function verifyWebhookSignature({ signature, requestId, dataId, secret }) {
  if (!signature || !requestId || !dataId || !secret) return false;

  const fields = Object.fromEntries(
    signature.split(',').map((field) => {
      const separator = field.indexOf('=');
      return separator < 0
        ? ['', '']
        : [field.slice(0, separator).trim(), field.slice(separator + 1).trim()];
    })
  );
  if (!/^\d+$/.test(fields.ts || '') || !/^[a-f0-9]{64}$/i.test(fields.v1 || '')) return false;

  const manifest = `id:${String(dataId).toLowerCase()};request-id:${requestId};ts:${fields.ts};`;
  const expected = createHmac('sha256', secret).update(manifest).digest();
  const received = Buffer.from(fields.v1, 'hex');
  return received.length === expected.length && timingSafeEqual(received, expected);
}

module.exports = { checkoutConfiguration, createPreference, getPayment, verifyWebhookSignature };
