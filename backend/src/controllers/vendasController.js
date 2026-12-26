const { pool } = require('../config/database');
const { reportControllerError } = require('../utils/logger');
const { checkoutConfiguration } = require('../utils/mercadoPago');

function toNumber(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : NaN;
}

async function listar(req, res) {
  try {
    const empresaId = req.empresaId;
    const { status, data_inicio, data_fim, somente_inconsistencias, busca, ordem } = req.query;
    const inconsistenciaExpr = `EXISTS (
      WITH item_q AS (
        SELECT iv.produto_id, SUM(iv.quantidade) AS item_qtd
        FROM itens_venda iv
        WHERE iv.venda_id = v.id AND iv.empresa_id = v.empresa_id
        GROUP BY iv.produto_id
      ),
      mov_q AS (
        SELECT m.produto_id,
               SUM(CASE WHEN m.tipo = 'saida' THEN m.quantidade ELSE 0 END) AS saida_qtd,
               SUM(CASE WHEN m.tipo = 'entrada' THEN m.quantidade ELSE 0 END) AS entrada_qtd
        FROM movimentacoes_estoque m
        WHERE m.empresa_id = v.empresa_id
          AND (
            m.motivo IN ('Venda #' || v.id::text, 'Cancelamento da venda #' || v.id::text)
            OR m.motivo LIKE 'Ajuste da edição da venda #' || v.id::text || '%'
          )
        GROUP BY m.produto_id
      )
      SELECT 1
      FROM (
        SELECT
          COALESCE(i.produto_id, m.produto_id) AS produto_id,
          COALESCE(i.item_qtd, 0) AS item_qtd,
          COALESCE(m.saida_qtd, 0) AS saida_qtd,
          COALESCE(m.entrada_qtd, 0) AS entrada_qtd
        FROM item_q i
        FULL JOIN mov_q m ON m.produto_id = i.produto_id
      ) audit
      WHERE audit.saida_qtd - audit.entrada_qtd <> CASE WHEN v.status = 'cancelada' THEN 0 ELSE audit.item_qtd END
    )`;

    let query = `SELECT v.*, c.nome as cliente_nome, u.nome as usuario_nome,
                 (SELECT po.status FROM pagamentos_online po
                  WHERE po.empresa_id=v.empresa_id AND po.venda_id=v.id AND po.provider='mercadopago'
                  ORDER BY po.id DESC LIMIT 1) AS status_pagamento_online
                 , ${inconsistenciaExpr} as tem_inconsistencia
                 FROM vendas v
                 LEFT JOIN clientes c ON c.id = v.cliente_id
                 LEFT JOIN usuarios u ON u.id = v.usuario_id
                 WHERE v.empresa_id = $1`;
    const params = [empresaId];
    if (status) { params.push(status); query += ` AND v.status = $${params.length}`; }
    if (data_inicio) { params.push(data_inicio); query += ` AND v.criado_em >= $${params.length}`; }
    if (data_fim) { params.push(data_fim); query += ` AND v.criado_em <= $${params.length}`; }
    if (busca) {
      params.push(`%${String(busca).trim().toLowerCase()}%`);
      query += ` AND (
        LOWER(COALESCE(c.nome, '')) LIKE $${params.length}
        OR LOWER(COALESCE(v.numero, '')) LIKE $${params.length}
        OR CAST(v.id AS TEXT) LIKE $${params.length}
        OR LOWER(COALESCE(v.forma_pagamento, '')) LIKE $${params.length}
      )`;
    }
    if (somente_inconsistencias === 'true') {
      query += ` AND ${inconsistenciaExpr}`;
    }
    const orderBy = {
      antigo: 'v.criado_em ASC',
      maior: 'v.total DESC',
      menor: 'v.total ASC',
      status: 'v.status ASC, v.criado_em DESC',
    };
    query += ` ORDER BY ${orderBy[ordem] || 'v.criado_em DESC'}`;
    const { rows } = await pool.query(query, params);
    res.json(rows);
  } catch (err) {
    reportControllerError(res, err, 'Não foi possível carregar as vendas');
  }
}

