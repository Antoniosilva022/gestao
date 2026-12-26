const { pool } = require('../config/database');
const { reportControllerError } = require('../utils/logger');

async function listar(req, res) {
  try {
    const { rows } = await pool.query(
      `SELECT e.*, p.nome as produto_nome, p.unidade, p.codigo, p.categoria_id,
              p.marca, p.fornecedor, p.custo, p.preco, c.nome as categoria_nome
       FROM estoque e JOIN produtos p ON p.id = e.produto_id
       LEFT JOIN categorias c ON c.id = p.categoria_id AND c.empresa_id = p.empresa_id
       WHERE e.empresa_id = $1 AND p.empresa_id = $1 AND p.ativo = true ORDER BY p.nome`,
      [req.empresaId]
    );
    res.json(rows);
  } catch (err) {
    reportControllerError(res, err, 'Não foi possível carregar o estoque');
  }
}

async function estoqueBaixo(req, res) {
  try {
    const { rows } = await pool.query(
      `SELECT e.*, p.nome as produto_nome, p.unidade
       FROM estoque e JOIN produtos p ON p.id = e.produto_id
       WHERE e.empresa_id = $1 AND p.empresa_id = $1 AND e.quantidade <= e.quantidade_minima AND p.ativo = true ORDER BY p.nome`,
      [req.empresaId]
    );
    res.json(rows);
  } catch (err) {
    reportControllerError(res, err, 'Não foi possível carregar os alertas de estoque');
  }
}

async function movimentar(req, res) {
  const empresaId = req.empresaId;
  const { produto_id, tipo, quantidade, motivo, observacao } = req.body;
  const quantidadeNormalizada = Number(quantidade);
  if (!produto_id || !['entrada', 'saida'].includes(tipo) || !Number.isFinite(quantidadeNormalizada) || quantidadeNormalizada <= 0) {
    return res.status(400).json({ error: 'Dados de movimentação inválidos' });
  }
  const motivoCompleto = [motivo, observacao].filter((valor) => String(valor || '').trim()).join(' - ').slice(0, 100);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (tipo === 'saida') {
      const { rows } = await client.query('SELECT quantidade FROM estoque WHERE produto_id = $1 AND empresa_id = $2 FOR UPDATE', [produto_id, empresaId]);
      if (!rows.length || rows[0].quantidade < quantidade) {
        throw new Error('Estoque insuficiente');
      }
    }
    const op = tipo === 'entrada' ? '+' : '-';
    await client.query(
      `UPDATE estoque SET quantidade = quantidade ${op} $1, atualizado_em = NOW() WHERE produto_id = $2 AND empresa_id = $3`,
      [quantidadeNormalizada, produto_id, empresaId]
    );
    const { rows } = await client.query(
      `INSERT INTO movimentacoes_estoque (empresa_id, produto_id, tipo, quantidade, motivo, usuario_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [empresaId, produto_id, tipo, quantidadeNormalizada, motivoCompleto || null, req.usuario.id]
    );
    await client.query('COMMIT');
    res.status(201).json(rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    reportControllerError(res, err, 'Não foi possível registrar a movimentação', 400);
  } finally {
    client.release();
  }
}

async function historico(req, res) {
  try {
    const empresaId = req.empresaId;
    const { produto_id, tipo, data_inicio, data_fim } = req.query;
    let query = `SELECT m.*, p.nome as produto_nome, u.nome as usuario_nome
                 FROM movimentacoes_estoque m
                 JOIN produtos p ON p.id = m.produto_id
                 LEFT JOIN usuarios u ON u.id = m.usuario_id
                 WHERE m.empresa_id = $1 AND p.empresa_id = $1`;
    const params = [empresaId];
    if (produto_id) { params.push(produto_id); query += ` AND m.produto_id = $${params.length}`; }
    if (tipo) { params.push(tipo); query += ` AND m.tipo = $${params.length}`; }
    if (data_inicio) { params.push(data_inicio); query += ` AND DATE(m.criado_em) >= $${params.length}`; }
    if (data_fim) { params.push(data_fim); query += ` AND DATE(m.criado_em) <= $${params.length}`; }
    query += ' ORDER BY m.criado_em DESC LIMIT 100';
    const { rows } = await pool.query(query, params);
    res.json(rows);
  } catch (err) {
    reportControllerError(res, err, 'Não foi possível carregar o histórico de estoque');
  }
}

async function estornar(req, res) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [movimento] } = await client.query(
      `SELECT * FROM movimentacoes_estoque
       WHERE id=$1 AND empresa_id=$2 AND COALESCE(estornado,false)=false
       FOR UPDATE`,
      [req.params.id, req.empresaId]
    );
    if (!movimento) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Movimentação não encontrada ou já estornada' });
    }

    if (movimento.tipo === 'entrada') {
      const { rows: [estoque] } = await client.query(
        'SELECT quantidade FROM estoque WHERE produto_id=$1 AND empresa_id=$2 FOR UPDATE',
        [movimento.produto_id, req.empresaId]
      );
      if (!estoque || Number(estoque.quantidade) < Number(movimento.quantidade)) {
        throw new Error('Estoque insuficiente para estornar esta entrada');
      }
    }

    const tipoEstorno = movimento.tipo === 'entrada' ? 'saida' : 'entrada';
    const operador = tipoEstorno === 'entrada' ? '+' : '-';
    await client.query(
      `UPDATE estoque SET quantidade=quantidade ${operador} $1, atualizado_em=NOW()
       WHERE produto_id=$2 AND empresa_id=$3`,
      [movimento.quantidade, movimento.produto_id, req.empresaId]
    );
    const { rowCount } = await client.query(
      'UPDATE movimentacoes_estoque SET estornado=true WHERE id=$1 AND empresa_id=$2 AND COALESCE(estornado,false)=false',
      [movimento.id, req.empresaId]
    );
    if (!rowCount) throw new Error('Movimentação já estornada');
    const { rows: [novo] } = await client.query(
      `INSERT INTO movimentacoes_estoque
       (empresa_id, produto_id, tipo, quantidade, motivo, usuario_id)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [req.empresaId, movimento.produto_id, tipoEstorno, movimento.quantidade, `Estorno da movimentação #${movimento.id}`, req.usuario.id]
    );
    await client.query('COMMIT');
    res.status(201).json(novo);
  } catch (err) {
    await client.query('ROLLBACK');
    reportControllerError(res, err, 'Não foi possível estornar a movimentação', 400);
  } finally {
    client.release();
  }
}

module.exports = { listar, estoqueBaixo, movimentar, historico, estornar };
