const { pool } = require('../config/database');

async function listar(req, res) {
  try {
    const empresaId = req.empresaId;
    const { tipo, status, data_inicio, data_fim, busca, vencimento, ordem } = req.query;
    let query = `SELECT c.*, cl.nome as cliente_nome FROM contas c LEFT JOIN clientes cl ON cl.id = c.cliente_id AND cl.empresa_id = c.empresa_id WHERE c.empresa_id = $1`;
    const params = [empresaId];
    await pool.query(`UPDATE contas SET status='vencido' WHERE empresa_id=$1 AND status='pendente' AND vencimento<CURRENT_DATE AND COALESCE(valor_pago,0)<valor`, [empresaId]);
    if (tipo) { params.push(tipo); query += ` AND c.tipo = $${params.length}`; }
    if (status) { params.push(status); query += ` AND c.status = $${params.length}`; }
    if (data_inicio) { params.push(data_inicio); query += ` AND c.vencimento >= $${params.length}`; }
    if (data_fim) { params.push(data_fim); query += ` AND c.vencimento <= $${params.length}`; }
    if (busca) { params.push(`%${busca}%`); query += ` AND (c.descricao ILIKE $${params.length} OR COALESCE(c.categoria,'') ILIKE $${params.length} OR COALESCE(cl.nome,'') ILIKE $${params.length})`; }
    if (vencimento === 'hoje') query += ' AND c.vencimento=CURRENT_DATE';
    if (vencimento === 'proximos') query += ' AND c.vencimento BETWEEN CURRENT_DATE AND CURRENT_DATE+INTERVAL \'7 days\'';
    if (vencimento === 'atrasadas') query += ' AND c.vencimento<CURRENT_DATE';
    const ordens = { vencimento: 'c.vencimento ASC', valor: 'c.valor DESC', descricao: 'c.descricao ASC' };
    query += ` ORDER BY ${ordens[ordem] || 'c.vencimento ASC'}`;
    const { rows } = await pool.query(query, params);
    res.json(rows);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
}

async function criar(req, res) {
  const empresaId = req.empresaId;
  const { tipo, descricao, valor, vencimento, categoria, cliente_id, funcionario_id, observacoes, recorrente, parcelas = 1, intervalo_dias = 30 } = req.body;
  try {
    const quantidade = recorrente ? Math.min(Math.max(Number(parcelas || 1), 1), 60) : 1;
    const intervalos = Math.min(Math.max(Number(intervalo_dias || 30), 1), 365);
    const criadas = [];
    let origemId = null;
    for (let index = 0; index < quantidade; index += 1) {
      const data = new Date(`${vencimento}T12:00:00`);
      data.setDate(data.getDate() + index * intervalos);
      const vencimentoConta = data.toISOString().slice(0, 10);
      const { rows: [conta] } = await pool.query(
        `INSERT INTO contas (empresa_id, tipo, descricao, valor, vencimento, categoria, cliente_id, funcionario_id, observacoes, recorrente, intervalo_dias, conta_origem_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
        [empresaId, tipo, quantidade > 1 ? `${descricao} (${index + 1}/${quantidade})` : descricao, valor, vencimentoConta, categoria, cliente_id || null, funcionario_id || null, observacoes, quantidade > 1, intervalos, origemId]
      );
      if (index === 0) origemId = conta.id;
      criadas.push(conta);
    }
    res.status(201).json(quantidade === 1 ? criadas[0] : criadas);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
}

async function pagar(req, res) {
  try {
    const valorInformado = Number(req.body?.valor);
    const formaPagamento = req.body?.forma_pagamento || null;
    const dataPagamento = req.body?.data_pagamento || null;
    if (!Number.isFinite(valorInformado) || valorInformado <= 0) {
      return res.status(400).json({ error: 'Informe um valor de pagamento maior que zero' });
    }
    if (dataPagamento && !/^\d{4}-\d{2}-\d{2}$/.test(dataPagamento)) {
      return res.status(400).json({ error: 'Data do pagamento inválida' });
    }
    const { rows: [conta] } = await pool.query(
      'SELECT * FROM contas WHERE id=$1 AND empresa_id=$2',
      [req.params.id, req.empresaId]
    );
    if (!conta) return res.status(404).json({ error: 'Conta não encontrada' });
    if (conta.status === 'cancelado') return res.status(400).json({ error: 'Conta cancelada não pode ser paga' });

    const valorTotal = Number(conta.valor || 0);
    const valorAtual = Number(conta.valor_pago || 0);
    const saldoAtual = Math.max(0, valorTotal - valorAtual);

    if (valorInformado > saldoAtual) {
      return res.status(400).json({
        error: `O valor informado excede o saldo da conta (${saldoAtual.toFixed(2).replace('.', ',')})`,
      });
    }

    const valorPago = Math.min(valorAtual + valorInformado, valorTotal);
    let novoStatus = 'pendente';
    if (valorPago >= valorTotal) {
      novoStatus = 'pago';
    } else if (conta.vencimento) {
      const vencimentoIso = conta.vencimento instanceof Date
        ? conta.vencimento.toISOString().slice(0, 10)
        : String(conta.vencimento).slice(0, 10);
      if (new Date(`${vencimentoIso}T23:59:59`) < new Date()) {
        novoStatus = 'vencido';
      }
    }

    const dataEfetiva = dataPagamento || new Date().toISOString().slice(0, 10);
    const { rows } = await pool.query(
      `UPDATE contas
       SET status=$1, valor_pago=$2,
           pagamento=$5::date,
           forma_pagamento=COALESCE($6,forma_pagamento)
       WHERE id=$3 AND empresa_id=$4 RETURNING *`,
      [novoStatus, valorPago, req.params.id, req.empresaId, dataEfetiva, formaPagamento]
    );
    if (!rows.length) return res.status(404).json({ error: 'Conta não encontrada' });
    res.json(rows[0]);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
}

async function cancelar(req, res) {
  try {
    const { rows } = await pool.query(
      `UPDATE contas SET status = 'cancelado' WHERE id = $1 AND empresa_id = $2 RETURNING *`,
      [req.params.id, req.empresaId]
    );
    if (!rows.length) return res.status(404).json({ error: 'Conta não encontrada' });
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

async function atualizar(req, res) {
  try {
    const { descricao, valor, vencimento, categoria, cliente_id, funcionario_id, observacoes } = req.body;
    const { rows } = await pool.query(
      `UPDATE contas SET descricao=$1, valor=$2, vencimento=$3, categoria=$4,
                        cliente_id=$5, funcionario_id=$6, observacoes=$7
       WHERE id=$8 AND empresa_id=$9 AND status!='pago' AND status!='cancelado'
       RETURNING *`,
      [descricao, valor, vencimento, categoria || null, cliente_id || null, funcionario_id || null, observacoes || null, req.params.id, req.empresaId]
    );
    if (!rows.length) return res.status(400).json({ error: 'Conta paga/cancelada não pode ser editada' });
    res.json(rows[0]);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
}

async function reagendar(req, res) {
  try {
    const { vencimento } = req.body;
    if (!vencimento) return res.status(400).json({ error: 'Informe o novo vencimento' });
    const { rows } = await pool.query(
      `UPDATE contas SET vencimento=$1,
         status=CASE WHEN $1::date<CURRENT_DATE THEN 'vencido' ELSE 'pendente' END
       WHERE id=$2 AND empresa_id=$3 AND status!='pago' AND status!='cancelado'
       RETURNING *`,
      [vencimento, req.params.id, req.empresaId]
    );
    if (!rows.length) return res.status(404).json({ error: 'Conta não encontrada ou não pode ser reagendada' });
    res.json(rows[0]);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
}

async function estornar(req, res) {
  try {
    const { rows } = await pool.query(
      `UPDATE contas SET status='pendente', valor_pago=0, pagamento=NULL, forma_pagamento=NULL
       WHERE id=$1 AND empresa_id=$2 AND status='pago' RETURNING *`,
      [req.params.id, req.empresaId]
    );
    if (!rows.length) return res.status(404).json({ error: 'Somente conta paga pode ser estornada' });
    res.json(rows[0]);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
}

async function resumo(req, res) {
  try {
    await pool.query(
      `UPDATE contas
       SET status='vencido'
       WHERE empresa_id=$1
         AND status='pendente'
         AND vencimento<CURRENT_DATE
         AND COALESCE(valor_pago,0)<valor`,
      [req.empresaId]
    );
    const { rows } = await pool.query(`
      SELECT
        SUM(CASE WHEN tipo='receber' AND status IN ('pendente','vencido') THEN valor-COALESCE(valor_pago,0) ELSE 0 END) as total_receber,
        SUM(CASE WHEN tipo='pagar' AND status IN ('pendente','vencido') THEN valor-COALESCE(valor_pago,0) ELSE 0 END) as total_pagar,
        SUM(CASE WHEN tipo='receber' AND status='pago' AND pagamento >= DATE_TRUNC('month', NOW()) THEN valor_pago ELSE 0 END) as recebido_mes,
        SUM(CASE WHEN tipo='pagar' AND status='pago' AND pagamento >= DATE_TRUNC('month', NOW()) THEN valor_pago ELSE 0 END) as pago_mes,
        SUM(CASE WHEN tipo='receber' AND status='vencido' THEN valor-COALESCE(valor_pago,0) ELSE 0 END) as receber_vencido,
        SUM(CASE WHEN tipo='pagar' AND status='vencido' THEN valor-COALESCE(valor_pago,0) ELSE 0 END) as pagar_vencido,
        COUNT(*) FILTER (WHERE status='vencido')::int as contas_vencidas,
        COUNT(*) FILTER (WHERE status='pendente' AND vencimento=CURRENT_DATE)::int as vencem_hoje,
        COUNT(*) FILTER (WHERE status='pendente' AND vencimento BETWEEN CURRENT_DATE AND CURRENT_DATE+INTERVAL '7 days')::int as vencem_7_dias
      FROM contas
      WHERE empresa_id = $1
    `, [req.empresaId]);
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

async function fluxo(req, res) {
  try {
    const { data_inicio, data_fim } = req.query;
    const params = [req.empresaId];
    let where = 'WHERE empresa_id=$1';
    if (data_inicio) { params.push(data_inicio); where += ` AND pagamento>= $${params.length}`; }
    if (data_fim) { params.push(data_fim); where += ` AND pagamento<= $${params.length}`; }
    const { rows } = await pool.query(
      `SELECT COALESCE(to_char(pagamento,'YYYY-MM-DD'),'') as data,
              tipo,
              SUM(COALESCE(valor_pago,valor))::numeric(12,2) as valor
       FROM contas ${where} AND status='pago'
       GROUP BY pagamento,tipo
       ORDER BY pagamento`,
      params
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

module.exports = { listar, criar, pagar, cancelar, atualizar, reagendar, estornar, resumo, fluxo };