async function resumoVendas(req, res) {
  try {
    const empresaId = req.empresaId;
    const { data_inicio, data_fim } = req.query;
    const params = [empresaId];
    let where = 'WHERE v.empresa_id = $1';

    if (data_inicio) {
      params.push(data_inicio);
      where += ` AND DATE(v.criado_em) >= $${params.length}`;
    }
    if (data_fim) {
      params.push(data_fim);
      where += ` AND DATE(v.criado_em) <= $${params.length}`;
    }

    const { rows: [resumo] } = await pool.query(
      `SELECT
         COUNT(*)::int AS total_vendas,
         COUNT(*) FILTER (WHERE v.status = 'aberta')::int AS abertas,
         COUNT(*) FILTER (WHERE v.status = 'fechada')::int AS fechadas,
         COUNT(*) FILTER (WHERE v.status = 'cancelada')::int AS canceladas,
         COALESCE(SUM(v.total) FILTER (WHERE v.status != 'cancelada'), 0)::numeric(12,2) AS faturamento,
         COALESCE(AVG(v.total) FILTER (WHERE v.status != 'cancelada'), 0)::numeric(12,2) AS ticket_medio
       FROM vendas v ${where}`,
      params
    );
    res.json(resumo);
  } catch (err) {
    reportControllerError(res, err, 'Não foi possível calcular o resumo das vendas');
  }
}

async function relatorioResumo(req, res) {
  try {
    const empresaId = req.empresaId;
    const { data_inicio, data_fim } = req.query;
    const params = [empresaId];
    let where = 'WHERE v.empresa_id = $1 AND v.status != \'cancelada\'';

    if (data_inicio) {
      params.push(data_inicio);
      where += ` AND DATE(v.criado_em) >= $${params.length}`;
    }
    if (data_fim) {
      params.push(data_fim);
      where += ` AND DATE(v.criado_em) <= $${params.length}`;
    }

    const { rows: [resumo] } = await pool.query(
      `SELECT
         COUNT(*)::int AS total_vendas,
         COALESCE(SUM(v.total), 0)::numeric(12,2) AS faturamento_total,
         COALESCE(AVG(v.total), 0)::numeric(12,2) AS ticket_medio
       FROM vendas v
       ${where}`,
      params
    );

    res.json(resumo);
  } catch (err) {
    reportControllerError(res, err, 'Não foi possível gerar o relatório de vendas');
  }
}

async function relatorioPorProduto(req, res) {
  try {
    const empresaId = req.empresaId;
    const { data_inicio, data_fim, limite } = req.query;
    const top = Math.min(Number(limite || 20), 100);
    const params = [empresaId];
    let where = 'WHERE v.empresa_id = $1 AND iv.empresa_id = $1 AND v.status != \'cancelada\'';

    if (data_inicio) {
      params.push(data_inicio);
      where += ` AND DATE(v.criado_em) >= $${params.length}`;
    }
    if (data_fim) {
      params.push(data_fim);
      where += ` AND DATE(v.criado_em) <= $${params.length}`;
    }

    params.push(top);

    const { rows } = await pool.query(
      `SELECT
         p.id,
         p.nome,
         SUM(iv.quantidade)::numeric(12,3) AS quantidade_vendida,
         COALESCE(SUM(iv.total), 0)::numeric(12,2) AS faturamento
       FROM itens_venda iv
       JOIN vendas v ON v.id = iv.venda_id
       JOIN produtos p ON p.id = iv.produto_id AND p.empresa_id = iv.empresa_id
       ${where}
       GROUP BY p.id, p.nome
       ORDER BY faturamento DESC
       LIMIT $${params.length}`,
      params
    );

    res.json(rows);
  } catch (err) {
    reportControllerError(res, err, 'Não foi possível gerar o relatório por produto');
  }
}

async function relatorioPorPagamento(req, res) {
  try {
    const empresaId = req.empresaId;
    const { data_inicio, data_fim } = req.query;
    const params = [empresaId];
    let where = 'WHERE v.empresa_id = $1 AND v.status != \'cancelada\'';

    if (data_inicio) {
      params.push(data_inicio);
      where += ` AND DATE(v.criado_em) >= $${params.length}`;
    }
    if (data_fim) {
      params.push(data_fim);
      where += ` AND DATE(v.criado_em) <= $${params.length}`;
    }

    const { rows } = await pool.query(
      `SELECT
         COALESCE(NULLIF(TRIM(v.forma_pagamento), ''), 'Não informado') AS forma_pagamento,
         COUNT(*)::int AS vendas,
         COALESCE(SUM(v.total), 0)::numeric(12,2) AS faturamento
       FROM vendas v
       ${where}
       GROUP BY COALESCE(NULLIF(TRIM(v.forma_pagamento), ''), 'Não informado')
       ORDER BY faturamento DESC`,
      params
    );

    res.json(rows);
  } catch (err) {
    reportControllerError(res, err, 'Não foi possível gerar o relatório por pagamento');
  }
}

