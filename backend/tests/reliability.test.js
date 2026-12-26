const test = require('node:test');
const assert = require('node:assert/strict');

process.env.JWT_SECRET = 'test_secret';
process.env.DB_HOST = 'localhost';
process.env.DB_PORT = '5432';
process.env.DB_NAME = 'test';
process.env.DB_USER = 'test';
process.env.DB_PASSWORD = 'test';

const request = require('supertest');
const jwt = require('jsonwebtoken');
const { pool } = require('../src/config/database');
const app = require('../src/app');
const { addCalendarMonths, paymentState } = require('../src/utils/finance');

function authHeader(perfil = 'admin') {
  const token = jwt.sign({ id: 1, empresa_id: 1, perfil }, process.env.JWT_SECRET);
  return { Authorization: `Bearer ${token}` };
}

test('pagamento calcula saldo em centavos e preserva conta vencida em pagamento parcial', () => {
  assert.deepEqual(paymentState({
    total: '12.35',
    paid: '2.10',
    payment: '3.25',
    dueDate: '2025-01-01',
    today: '2025-01-02',
  }), { paid: 5.35, status: 'vencido' });
  assert.throws(() => paymentState({
    total: 10,
    paid: 9.99,
    payment: 0.02,
    dueDate: '2025-01-01',
    today: '2025-01-01',
  }), /excede/);
});

test('recorrência mensal mantém o dia original e limita no último dia do mês', () => {
  assert.equal(addCalendarMonths('2024-01-31', 1), '2024-02-29');
  assert.equal(addCalendarMonths('2024-01-31', 2), '2024-03-31');
  assert.equal(addCalendarMonths('2025-01-30', 1), '2025-02-28');
});

test('repetir uma venda com a mesma chave devolve a venda existente sem executar novas operações', async () => {
  const originalConnect = pool.connect;
  const queries = [];
  pool.connect = async () => ({
    query: async (sql) => {
      queries.push(sql);
      if (sql.includes('SELECT * FROM vendas WHERE empresa_id=$1 AND idempotency_key=$2')) {
        return { rows: [{ id: 42, empresa_id: 1, numero: 'VND-2025-000042' }] };
      }
      return { rows: [] };
    },
    release() {},
  });

  try {
    const response = await request(app)
      .post('/api/vendas')
      .set(authHeader())
      .set('Idempotency-Key', 'sale-request-42')
      .send({ itens: [{ produto_id: 1, quantidade: 1 }] });
    assert.equal(response.status, 200);
    assert.equal(response.body.id, 42);
    assert.equal(response.body.duplicado, true);
    assert.equal(queries.filter((sql) => sql.includes('INSERT INTO vendas')).length, 0);
    assert.equal(queries.filter((sql) => sql.includes('UPDATE estoque')).length, 0);
  } finally {
    pool.connect = originalConnect;
  }
});

test('repetir um pagamento com a mesma chave não cria novo lançamento', async () => {
  const originalConnect = pool.connect;
  const queries = [];
  pool.connect = async () => ({
    query: async (sql) => {
      queries.push(sql);
      if (sql.includes('SELECT * FROM contas WHERE id=$1 AND empresa_id=$2 FOR UPDATE')) {
        return { rows: [{ id: 7, empresa_id: 1, valor: '25.00', valor_pago: '10.00', status: 'pendente' }] };
      }
      if (sql.includes('SELECT * FROM pagamentos_contas WHERE empresa_id=$1 AND idempotency_key=$2')) {
        return { rows: [{ id: 11, conta_id: 7, valor: '10.00', idempotency_key: 'payment-7' }] };
      }
      return { rows: [] };
    },
    release() {},
  });

  try {
    const response = await request(app)
      .patch('/api/financeiro/7/pagar')
      .set(authHeader())
      .set('Idempotency-Key', 'payment-7')
      .send({ valor: 10 });
    assert.equal(response.status, 200);
    assert.equal(response.body.duplicado, true);
    assert.equal(response.body.pagamento_registrado.id, 11);
    assert.equal(queries.filter((sql) => sql.includes('INSERT INTO pagamentos_contas')).length, 0);
  } finally {
    pool.connect = originalConnect;
  }
});

test('pagamento parcial grava lançamento e atualiza o saldo na mesma transação', async () => {
  const originalConnect = pool.connect;
  const queries = [];
  pool.connect = async () => ({
    query: async (sql, params) => {
      queries.push({ sql, params });
      if (sql.includes('SELECT * FROM contas WHERE id=$1 AND empresa_id=$2 FOR UPDATE')) {
        return { rows: [{ id: 8, empresa_id: 1, valor: '50.00', valor_pago: '0.00', status: 'pendente', vencimento: '2030-01-01' }] };
      }
      if (sql.includes('SELECT COALESCE(SUM(valor), 0)::numeric(12,2) AS pago')) {
        return { rows: [{ pago: '0.00' }] };
      }
      if (sql.includes('SELECT CURRENT_DATE::text AS hoje')) {
        return { rows: [{ hoje: '2026-01-01' }] };
      }
      if (sql.includes('INSERT INTO pagamentos_contas')) {
        return { rows: [{ id: 22, conta_id: 8, valor: '20.00', idempotency_key: 'payment-8' }] };
      }
      if (sql.includes('UPDATE contas')) {
        assert.deepEqual(params.slice(0, 2), ['pendente', 20]);
        assert.equal(params[4], 8);
        assert.equal(params[5], 1);
        return { rows: [{ id: 8, valor: '50.00', valor_pago: '20.00', status: 'pendente' }] };
      }
      return { rows: [] };
    },
    release() {},
  });

  try {
    const response = await request(app)
      .patch('/api/financeiro/8/pagar')
      .set(authHeader())
      .set('Idempotency-Key', 'payment-8')
      .send({ valor: 20 });
    assert.equal(response.status, 200);
    assert.equal(response.body.valor_pago, '20.00');
    assert.equal(response.body.pagamento_registrado.id, 22);
    assert.equal(queries.filter(({ sql }) => sql.includes('INSERT INTO pagamentos_contas')).length, 1);
    assert.ok(queries.findIndex(({ sql }) => sql.includes('INSERT INTO pagamentos_contas')) < queries.findIndex(({ sql }) => sql.includes('UPDATE contas')));
  } finally {
    pool.connect = originalConnect;
  }
});

test('operador não pode cancelar contas nem estornar estoque', async () => {
  const originalConnect = pool.connect;
  pool.connect = async () => {
    throw new Error('Uma rota protegida não deve acessar o banco');
  };
  try {
    const conta = await request(app)
      .patch('/api/financeiro/7/cancelar')
      .set(authHeader('operador'));
    const estoque = await request(app)
      .post('/api/estoque/historico/3/estornar')
      .set(authHeader('operador'));
    const venda = await request(app)
      .put('/api/vendas/2')
      .set(authHeader('operador'))
      .send({ itens: [{ produto_id: 1, quantidade: 1 }] });
    assert.equal(conta.status, 403);
    assert.equal(estoque.status, 403);
    assert.equal(venda.status, 403);
  } finally {
    pool.connect = originalConnect;
  }
});

test('GET /ready responde com estado e mensagem de prontidão', async () => {
  const originalQuery = pool.query;
  pool.query = async () => ({ rows: [{ '?column?': 1 }] });
  try {
    const response = await request(app).get('/ready');
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, {
      status: 'ok',
      message: 'Servidor pronto para receber requisições',
    });
    assert.ok(response.headers['x-request-id']);
  } finally {
    pool.query = originalQuery;
  }
});
