const test = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');

process.env.JWT_SECRET = 'test_secret';
process.env.DB_HOST = 'localhost';
process.env.DB_PORT = '5432';
process.env.DB_NAME = 'test';
process.env.DB_USER = 'test';
process.env.DB_PASSWORD = 'test';
process.env.MERCADO_PAGO_ACCESS_TOKEN = 'TEST-test_access_token';
process.env.MERCADO_PAGO_WEBHOOK_SECRET = 'test_webhook_secret';
process.env.MERCADO_PAGO_SANDBOX = 'true';
process.env.FRONTEND_URL = 'https://store.example';
process.env.MERCADO_PAGO_NOTIFICATION_URL = 'https://api.example/api/mercado-pago/webhook';

const request = require('supertest');
const jwt = require('jsonwebtoken');
const { pool } = require('../src/config/database');
const app = require('../src/app');
const { checkoutConfiguration, verifyWebhookSignature } = require('../src/utils/mercadoPago');

function authHeader(perfil = 'admin') {
  const token = jwt.sign({ id: 1, empresa_id: 1, perfil }, process.env.JWT_SECRET);
  return { Authorization: `Bearer ${token}` };
}

function signatureFor(dataId, requestId, timestamp = '1787180000') {
  const manifest = `id:${dataId};request-id:${requestId};ts:${timestamp};`;
  const digest = createHmac('sha256', process.env.MERCADO_PAGO_WEBHOOK_SECRET)
    .update(manifest)
    .digest('hex');
  return `ts=${timestamp},v1=${digest}`;
}

test('verifies Mercado Pago webhook signatures and rejects altered IDs', () => {
  const signature = signatureFor('9001', 'request-1');
  assert.equal(verifyWebhookSignature({
    signature,
    requestId: 'request-1',
    dataId: '9001',
    secret: process.env.MERCADO_PAGO_WEBHOOK_SECRET,
  }), true);
  assert.equal(verifyWebhookSignature({
    signature,
    requestId: 'request-1',
    dataId: '9002',
    secret: process.env.MERCADO_PAGO_WEBHOOK_SECRET,
  }), false);
});

test('uses explicit sandbox mode for APP_USR credentials and requires it to be configured', () => {
  const originalToken = process.env.MERCADO_PAGO_ACCESS_TOKEN;
  const originalSandbox = process.env.MERCADO_PAGO_SANDBOX;
  process.env.MERCADO_PAGO_ACCESS_TOKEN = 'APP_USR-test_access_token';

  try {
    process.env.MERCADO_PAGO_SANDBOX = 'true';
    assert.equal(checkoutConfiguration().sandbox, true);
    process.env.MERCADO_PAGO_SANDBOX = 'false';
    assert.equal(checkoutConfiguration().sandbox, false);
    delete process.env.MERCADO_PAGO_SANDBOX;
    assert.throws(() => checkoutConfiguration(), /MERCADO_PAGO_SANDBOX/);
  } finally {
    process.env.MERCADO_PAGO_ACCESS_TOKEN = originalToken;
    process.env.MERCADO_PAGO_SANDBOX = originalSandbox;
  }
});

test('creates a hosted checkout using the saved sale total and returns the Mercado Pago URL', async () => {
  const originalConnect = pool.connect;
  const originalQuery = pool.query;
  const originalFetch = global.fetch;
  let preferenceBody;
  pool.connect = async () => ({
    query: async (sql) => {
      if (sql.includes('FROM vendas WHERE id=$1 AND empresa_id=$2 FOR UPDATE')) {
        return { rows: [{ id: 22, numero: 'VND-2026-000022', empresa_id: 1, total: '45.50', status: 'aberta', forma_pagamento: 'Mercado Pago' }] };
      }
      if (sql.includes('FROM contas') && sql.includes('FOR UPDATE')) {
        return { rows: [{ id: 32, valor: '45.50', valor_pago: 0, status: 'pendente' }] };
      }
      if (sql.includes("status='pending'")) return { rows: [] };
      if (sql.includes("status IN ('approved', 'approved_review')")) return { rows: [] };
      if (sql.includes('INSERT INTO pagamentos_online')) return { rows: [{ id: 51 }] };
      return { rows: [] };
    },
    release() {},
  });
  pool.query = async (sql, params) => {
    if (sql.includes("SET preference_id=$1, checkout_url=$2, status='pending'")) {
      assert.deepEqual(params, ['preference-51', 'https://sandbox.mercadopago.com.br/checkout/51', 51, 1]);
    }
    return { rows: [] };
  };
  global.fetch = async (url, options) => {
    assert.equal(url, 'https://api.mercadopago.com/checkout/preferences');
    assert.equal(options.headers.Authorization, 'Bearer TEST-test_access_token');
    preferenceBody = JSON.parse(options.body);
    return {
      ok: true,
      status: 201,
      json: async () => ({
        id: 'preference-51',
        init_point: 'https://www.mercadopago.com.br/checkout/51',
        sandbox_init_point: 'https://sandbox.mercadopago.com.br/checkout/51',
      }),
    };
  };

  try {
    const response = await request(app)
      .post('/api/mercado-pago/vendas/22/checkout')
      .set(authHeader());
    assert.equal(response.status, 200);
    assert.equal(response.body.checkout_url, 'https://sandbox.mercadopago.com.br/checkout/51');
    assert.equal(preferenceBody.items[0].unit_price, 45.5);
    assert.equal(preferenceBody.items[0].currency_id, 'BRL');
    assert.match(preferenceBody.external_reference, /^MP-1-22-/);
    assert.equal(preferenceBody.notification_url, process.env.MERCADO_PAGO_NOTIFICATION_URL);
  } finally {
    pool.connect = originalConnect;
    pool.query = originalQuery;
    global.fetch = originalFetch;
  }
});