async function buscar(req, res) {
  try {
    const empresaId = req.empresaId;
    const vendaId = Number(req.params.id);
    const { rows: [venda] } = await pool.query(
      `SELECT v.*, c.nome as cliente_nome, u.nome as usuario_nome,
       (SELECT po.status FROM pagamentos_online po
        WHERE po.empresa_id=v.empresa_id AND po.venda_id=v.id AND po.provider='mercadopago'
        ORDER BY po.id DESC LIMIT 1) AS status_pagamento_online
       FROM vendas v LEFT JOIN clientes c ON c.id = v.cliente_id LEFT JOIN usuarios u ON u.id = v.usuario_id
       WHERE v.id = $1 AND v.empresa_id = $2`, [vendaId, empresaId]
    );
    if (!venda) return res.status(404).json({ error: 'Venda não encontrada' });
    const { rows: itens } = await pool.query(
      `SELECT iv.*, p.nome as produto_nome FROM itens_venda iv JOIN produtos p ON p.id = iv.produto_id WHERE iv.venda_id = $1 AND iv.empresa_id = $2`,
      [vendaId, empresaId]
    );

    const { rows: movimentacoes } = await pool.query(
      `SELECT m.*, p.nome as produto_nome, u.nome as usuario_nome
       FROM movimentacoes_estoque m
       JOIN produtos p ON p.id = m.produto_id AND p.empresa_id = m.empresa_id
       LEFT JOIN usuarios u ON u.id = m.usuario_id
       WHERE m.empresa_id = $1
         AND (
           m.motivo IN ('Venda #' || $2::text, 'Cancelamento da venda #' || $2::text)
           OR m.motivo LIKE 'Ajuste da edição da venda #' || $2::text || '%'
         )
       ORDER BY m.criado_em ASC, m.id ASC`,
      [empresaId, vendaId]
    );

    const { rows: historicoItens } = await pool.query(
      `SELECT h.*, p.nome AS produto_nome, u.nome AS usuario_nome
       FROM itens_venda_historico h
       JOIN produtos p ON p.id=h.produto_id AND p.empresa_id=h.empresa_id
       LEFT JOIN usuarios u ON u.id=h.usuario_id
       WHERE h.empresa_id=$1 AND h.venda_id=$2
       ORDER BY h.alterado_em DESC, h.id DESC`,
      [empresaId, vendaId]
    );

    res.json({ ...venda, itens, movimentacoes, historico_itens: historicoItens });
  } catch (err) {
    reportControllerError(res, err, 'Não foi possível carregar os detalhes da venda');
  }
}

