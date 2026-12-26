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
const { MAX_IMAGE_BYTES, normalizeProductImage } = require('../src/utils/productImage');

function authHeader() {
  const token = jwt.sign({ id: 1, empresa_id: 1, perfil: 'admin' }, process.env.JWT_SECRET);
  return { Authorization: `Bearer ${token}` };
}

function webpDataUrl(bytes = Buffer.from('RIFF0000WEBP')) {
  return `data:image/webp;base64,${bytes.toString('base64')}`;
}

test('normalizeProductImage accepts valid WebP data and URL values', () => {
  const image = webpDataUrl();
  assert.equal(normalizeProductImage(image), image);
  assert.equal(normalizeProductImage('https://example.com/product.webp'), 'https://example.com/product.webp');
  assert.equal(normalizeProductImage(''), null);
});

test('normalizeProductImage rejects malformed and oversized embedded images', () => {
  assert.throws(() => normalizeProductImage('data:image/png;base64,aGVsbG8='), /WebP válida/);
  assert.throws(() => normalizeProductImage(webpDataUrl(Buffer.from('not-webp!'))), /inválida/);

  const oversized = Buffer.alloc(MAX_IMAGE_BYTES + 1);
  oversized.write('RIFF', 0);
  oversized.write('WEBP', 8);
  assert.throws(() => normalizeProductImage(webpDataUrl(oversized)), /ultrapassa/);
});

test('GET /api/produtos omits embedded image data but reports its availability', async () => {
  const originalQuery = pool.query;
  const image = webpDataUrl();
  pool.query = async (sql) => {
    assert.doesNotMatch(sql, /SELECT p\.\*/);
    return {
      rows: [{
        id: 4,
        nome: 'Anel',
        foto_url: null,
        tem_imagem: true,
        estoque_atual: '2',
      }],
    };
  };

  try {
    const response = await request(app).get('/api/produtos').set(authHeader());
    assert.equal(response.status, 200);
    assert.equal(response.body[0].foto_url, null);
    assert.equal(response.body[0].tem_imagem, true);
    assert.equal(JSON.stringify(response.body).includes(image), false);
  } finally {
    pool.query = originalQuery;
  }
});

test('GET /api/produtos/:id/imagem serves the stored image for the authenticated tenant', async () => {
  const originalQuery = pool.query;
  const image = webpDataUrl();
  const bytes = Buffer.from(image.split(',')[1], 'base64');
  pool.query = async (_sql, params) => {
    assert.deepEqual(params, ['4', 1]);
    return { rows: [{ foto_url: image }] };
  };

  try {
    const response = await request(app).get('/api/produtos/4/imagem').set(authHeader());
    assert.equal(response.status, 200);
    assert.match(response.headers['content-type'], /^image\/webp/);
    assert.deepEqual(response.body, bytes);
  } finally {
    pool.query = originalQuery;
  }
});