test('creates payment through the compatibility endpoint using the saved sale total', async () => {
  const originalConnect = pool.connect;
  const originalQuery = pool.query;
  const originalFetch = global.fetch;
  let preferenceBody;
  pool.connect = async () => ({
    query: async (sql) => {
      if (sql.includes('FROM vendas WHERE id=$1 AND empresa_id=$2 FOR UPDATE')) {
        return { rows: [{ id: 22, numero: 'VND-2026-000022', empresa_id: 1, total: '45.50', status: 'aberta', forma_pagamento: 'Mercado Pago' }] };
      }
      if (sql.includes('FROM contas') && sql.includes('FOR UPDATE')) {
        return { rows: [{ id: 32, valor: '45.50', valor_pago: 0, status: 'pendente' }] };
      }
      if (sql.includes("status='pending'")) return { rows: [] };
      if (sql.includes("status IN ('approved', 'approved_review')")) return { rows: [] };
      if (sql.includes('INSERT INTO pagamentos_online')) return { rows: [{ id: 51 }] };
      return { rows: [] };
    },
    release() {},
  });
  pool.query = async () => ({ rows: [] });
  global.fetch = async (_url, options) => {
    preferenceBody = JSON.parse(options.body);
    return {
      ok: true,
      status: 201,
      json: async () => ({
        id: 'preference-51',
        init_point: 'https://www.mercadopago.com.br/checkout/51',
        sandbox_init_point: 'https://sandbox.mercadopago.com.br/checkout/51',
      }),
    };
  };

  try {
    const response = await request(app)
      .post('/api/pagamentos/criar')
      .set(authHeader())
      .send({ venda_id: 22, preco: 0.01 });
    assert.equal(response.status, 200);
    assert.equal(response.body.checkout_url, 'https://sandbox.mercadopago.com.br/checkout/51');
    assert.equal(preferenceBody.items[0].unit_price, 45.5);
  } finally {
    pool.connect = originalConnect;
    pool.query = originalQuery;
    global.fetch = originalFetch;
  }
});