async function criar(req, res) {
  const empresaId = req.empresaId;
  const { cliente_id, itens, desconto = 0, forma_pagamento, observacoes } = req.body;
  if (forma_pagamento === 'Mercado Pago') {
    try {
      checkoutConfiguration();
    } catch (err) {
      return res.status(503).json({ error: err.message });
    }
  }
  const rawIdempotencyKey = req.get('Idempotency-Key') || req.body?.idempotency_key || null;
  const idempotencyKey = typeof rawIdempotencyKey === 'string' ? rawIdempotencyKey.trim() : rawIdempotencyKey;
  if (idempotencyKey && (typeof idempotencyKey !== 'string' || idempotencyKey.length > 100)) {
    return res.status(400).json({ error: 'Chave de idempotência inválida' });
  }
  const client = await pool.connect();
  try {
    if (!Array.isArray(itens) || itens.length === 0) {
      return res.status(400).json({ error: 'Adicione pelo menos um item para registrar a venda' });
    }

    await client.query('BEGIN');
    if (idempotencyKey) {
      await client.query('SELECT pg_advisory_xact_lock($1, hashtext($2))', [empresaId, idempotencyKey]);
      const { rows: [existing] } = await client.query(
        'SELECT * FROM vendas WHERE empresa_id=$1 AND idempotency_key=$2',
        [empresaId, idempotencyKey]
      );
      if (existing) {
        await client.query('COMMIT');
        return res.status(200).json({ ...existing, duplicado: true });
      }
    }

    const itensNormalizados = [];
    const produtosAgregados = new Set();
    let subtotal = 0;

    for (const item of itens) {
      const produtoId = Number(item.produto_id);
      const quantidade = toNumber(item.quantidade);
      const descontoItem = Math.max(0, toNumber(item.desconto || 0));

      if (!produtoId || !Number.isFinite(quantidade) || quantidade <= 0) {
        throw new Error('Item inválido: informe produto e quantidade maior que zero');
      }
      if (produtosAgregados.has(produtoId)) {
        throw new Error('Não é permitido incluir o mesmo produto mais de uma vez');
      }
      produtosAgregados.add(produtoId);

      const { rows: [produto] } = await client.query(
        `SELECT id, nome, preco FROM produtos WHERE id = $1 AND empresa_id = $2 AND ativo = true`,
        [produtoId, empresaId]
      );

      if (!produto) {
        throw new Error(`Produto ${produtoId} não encontrado ou inativo`);
      }

      const { rows: [estoque] } = await client.query(
        `SELECT quantidade FROM estoque WHERE produto_id = $1 AND empresa_id = $2 FOR UPDATE`,
        [produtoId, empresaId]
      );

      const estoqueAtual = toNumber(estoque?.quantidade || 0);
      if (quantidade > estoqueAtual) {
        throw new Error(`Estoque insuficiente para ${produto.nome}. Disponível: ${estoqueAtual}`);
      }

      const precoUnitario = toNumber(produto.preco);
      const itemBruto = quantidade * precoUnitario;
      if (descontoItem > itemBruto) {
        throw new Error(`Desconto inválido no item ${produto.nome}`);
      }

      const itemTotal = itemBruto - descontoItem;
      subtotal += itemTotal;

      itensNormalizados.push({
        produto_id: produtoId,
        quantidade,
        preco_unitario: precoUnitario,
        desconto: descontoItem,
        total: itemTotal,
      });
    }

    const descontoVenda = Math.max(0, toNumber(desconto || 0));
    if (descontoVenda > subtotal) {
      throw new Error('Desconto total não pode ser maior que o subtotal da venda');
    }

    const total = subtotal - descontoVenda;
    if (forma_pagamento === 'Mercado Pago' && total <= 0) {
      throw new Error('O total da venda deve ser maior que zero para pagamento online');
    }

    const { rows: [venda] } = await client.query(
      `INSERT INTO vendas (empresa_id, cliente_id, usuario_id, subtotal, desconto, total, forma_pagamento, observacoes, status, idempotency_key)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'aberta',$9) RETURNING *`,
      [empresaId, cliente_id, req.usuario.id, subtotal, descontoVenda, total, forma_pagamento, observacoes, idempotencyKey]
    );

    const ano = new Date(venda.criado_em).getUTCFullYear();
    const numero = `VND-${ano}-${String(venda.id).padStart(6, '0')}`;
    const { rows: [vendaNumerada] } = await client.query(
      'UPDATE vendas SET numero=$1 WHERE id=$2 AND empresa_id=$3 RETURNING *',
      [numero, venda.id, empresaId]
    );

    for (const item of itensNormalizados) {
      await client.query(
        `INSERT INTO itens_venda (empresa_id, venda_id, produto_id, quantidade, preco_unitario, desconto, total) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [empresaId, venda.id, item.produto_id, item.quantidade, item.preco_unitario, item.desconto, item.total]
      );
      await client.query(
        `UPDATE estoque SET quantidade = quantidade - $1, atualizado_em = NOW() WHERE produto_id = $2 AND empresa_id = $3`,
        [item.quantidade, item.produto_id, empresaId]
      );
      await client.query(
        `INSERT INTO movimentacoes_estoque (empresa_id, produto_id, tipo, quantidade, motivo, usuario_id) VALUES ($1,$2,'saida',$3,'Venda #' || $4,$5)`,
        [empresaId, item.produto_id, item.quantidade, venda.id, req.usuario.id]
      );
    }

    // Gera conta a receber automaticamente
    await client.query(
      `INSERT INTO contas (empresa_id, tipo, descricao, valor, vencimento, categoria, venda_id, cliente_id)
       VALUES ($1, 'receber', $2, $3, CURRENT_DATE + INTERVAL '30 days', 'Vendas', $4, $5)`,
      [empresaId, `Venda #${venda.id}`, total, venda.id, cliente_id]
    );

    await client.query('COMMIT');
    res.status(201).json(vendaNumerada);
  } catch (err) {
    await client.query('ROLLBACK');
    reportControllerError(res, err, 'Não foi possível registrar a venda', 400);
  } finally {
    client.release();
  }
}

async function editar(req, res) {
  const client = await pool.connect();
  try {
    const vendaId = Number(req.params.id);
    const empresaId = req.empresaId;
    const { cliente_id, itens, desconto = 0, forma_pagamento, observacoes } = req.body;

    await client.query('BEGIN');
    const { rows: [venda] } = await client.query(
      'SELECT * FROM vendas WHERE id = $1 AND empresa_id = $2 FOR UPDATE',
      [vendaId, empresaId]
    );
    if (!venda) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Venda não encontrada' });
    }
    if (venda.status !== 'aberta') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Somente vendas abertas podem ser editadas' });
    }
    const { rows: [checkoutAtivo] } = await client.query(
      `SELECT id FROM pagamentos_online
       WHERE empresa_id=$1 AND venda_id=$2 AND provider='mercadopago'
         AND status IN ('creating','pending') AND expira_em > NOW()
       LIMIT 1`,
      [empresaId, vendaId]
    );
    if (checkoutAtivo) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'A venda não pode ser editada enquanto o checkout estiver ativo' });
    }
    const { rows: contasVenda } = await client.query(
      `SELECT id, valor_pago FROM contas
       WHERE empresa_id=$1 AND venda_id=$2 AND tipo='receber'
       ORDER BY id FOR UPDATE`,
      [empresaId, vendaId]
    );
    for (const conta of contasVenda) {
      const { rows: [pagamento] } = await client.query(
        'SELECT COALESCE(SUM(valor),0) AS valor_pago FROM pagamentos_contas WHERE empresa_id=$1 AND conta_id=$2',
        [empresaId, conta.id]
      );
      if (Number(conta.valor_pago) > 0 || Number(pagamento.valor_pago) > 0) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Venda com pagamento registrado não pode ser editada' });
      }
    }
    if (!Array.isArray(itens) || itens.length === 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Adicione pelo menos um item' });
    }

    const itensNormalizados = [];
    const produtosAgregados = new Map();
    let subtotal = 0;

    for (const item of itens) {
      const produtoId = Number(item.produto_id);
      const quantidade = toNumber(item.quantidade);
      const descontoItem = Math.max(0, toNumber(item.desconto || 0));
      if (!produtoId || !Number.isFinite(quantidade) || quantidade <= 0) {
        throw new Error('Item inválido: informe produto e quantidade maior que zero');
      }
      produtosAgregados.set(produtoId, (produtosAgregados.get(produtoId) || 0) + quantidade);

      const { rows: [produto] } = await client.query(
        'SELECT id, nome, preco FROM produtos WHERE id = $1 AND empresa_id = $2 AND ativo = true',
        [produtoId, empresaId]
      );
      if (!produto) throw new Error(`Produto ${produtoId} não encontrado ou inativo`);

      const precoUnitario = toNumber(produto.preco);
      const bruto = quantidade * precoUnitario;
      if (descontoItem > bruto) throw new Error(`Desconto inválido no item ${produto.nome}`);
      subtotal += bruto - descontoItem;
      itensNormalizados.push({ produto_id: produtoId, nome: produto.nome, quantidade, preco_unitario: precoUnitario, desconto: descontoItem, total: bruto - descontoItem });
    }

    if (produtosAgregados.size !== itens.length) {
      throw new Error('Não permita produtos duplicados em uma venda');
    }

    const descontoVenda = Math.max(0, toNumber(desconto || 0));
    if (descontoVenda > subtotal) throw new Error('Desconto total não pode ser maior que o subtotal');
    const total = subtotal - descontoVenda;

    const { rows: itensAntigos } = await client.query(
      'SELECT * FROM itens_venda WHERE venda_id = $1 AND empresa_id = $2',
      [vendaId, empresaId]
    );
    const quantidadesAntigas = new Map();
    for (const item of itensAntigos) {
      quantidadesAntigas.set(
        Number(item.produto_id),
        (quantidadesAntigas.get(Number(item.produto_id)) || 0) + toNumber(item.quantidade)
      );
    }
    const quantidadesNovas = new Map(itensNormalizados.map((item) => [item.produto_id, item.quantidade]));
    const produtoIds = [...new Set([...quantidadesAntigas.keys(), ...quantidadesNovas.keys()])]
      .sort((a, b) => a - b);
    const { rows: estoques } = await client.query(
      `SELECT produto_id, quantidade FROM estoque
       WHERE empresa_id=$1 AND produto_id=ANY($2::int[])
       ORDER BY produto_id FOR UPDATE`,
      [empresaId, produtoIds]
    );
    const estoquePorProduto = new Map(estoques.map((item) => [Number(item.produto_id), toNumber(item.quantidade)]));
    if (estoquePorProduto.size !== produtoIds.length) {
      throw new Error('Não foi possível localizar o estoque de todos os produtos da venda');
    }

    await client.query(
      `INSERT INTO itens_venda_historico
       (empresa_id, venda_id, produto_id, quantidade, preco_unitario, desconto, total, usuario_id, acao)
       SELECT empresa_id, venda_id, produto_id, quantidade, preco_unitario, desconto, total, $3, 'edicao'
       FROM itens_venda WHERE empresa_id=$1 AND venda_id=$2`,
      [empresaId, vendaId, req.usuario.id]
    );

    for (const produtoId of produtoIds) {
      const antiga = quantidadesAntigas.get(produtoId) || 0;
      const nova = quantidadesNovas.get(produtoId) || 0;
      const diferenca = antiga - nova;
      const estoqueFinal = estoquePorProduto.get(produtoId) + diferenca;
      if (estoqueFinal < 0) {
        const item = itensNormalizados.find((entry) => entry.produto_id === produtoId);
        throw new Error(`Estoque insuficiente para ${item?.nome || `produto ${produtoId}`}. Disponível: ${estoquePorProduto.get(produtoId) + antiga}`);
      }
      if (diferenca !== 0) {
        await client.query(
          'UPDATE estoque SET quantidade=$1, atualizado_em=NOW() WHERE empresa_id=$2 AND produto_id=$3',
          [estoqueFinal, empresaId, produtoId]
        );
        await client.query(
          `INSERT INTO movimentacoes_estoque (empresa_id, produto_id, tipo, quantidade, motivo, usuario_id)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [
            empresaId,
            produtoId,
            diferenca > 0 ? 'saida' : 'entrada',
            Math.abs(diferenca),
            `Ajuste da edição da venda #${vendaId}`,
            req.usuario.id,
          ]
        );
      }
    }

    await client.query('DELETE FROM itens_venda WHERE venda_id=$1 AND empresa_id=$2', [vendaId, empresaId]);
    for (const item of itensNormalizados) {
      await client.query(
        'INSERT INTO itens_venda (empresa_id, venda_id, produto_id, quantidade, preco_unitario, desconto, total) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [empresaId, vendaId, item.produto_id, item.quantidade, item.preco_unitario, item.desconto, item.total]
      );
    }

    const { rows: [atualizada] } = await client.query(
      `UPDATE vendas
       SET cliente_id=$1, subtotal=$2, desconto=$3, total=$4, forma_pagamento=$5, observacoes=$6, atualizado_em=NOW()
       WHERE id=$7 AND empresa_id=$8 RETURNING *`,
      [cliente_id || null, subtotal, descontoVenda, total, forma_pagamento, observacoes, vendaId, empresaId]
    );

    await client.query(
      `UPDATE contas SET descricao=$1, valor=$2, cliente_id=$3
       WHERE empresa_id=$4 AND venda_id=$5 AND tipo='receber'
         AND status IN ('pendente','vencido') AND COALESCE(valor_pago,0)=0`,
      [`Venda #${atualizada.numero || vendaId}`, total, cliente_id || null, empresaId, vendaId]
    );

    await client.query('COMMIT');
    res.json(atualizada);
  } catch (err) {
    await client.query('ROLLBACK');
    reportControllerError(res, err, 'Não foi possível editar a venda', 400);
  } finally {
    client.release();
  }
}

