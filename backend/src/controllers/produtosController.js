const { pool } = require('../config/database');
const { normalizeProductImage, productImageBytes } = require('../utils/productImage');

function normalizeCategoriaId(categoriaId) {
  return categoriaId === '' || categoriaId === undefined ? null : categoriaId;
}

function normalizeEstoqueValue(value) {
  if (value === '' || value === undefined || value === null) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function normalizeTexto(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function normalizePeso(value) {
  if (value === '' || value === undefined || value === null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

async function listar(req, res) {
  try {
    const empresaId = req.empresaId;
    const { search = '', ativo = 'true', categoria_id = '', fornecedor = '', estoque = '', ordem = '' } = req.query;
    const params = [empresaId, ativo === 'true'];
    let query = `SELECT p.id, p.empresa_id, p.nome, p.descricao, p.preco, p.custo, p.unidade,
              p.categoria_id, p.codigo, p.material, p.banho, p.tamanho, p.peso_gramas,
              CASE WHEN p.foto_url LIKE 'data:image/webp;base64,%' THEN NULL ELSE p.foto_url END AS foto_url,
              (p.foto_url LIKE 'data:image/webp;base64,%') AS tem_imagem,
              p.marca, p.fornecedor, p.codigo_barras, p.ativo, p.criado_em,
              c.nome as categoria_nome, COALESCE(e.quantidade, 0) as estoque_atual
             , COALESCE(e.quantidade_minima, 0) as quantidade_minima
       FROM produtos p
       LEFT JOIN categorias c ON c.id = p.categoria_id AND c.empresa_id = p.empresa_id
       LEFT JOIN estoque e ON e.produto_id = p.id AND e.empresa_id = p.empresa_id
       WHERE p.empresa_id = $1 AND p.ativo = $2`;

    if (search) {
      params.push(`%${search}%`);
      query += ` AND (p.nome ILIKE $${params.length} OR p.codigo ILIKE $${params.length} OR p.codigo_barras ILIKE $${params.length} OR p.marca ILIKE $${params.length})`;
    }
    if (categoria_id) {
      params.push(categoria_id);
      query += ` AND p.categoria_id = $${params.length}`;
    }
    if (fornecedor) {
      params.push(`%${fornecedor}%`);
      query += ` AND p.fornecedor ILIKE $${params.length}`;
    }
    if (estoque === 'baixo') query += ' AND COALESCE(e.quantidade, 0) <= COALESCE(e.quantidade_minima, 0)';
    if (estoque === 'normal') query += ' AND COALESCE(e.quantidade, 0) > COALESCE(e.quantidade_minima, 0)';

    const ordenacao = {
      nome: 'p.nome ASC',
      estoque: 'COALESCE(e.quantidade, 0) ASC',
      preco: 'p.preco DESC',
      margem: '(p.preco - COALESCE(p.custo, 0)) DESC',
    };
    query += ` ORDER BY ${ordenacao[ordem] || 'p.nome ASC'}`;

    const { rows } = await pool.query(
      query,
      params
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

async function buscar(req, res) {
  try {
    const empresaId = req.empresaId;
    const { rows } = await pool.query(
      `SELECT p.*, c.nome as categoria_nome, COALESCE(e.quantidade, 0) as estoque_atual
             , COALESCE(e.quantidade_minima, 0) as quantidade_minima
       FROM produtos p
       LEFT JOIN categorias c ON c.id = p.categoria_id AND c.empresa_id = p.empresa_id
       LEFT JOIN estoque e ON e.produto_id = p.id AND e.empresa_id = p.empresa_id
       WHERE p.id = $1 AND p.empresa_id = $2`,
      [req.params.id, empresaId]
    );
    if (!rows.length) return res.status(404).json({ error: 'Produto não encontrado' });
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

async function buscarPorCodigo(req, res) {
  try {
    const { rows } = await pool.query(
      `SELECT p.*, c.nome as categoria_nome, COALESCE(e.quantidade, 0) as estoque_atual,
              COALESCE(e.quantidade_minima, 0) as quantidade_minima
       FROM produtos p
       LEFT JOIN categorias c ON c.id = p.categoria_id AND c.empresa_id = p.empresa_id
       LEFT JOIN estoque e ON e.produto_id = p.id AND e.empresa_id = p.empresa_id
       WHERE UPPER(BTRIM(p.codigo)) = UPPER(BTRIM($1)) AND p.empresa_id = $2`,
      [req.params.codigo, req.empresaId]
    );
    if (!rows.length) return res.status(404).json({ error: 'Produto não encontrado' });
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

async function imagem(req, res) {
  try {
    const { rows: [produto] } = await pool.query(
      'SELECT foto_url FROM produtos WHERE id=$1 AND empresa_id=$2',
      [req.params.id, req.empresaId]
    );
    const bytes = productImageBytes(produto?.foto_url);
    if (!bytes) return res.status(404).json({ error: 'Imagem do produto não encontrada' });

    res.set('Cache-Control', 'private, no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    res.type('image/webp').send(bytes);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

async function criar(req, res) {
  const empresaId = req.empresaId;
  const { nome, descricao, preco, custo, unidade, categoria_id, codigo, estoque_atual, quantidade_minima, material, banho, tamanho, peso_gramas, foto_url, marca, fornecedor, codigo_barras } = req.body;
  const categoriaId = normalizeCategoriaId(categoria_id);
  const codigoNormalizado = normalizeTexto(codigo);
  const estoqueInicial = normalizeEstoqueValue(estoque_atual);
  const estoqueMinimo = normalizeEstoqueValue(quantidade_minima);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const fotoNormalizada = normalizeProductImage(foto_url);
    const { rows } = await client.query(
      `INSERT INTO produtos (empresa_id, nome, descricao, preco, custo, unidade, categoria_id, codigo, material, banho, tamanho, peso_gramas, foto_url, marca, fornecedor, codigo_barras)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
      [empresaId, nome, descricao, preco, custo, unidade, categoriaId, codigoNormalizado, normalizeTexto(material), normalizeTexto(banho), normalizeTexto(tamanho), normalizePeso(peso_gramas), fotoNormalizada, normalizeTexto(marca), normalizeTexto(fornecedor), normalizeTexto(codigo_barras)]
    );
    await client.query(
      'INSERT INTO estoque (empresa_id, produto_id, quantidade, quantidade_minima) VALUES ($1, $2, $3, $4)',
      [empresaId, rows[0].id, estoqueInicial, estoqueMinimo]
    );
    await client.query('COMMIT');
    res.status(201).json(rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(400).json({ error: err.message });
  } finally {
    client.release();
  }
}

async function atualizar(req, res) {
  const empresaId = req.empresaId;
  const { nome, descricao, preco, custo, unidade, categoria_id, codigo, ativo, estoque_atual, quantidade_minima, material, banho, tamanho, peso_gramas, foto_url, marca, fornecedor, codigo_barras } = req.body;
  const categoriaId = normalizeCategoriaId(categoria_id);
  const codigoNormalizado = normalizeTexto(codigo);
  const estoqueAtual = normalizeEstoqueValue(estoque_atual);
  const estoqueMinimo = normalizeEstoqueValue(quantidade_minima);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const fotoNormalizada = normalizeProductImage(foto_url);
    const { rows } = await client.query(
      `UPDATE produtos SET nome=$1, descricao=$2, preco=$3, custo=$4, unidade=$5, categoria_id=$6, codigo=$7, ativo=$8,
              material=$9, banho=$10, tamanho=$11, peso_gramas=$12,
              foto_url=CASE WHEN $19 THEN NULL ELSE COALESCE($13,foto_url) END,
              marca=$14, fornecedor=$15, codigo_barras=$16
       WHERE id=$17 AND empresa_id = $18 RETURNING *`,
      [nome, descricao, preco, custo, unidade, categoriaId, codigoNormalizado, ativo !== false, normalizeTexto(material), normalizeTexto(banho), normalizeTexto(tamanho), normalizePeso(peso_gramas), fotoNormalizada, normalizeTexto(marca), normalizeTexto(fornecedor), normalizeTexto(codigo_barras), req.params.id, empresaId, req.body.remover_foto === true]
    );
    if (!rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Produto não encontrado' });
    }
    await client.query(
      `UPDATE estoque
       SET quantidade = $1, quantidade_minima = $2, atualizado_em = NOW()
       WHERE produto_id = $3 AND empresa_id = $4`,
      [estoqueAtual, estoqueMinimo, req.params.id, empresaId]
    );
    await client.query('COMMIT');
    res.json(rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(400).json({ error: err.message });
  } finally {
    client.release();
  }
}

async function excluir(req, res) {
  try {
    await pool.query('UPDATE produtos SET ativo = false WHERE id = $1 AND empresa_id = $2', [req.params.id, req.empresaId]);
    res.json({ message: 'Produto desativado com sucesso' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

async function listarCategorias(req, res) {
  try {
    const { rows } = await pool.query('SELECT * FROM categorias WHERE empresa_id = $1 ORDER BY nome', [req.empresaId]);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

async function criarCategoria(req, res) {
  try {
    const { rows } = await pool.query(
      'INSERT INTO categorias (empresa_id, nome, descricao) VALUES ($1, $2, $3) RETURNING *',
      [req.empresaId, req.body.nome, req.body.descricao]
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
}

module.exports = { listar, buscar, buscarPorCodigo, imagem, criar, atualizar, excluir, listarCategorias, criarCategoria };
