const { pool } = require('../config/database');
const { addCalendarMonths, paymentState } = require('../utils/finance');
const { reportControllerError } = require('../utils/logger');

async function listar(req, res) {
  try {
    const empresaId = req.empresaId;
    const { tipo, status, data_inicio, data_fim, busca, vencimento, ordem } = req.query;
    let query = `SELECT c.*, cl.nome as cliente_nome,
      COALESCE((
        SELECT json_agg(json_build_object(
          'id', p.id, 'valor', p.valor, 'data_pagamento', p.data_pagamento,
          'forma_pagamento', p.forma_pagamento, 'observacoes', p.observacoes,
          'reverte_pagamento_id', p.reverte_pagamento_id
        ) ORDER BY p.data_pagamento DESC, p.id DESC)
        FROM pagamentos_contas p
        WHERE p.conta_id = c.id AND p.empresa_id = c.empresa_id
      ), '[]'::json) AS pagamentos
      FROM contas c LEFT JOIN clientes cl ON cl.id = c.cliente_id AND cl.empresa_id = c.empresa_id WHERE c.empresa_id = $1`;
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
    reportControllerError(res, err, 'Não foi possível carregar as contas');
  }
}

async function criar(req, res) {
  const empresaId = req.empresaId;
  const { tipo, descricao, valor, vencimento, categoria, cliente_id, funcionario_id, observacoes, recorrente, parcelas = 1, intervalo_dias = 30, recorrencia_tipo = 'dias' } = req.body;
  const repeticoes = Number(parcelas);
  const intervalos = Number(intervalo_dias);
  if (recorrente && (!Number.isInteger(repeticoes) || repeticoes < 1 || repeticoes > 60)) {
    return res.status(400).json({ error: 'Informe de 1 a 60 repetições' });
  }
  if (recorrencia_tipo === 'dias' && (!Number.isInteger(intervalos) || intervalos < 1 || intervalos > 365)) {
    return res.status(400).json({ error: 'Intervalo deve ser de 1 a 365 dias' });
  }
  const quantidade = recorrente ? repeticoes : 1;
  if (!['dias', 'meses'].includes(recorrencia_tipo)) {
    return res.status(400).json({ error: 'Tipo de recorrência inválido' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const criadas = [];
    let origemId = null;
    for (let index = 0; index < quantidade; index += 1) {
      let vencimentoConta;
      if (recorrencia_tipo === 'meses') {
        vencimentoConta = addCalendarMonths(vencimento, index);
      } else {
        const data = new Date(`${vencimento}T12:00:00Z`);
        data.setUTCDate(data.getUTCDate() + index * intervalos);
        vencimentoConta = data.toISOString().slice(0, 10);
      }
      const { rows: [conta] } = await client.query(
        `INSERT INTO contas (empresa_id, tipo, descricao, valor, vencimento, categoria, cliente_id, funcionario_id, observacoes, recorrente, intervalo_dias, recorrencia_tipo, conta_origem_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
        [empresaId, tipo, quantidade > 1 ? `${descricao} (${index + 1}/${quantidade})` : descricao, valor, vencimentoConta, categoria, cliente_id || null, funcionario_id || null, observacoes, quantidade > 1, recorrencia_tipo === 'dias' ? intervalos : null, recorrencia_tipo, origemId]
      );
      if (index === 0) origemId = conta.id;
      criadas.push(conta);
    }
    await client.query('COMMIT');
    res.status(201).json(quantidade === 1 ? criadas[0] : criadas);
  } catch (err) {
    await client.query('ROLLBACK');
    reportControllerError(res, err, 'Não foi possível criar a conta', 400);
  } finally {
    client.release();
  }
}

async function pagar(req, res) {
  const valorInformado = Number(req.body?.valor);
  const formaPagamento = req.body?.forma_pagamento || null;
  const dataPagamento = req.body?.data_pagamento || null;
  const idempotencyKey = req.get('Idempotency-Key') || req.body?.idempotency_key || null;
  if (!Number.isFinite(valorInformado) || valorInformado <= 0) {
    return res.status(400).json({ error: 'Informe um valor de pagamento maior que zero' });
  }
  if (idempotencyKey && (typeof idempotencyKey !== 'string' || idempotencyKey.length > 100)) {
    return res.status(400).json({ error: 'Chave de idempotência inválida' });
  }
  if (dataPagamento && !/^\d{4}-\d{2}-\d{2}$/.test(dataPagamento)) {
    return res.status(400).json({ error: 'Data do pagamento inválida' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [conta] } = await client.query(
      'SELECT * FROM contas WHERE id=$1 AND empresa_id=$2 FOR UPDATE',
      [req.params.id, req.empresaId]
    );
    if (!conta) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Conta não encontrada' });
    }

    if (idempotencyKey) {
      const { rows: [existing] } = await client.query(
        'SELECT * FROM pagamentos_contas WHERE empresa_id=$1 AND idempotency_key=$2',
        [req.empresaId, idempotencyKey]
      );
      if (existing) {
        if (Number(existing.conta_id) !== Number(conta.id)) {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'Chave de idempotência já utilizada em outra conta' });
        }
        await client.query('COMMIT');
        return res.status(200).json({ ...conta, pagamento_registrado: existing, duplicado: true });
      }
    }

    if (conta.status === 'cancelado') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Conta cancelada não pode ser paga' });
    }

    const { rows: [checkoutAtivo] } = await client.query(
      `SELECT id FROM pagamentos_online
       WHERE empresa_id=$1 AND conta_id=$2 AND provider='mercadopago'
         AND status IN ('creating','pending') AND expira_em > NOW()
       LIMIT 1`,
      [req.empresaId, conta.id]
    );
    if (checkoutAtivo) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'A conta possui um checkout do Mercado Pago em andamento' });
    }

    const { rows: [saldo] } = await client.query(
      'SELECT COALESCE(SUM(valor), 0)::numeric(12,2) AS pago FROM pagamentos_contas WHERE empresa_id=$1 AND conta_id=$2',
      [req.empresaId, conta.id]
    );
    const { rows: [hoje] } = await client.query('SELECT CURRENT_DATE::text AS hoje');
    let estado;
    try {
      estado = paymentState({
        total: conta.valor,
        paid: saldo.pago,
        payment: valorInformado,
        dueDate: conta.vencimento instanceof Date
          ? conta.vencimento.toISOString().slice(0, 10)
          : String(conta.vencimento).slice(0, 10),
        today: hoje.hoje,
      });
    } catch (validationError) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        error: validationError.message.includes('excede')
          ? `O valor informado excede o saldo da conta (${(Number(conta.valor) - Number(saldo.pago)).toFixed(2).replace('.', ',')})`
          : validationError.message,
      });
    }

    const dataEfetiva = dataPagamento || hoje.hoje;
    const { rows: [pagamento] } = await client.query(
      `INSERT INTO pagamentos_contas
       (empresa_id, conta_id, usuario_id, valor, data_pagamento, forma_pagamento, idempotency_key)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT DO NOTHING
       RETURNING *`,
      [req.empresaId, conta.id, req.usuario.id, valorInformado, dataEfetiva, formaPagamento, idempotencyKey]
    );
    if (!pagamento) {
      const { rows: [existing] } = await client.query(
        'SELECT * FROM pagamentos_contas WHERE empresa_id=$1 AND idempotency_key=$2',
        [req.empresaId, idempotencyKey]
      );
      if (!existing || Number(existing.conta_id) !== Number(conta.id)) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Chave de idempotência já utilizada' });
      }
      await client.query('COMMIT');
      return res.status(200).json({ ...conta, pagamento_registrado: existing, duplicado: true });
    }

    const { rows: [atualizada] } = await client.query(
      `UPDATE contas
       SET status=$1, valor_pago=$2, pagamento=$3::date,
           forma_pagamento=COALESCE($4,forma_pagamento)
       WHERE id=$5 AND empresa_id=$6 RETURNING *`,
      [estado.status, estado.paid, dataEfetiva, formaPagamento, conta.id, req.empresaId]
    );
    await client.query('COMMIT');
    res.json({ ...atualizada, pagamento_registrado: pagamento, duplicado: false });
  } catch (err) {
    await client.query('ROLLBACK');
    reportControllerError(res, err, 'Não foi possível registrar o pagamento');
  } finally {
    client.release();
  }
}

async function cancelar(req, res) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [conta] } = await client.query(
      'SELECT * FROM contas WHERE id=$1 AND empresa_id=$2 FOR UPDATE',
      [req.params.id, req.empresaId]
    );
    if (!conta) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Conta não encontrada' });
    }
    if (Number(conta.valor_pago) > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Estorne os pagamentos antes de cancelar esta conta' });
    }
    const { rows: [atualizada] } = await client.query(
      `UPDATE contas SET status='cancelado'
       WHERE id=$1 AND empresa_id=$2 AND status IN ('pendente','vencido')
       RETURNING *`,
      [req.params.id, req.empresaId]
    );
    if (!atualizada) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Esta conta não pode ser cancelada' });
    }
    await client.query('COMMIT');
    res.json(atualizada);
  } catch (err) {
    await client.query('ROLLBACK');
    reportControllerError(res, err, 'Não foi possível cancelar a conta');
  } finally {
    client.release();
  }
}

async function atualizar(req, res) {
  try {
    const { descricao, valor, vencimento, categoria, cliente_id, funcionario_id, observacoes } = req.body;
    const { rows } = await pool.query(
      `UPDATE contas SET descricao=$1, valor=$2, vencimento=$3, categoria=$4,
                        cliente_id=$5, funcionario_id=$6, observacoes=$7
       WHERE id=$8 AND empresa_id=$9 AND status!='pago' AND status!='cancelado'
         AND COALESCE(valor_pago,0)=0
       RETURNING *`,
      [descricao, valor, vencimento, categoria || null, cliente_id || null, funcionario_id || null, observacoes || null, req.params.id, req.empresaId]
    );
    if (!rows.length) return res.status(400).json({ error: 'Conta com pagamento ou cancelada não pode ser editada' });
    res.json(rows[0]);
  } catch (err) {
    reportControllerError(res, err, 'Não foi possível atualizar a conta', 400);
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
    reportControllerError(res, err, 'Não foi possível reagendar a conta', 400);
  }
}

async function estornarPagamento(req, res) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [conta] } = await client.query(
      'SELECT * FROM contas WHERE id=$1 AND empresa_id=$2 FOR UPDATE',
      [req.params.id, req.empresaId]
    );
    if (!conta) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Conta não encontrada' });
    }
    const { rows: [pagamento] } = await client.query(
      `SELECT p.* FROM pagamentos_contas p
       WHERE p.id=$1 AND p.conta_id=$2 AND p.empresa_id=$3
         AND p.valor > 0
         AND NOT EXISTS (
           SELECT 1 FROM pagamentos_contas r WHERE r.reverte_pagamento_id=p.id
         )
       FOR UPDATE`,
      [req.params.pagamentoId, conta.id, req.empresaId]
    );
    if (!pagamento) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Pagamento não encontrado ou já estornado' });
    }

    const { rows: [estorno] } = await client.query(
      `INSERT INTO pagamentos_contas
       (empresa_id, conta_id, usuario_id, valor, data_pagamento, forma_pagamento, observacoes, reverte_pagamento_id)
       VALUES ($1,$2,$3,$4,CURRENT_DATE,$5,$6,$7)
       ON CONFLICT DO NOTHING RETURNING *`,
      [req.empresaId, conta.id, req.usuario.id, -Math.abs(Number(pagamento.valor)), pagamento.forma_pagamento, `Estorno do pagamento #${pagamento.id}`, pagamento.id]
    );
    if (!estorno) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Este pagamento já foi estornado' });
    }

    const { rows: [totalPago] } = await client.query(
      `SELECT COALESCE(SUM(p.valor),0)::numeric(12,2) AS valor_pago,
         (SELECT data_pagamento FROM pagamentos_contas ativo
          WHERE ativo.empresa_id=$1 AND ativo.conta_id=$2 AND ativo.valor>0
            AND NOT EXISTS (SELECT 1 FROM pagamentos_contas r WHERE r.reverte_pagamento_id=ativo.id)
          ORDER BY ativo.id DESC LIMIT 1) AS ultimo_pagamento,
         (SELECT forma_pagamento FROM pagamentos_contas ativo
          WHERE ativo.empresa_id=$1 AND ativo.conta_id=$2 AND ativo.valor>0
            AND NOT EXISTS (SELECT 1 FROM pagamentos_contas r WHERE r.reverte_pagamento_id=ativo.id)
          ORDER BY ativo.id DESC LIMIT 1) AS forma_pagamento
       FROM pagamentos_contas p WHERE p.empresa_id=$1 AND p.conta_id=$2`,
      [req.empresaId, conta.id]
    );
    const { rows: [hoje] } = await client.query('SELECT CURRENT_DATE::text AS hoje');
    const valorPago = Number(totalPago.valor_pago);
    const status = valorPago >= Number(conta.valor)
      ? 'pago'
      : (conta.vencimento instanceof Date
        ? conta.vencimento.toISOString().slice(0, 10)
        : String(conta.vencimento).slice(0, 10)) < hoje.hoje ? 'vencido' : 'pendente';
    const { rows: [atualizada] } = await client.query(
      `UPDATE contas SET status=$1, valor_pago=$2,
         pagamento=$3::date, forma_pagamento=$4
       WHERE id=$5 AND empresa_id=$6 RETURNING *`,
      [status, valorPago, totalPago.ultimo_pagamento, totalPago.forma_pagamento, conta.id, req.empresaId]
    );
    await client.query('COMMIT');
    res.json({ ...atualizada, estorno_registrado: estorno });
  } catch (err) {
    await client.query('ROLLBACK');
    reportControllerError(res, err, 'Não foi possível estornar o pagamento');
  } finally {
    client.release();
  }
}

async function estornar(req, res) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [conta] } = await client.query(
      'SELECT * FROM contas WHERE id=$1 AND empresa_id=$2 FOR UPDATE',
      [req.params.id, req.empresaId]
    );
    if (!conta) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Conta não encontrada' });
    }
    const { rows: pagamentos } = await client.query(
      `SELECT p.* FROM pagamentos_contas p
       WHERE p.conta_id=$1 AND p.empresa_id=$2 AND p.valor > 0
         AND NOT EXISTS (SELECT 1 FROM pagamentos_contas r WHERE r.reverte_pagamento_id=p.id)
       ORDER BY p.id
       FOR UPDATE`,
      [conta.id, req.empresaId]
    );
    if (!pagamentos.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Não há pagamentos ativos para estornar' });
    }
    for (const pagamento of pagamentos) {
      await client.query(
        `INSERT INTO pagamentos_contas
         (empresa_id, conta_id, usuario_id, valor, data_pagamento, forma_pagamento, observacoes, reverte_pagamento_id)
         VALUES ($1,$2,$3,$4,CURRENT_DATE,$5,$6,$7)`,
        [req.empresaId, conta.id, req.usuario.id, -Math.abs(Number(pagamento.valor)), pagamento.forma_pagamento, `Estorno do pagamento #${pagamento.id}`, pagamento.id]
      );
    }
    const { rows: [atualizada] } = await client.query(
      `UPDATE contas SET status=CASE WHEN vencimento<CURRENT_DATE THEN 'vencido' ELSE 'pendente' END,
         valor_pago=0, pagamento=NULL, forma_pagamento=NULL
       WHERE id=$1 AND empresa_id=$2 RETURNING *`,
      [conta.id, req.empresaId]
    );
    await client.query('COMMIT');
    res.json(atualizada);
  } catch (err) {
    await client.query('ROLLBACK');
    reportControllerError(res, err, 'Não foi possível estornar os pagamentos');
  } finally {
    client.release();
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
        (SELECT COALESCE(SUM(p.valor),0) FROM pagamentos_contas p
         JOIN contas c ON c.id=p.conta_id AND c.empresa_id=p.empresa_id
         WHERE p.empresa_id=$1 AND c.tipo='receber'
           AND p.data_pagamento >= DATE_TRUNC('month', CURRENT_DATE)
           AND p.data_pagamento < DATE_TRUNC('month', CURRENT_DATE)+INTERVAL '1 month') as recebido_mes,
        (SELECT COALESCE(SUM(p.valor),0) FROM pagamentos_contas p
         JOIN contas c ON c.id=p.conta_id AND c.empresa_id=p.empresa_id
         WHERE p.empresa_id=$1 AND c.tipo='pagar'
           AND p.data_pagamento >= DATE_TRUNC('month', CURRENT_DATE)
           AND p.data_pagamento < DATE_TRUNC('month', CURRENT_DATE)+INTERVAL '1 month') as pago_mes,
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
    reportControllerError(res, err, 'Não foi possível carregar o resumo financeiro');
  }
}