async function atualizarStatus(req, res) {
  const client = await pool.connect();
  try {
    const novoStatus = req.body.status;
    const statusPermitidos = ['aberta', 'fechada', 'cancelada'];

    if (!statusPermitidos.includes(novoStatus)) {
      return res.status(400).json({ error: 'Status inválido' });
    }

    await client.query('BEGIN');

    const { rows: [venda] } = await client.query(
      'SELECT * FROM vendas WHERE id = $1 AND empresa_id = $2 FOR UPDATE',
      [req.params.id, req.empresaId]
    );

    if (!venda) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Venda não encontrada' });
    }

    if (novoStatus !== 'aberta') {
      const { rows: [checkoutAtivo] } = await client.query(
        `SELECT id FROM pagamentos_online
         WHERE empresa_id=$1 AND venda_id=$2 AND provider='mercadopago'
           AND status IN ('creating','pending') AND expira_em > NOW()
         LIMIT 1`,
        [req.empresaId, venda.id]
      );
      if (checkoutAtivo) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'A venda não pode ser fechada ou cancelada enquanto o checkout estiver ativo' });
      }
    }

    if (venda.status === 'cancelada' && novoStatus !== 'cancelada') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Venda cancelada não pode mudar de status' });
    }
    if (novoStatus === 'aberta' && venda.status !== 'aberta') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Venda fechada não pode ser reaberta' });
    }

    if (novoStatus === 'cancelada' && venda.status !== 'cancelada') {
      const { rows: contasVenda } = await client.query(
        `SELECT id, valor_pago FROM contas
         WHERE empresa_id=$1 AND venda_id=$2 AND tipo='receber'
         ORDER BY id FOR UPDATE`,
        [req.empresaId, req.params.id]
      );
      for (const conta of contasVenda) {
        const { rows: [pagamento] } = await client.query(
          'SELECT COALESCE(SUM(valor),0) AS valor_pago FROM pagamentos_contas WHERE empresa_id=$1 AND conta_id=$2',
          [req.empresaId, conta.id]
        );
        if (Number(conta.valor_pago) > 0 || Number(pagamento.valor_pago) > 0) {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'Estorne os pagamentos vinculados antes de cancelar a venda' });
        }
      }

      const { rows: itens } = await client.query(
        'SELECT produto_id, quantidade FROM itens_venda WHERE venda_id = $1 AND empresa_id = $2',
        [req.params.id, req.empresaId]
      );

      for (const item of itens) {
        await client.query(
          `UPDATE estoque
           SET quantidade = quantidade + $1, atualizado_em = NOW()
           WHERE produto_id = $2 AND empresa_id = $3`,
          [item.quantidade, item.produto_id, req.empresaId]
        );

        await client.query(
          `INSERT INTO movimentacoes_estoque (empresa_id, produto_id, tipo, quantidade, motivo, usuario_id)
           VALUES ($1, $2, 'entrada', $3, 'Cancelamento da venda #' || $4, $5)`,
          [req.empresaId, item.produto_id, item.quantidade, req.params.id, req.usuario.id]
        );
      }

      await client.query(
        `UPDATE contas
         SET status = 'cancelado'
         WHERE empresa_id = $1 AND venda_id = $2 AND tipo = 'receber' AND status != 'pago'`,
        [req.empresaId, req.params.id]
      );
    }

    const { rows } = await client.query(
      'UPDATE vendas SET status = $1 WHERE id = $2 AND empresa_id = $3 RETURNING *',
      [novoStatus, req.params.id, req.empresaId]
    );

    await client.query('COMMIT');
    res.json(rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    reportControllerError(res, err, 'Não foi possível atualizar o status da venda', 400);
  } finally {
    client.release();
  }
}

module.exports = {
  listar,
  buscar,
  criar,
  editar,
  resumoVendas,
  atualizarStatus,
  relatorioResumo,
  relatorioPorProduto,
  relatorioPorPagamento,
};