test('approved webhook payment is recorded once and closes the sale', async () => {
  const originalConnect = pool.connect;
  const originalFetch = global.fetch;
  const queries = [];
  let ledgerExists = false;
  pool.connect = async () => ({
    query: async (sql, params) => {
      queries.push({ sql, params });
      if (sql.includes("WHERE provider='mercadopago' AND external_reference=$1")) {
        return { rows: [{ id: 51, empresa_id: 1, venda_id: 22, conta_id: 32, valor: '45.50', status: 'pending' }] };
      }
      if (sql.includes('AND payment_id=$1 AND id<>$2')) return { rows: [] };
      if (sql.includes('FROM vendas WHERE id=$1 AND empresa_id=$2 FOR UPDATE')) {
        return { rows: [{ id: 22, status: 'aberta' }] };
      }
      if (sql.includes('FROM contas WHERE id=$1 AND empresa_id=$2 FOR UPDATE')) {
        return { rows: [{ id: 32, empresa_id: 1, valor: '45.50', valor_pago: 0, status: 'pendente', vencimento: '2030-01-01' }] };
      }
      if (sql.includes('FROM pagamentos_contas WHERE empresa_id=$1 AND idempotency_key=$2')) {
        return { rows: ledgerExists ? [{ id: 61 }] : [] };
      }
      if (sql.includes('COALESCE(SUM(valor),0)::numeric(12,2) AS pago')) return { rows: [{ pago: '0.00' }] };
      if (sql.includes('SELECT CURRENT_DATE::text AS hoje')) return { rows: [{ hoje: '2026-01-01' }] };
      if (sql.includes('INSERT INTO pagamentos_contas')) ledgerExists = true;
      return { rows: [] };
    },
    release() {},
  });
  global.fetch = async (url) => {
    assert.equal(url, 'https://api.mercadopago.com/v1/payments/9001');
    return {
      ok: true,
      status: 200,
      json: async () => ({
        id: 9001,
        status: 'approved',
        currency_id: 'BRL',
        transaction_amount: 45.5,
        transaction_amount_refunded: 0,
        external_reference: 'MP-1-22-reference',
      }),
    };
  };
  const requestId = 'payment-webhook-1';
  const signature = signatureFor('9001', requestId);

  try {
    const response = await request(app)
      .post('/api/mercado-pago/webhook?type=payment&data.id=9001')
      .set('x-request-id', requestId)
      .set('x-signature', signature)
      .send({ type: 'payment', data: { id: '9001' } });
    assert.equal(response.status, 200);
    const duplicateResponse = await request(app)
      .post('/api/pagamentos/webhook?type=payment&data.id=9001')
      .set('x-request-id', requestId)
      .set('x-signature', signature)
      .send({ type: 'payment', data: { id: '9001' } });
    assert.equal(duplicateResponse.status, 200);
    assert.equal(queries.filter(({ sql }) => sql.includes('INSERT INTO pagamentos_contas')).length, 1);
    assert.ok(queries.some(({ sql }) => sql.includes('INSERT INTO pagamentos_contas')));
    assert.ok(queries.some(({ sql }) => sql.includes("UPDATE vendas SET status='fechada'")));
    assert.ok(queries.some(({ sql }) => sql.includes("UPDATE contas SET status=$1")));
  } finally {
    pool.connect = originalConnect;
    global.fetch = originalFetch;
  }
});

test('rejects webhook requests with an invalid signature before querying the provider', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => {
    throw new Error('Provider must not be contacted for an invalid webhook');
  };
  try {
    const response = await request(app)
      .post('/api/mercado-pago/webhook?type=payment&data.id=9001')
      .set('x-request-id', 'request-2')
      .set('x-signature', 'ts=1,v1=invalid')
      .send({ type: 'payment', data: { id: '9001' } });
    assert.equal(response.status, 401);
  } finally {
    global.fetch = originalFetch;
  }
});

test('full Mercado Pago refunds create a compensating financial entry', async () => {
  const originalConnect = pool.connect;
  const originalFetch = global.fetch;
  const queries = [];
  pool.connect = async () => ({
    query: async (sql, params) => {
      queries.push({ sql, params });
      if (sql.includes("WHERE provider='mercadopago' AND external_reference=$1")) {
        return { rows: [{ id: 51, empresa_id: 1, venda_id: 22, conta_id: 32, valor: '45.50', status: 'approved' }] };
      }
      if (sql.includes('AND payment_id=$1 AND id<>$2')) return { rows: [] };
      if (sql.includes('WHERE empresa_id=$1 AND idempotency_key=$2 AND valor>0')) {
        return { rows: [{ id: 61, conta_id: 32, valor: '45.50' }] };
      }
      if (sql.includes('SELECT id FROM pagamentos_contas WHERE reverte_pagamento_id=$1')) return { rows: [] };
      if (sql.includes('SELECT * FROM contas WHERE id=$1 AND empresa_id=$2 FOR UPDATE')) {
        return { rows: [{ id: 32, empresa_id: 1, valor: '45.50', vencimento: '2030-01-01' }] };
      }
      if (sql.includes('AS valor_pago')) return { rows: [{ valor_pago: '0.00', ultimo_pagamento: null, forma_pagamento: null }] };
      if (sql.includes('SELECT CURRENT_DATE::text AS hoje')) return { rows: [{ hoje: '2026-01-01' }] };
      return { rows: [] };
    },
    release() {},
  });
  global.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      id: 9002,
      status: 'refunded',
      external_reference: 'MP-1-22-reference',
    }),
  });
  const requestId = 'payment-refund-1';

  try {
    const response = await request(app)
      .post('/api/mercado-pago/webhook?type=payment&data.id=9002')
      .set('x-request-id', requestId)
      .set('x-signature', signatureFor('9002', requestId))
      .send({ type: 'payment', data: { id: '9002' } });
    assert.equal(response.status, 200);
    const reversal = queries.find(({ sql }) => sql.includes('INSERT INTO pagamentos_contas'));
    assert.deepEqual(reversal.params.slice(0, 3), [1, 32, -45.5]);
    assert.equal(reversal.params[4], 61);
    assert.ok(queries.some(({ sql }) => sql.includes('UPDATE contas SET status=$1')));
  } finally {
    pool.connect = originalConnect;
    global.fetch = originalFetch;
  }
});