async function fluxo(req, res) {
  try {
    const { data_inicio, data_fim } = req.query;
    const params = [req.empresaId];
    let where = 'WHERE p.empresa_id=$1';
    if (data_inicio) { params.push(data_inicio); where += ` AND p.data_pagamento>= $${params.length}`; }
    if (data_fim) { params.push(data_fim); where += ` AND p.data_pagamento<= $${params.length}`; }
    const { rows } = await pool.query(
      `SELECT to_char(p.data_pagamento,'YYYY-MM-DD') as data,
              c.tipo, SUM(p.valor)::numeric(12,2) as valor,
              COUNT(*) FILTER (WHERE p.valor < 0)::int AS estornos
       FROM pagamentos_contas p
       JOIN contas c ON c.id=p.conta_id AND c.empresa_id=p.empresa_id
       ${where}
       GROUP BY p.data_pagamento,c.tipo
       ORDER BY p.data_pagamento`,
      params
    );
    res.json(rows);
  } catch (err) {
    reportControllerError(res, err, 'Não foi possível carregar o fluxo financeiro');
  }
}

async function relatorio(req, res) {
  try {
    const { data_inicio, data_fim } = req.query;
    const params = [req.empresaId];
    let expectedWhere = `WHERE empresa_id=$1 AND status NOT IN ('cancelado','pago')`;
    let realizedWhere = 'WHERE p.empresa_id=$1';
    if (data_inicio) {
      params.push(data_inicio);
      expectedWhere += ` AND vencimento >= $${params.length}`;
      realizedWhere += ` AND p.data_pagamento >= $${params.length}`;
    }
    if (data_fim) {
      params.push(data_fim);
      expectedWhere += ` AND vencimento <= $${params.length}`;
      realizedWhere += ` AND p.data_pagamento <= $${params.length}`;
    }
    const [previsto, realizado] = await Promise.all([
      pool.query(
        `SELECT to_char(date_trunc('month', vencimento), 'YYYY-MM') AS mes, tipo,
                SUM(GREATEST(valor-COALESCE(valor_pago,0),0))::numeric(12,2) AS valor
         FROM contas ${expectedWhere}
         GROUP BY date_trunc('month', vencimento), tipo
         ORDER BY date_trunc('month', vencimento), tipo`,
        params
      ),
      pool.query(
        `SELECT to_char(date_trunc('month', p.data_pagamento), 'YYYY-MM') AS mes, c.tipo,
                SUM(p.valor)::numeric(12,2) AS valor
         FROM pagamentos_contas p
         JOIN contas c ON c.id=p.conta_id AND c.empresa_id=p.empresa_id
         ${realizedWhere}
         GROUP BY date_trunc('month', p.data_pagamento), c.tipo
         ORDER BY date_trunc('month', p.data_pagamento), c.tipo`,
        params
      ),
    ]);
    res.json({ previsto: previsto.rows, realizado: realizado.rows });
  } catch (err) {
    reportControllerError(res, err, 'Não foi possível gerar o relatório financeiro');
  }
}

module.exports = {
  listar, criar, pagar, cancelar, atualizar, reagendar, estornar, estornarPagamento,
  resumo, fluxo, relatorio,
};
