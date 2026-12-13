const { pool } = require('../config/database');

async function obterDados(req, res) {
  try {
    const empresaId = req.empresaId;
    const [
      resumoVendas,
      vendasMes,
      topProdutos,
      contasResumo,
      estoqueAlerta,
      funcionariosStatus,
      vendasPeriodo,
      lucroEstimado,
      valorEstoque,
      vendasCategoria,
      topClientes,
      despesasCategoria,
      semMovimento,
      melhorDia,
      vendasAnterior,
    ] = await Promise.all([
      pool.query(`
        SELECT
          COUNT(*) as total_vendas,
          COALESCE(SUM(total), 0) as receita_total,
          COALESCE(SUM(CASE WHEN criado_em >= DATE_TRUNC('month', NOW()) THEN total ELSE 0 END), 0) as receita_mes,
          COUNT(CASE WHEN status = 'aberta' THEN 1 END) as vendas_abertas
        FROM vendas WHERE empresa_id = $1 AND status != 'cancelada'
      `, [empresaId]),
      pool.query(`
        SELECT TO_CHAR(criado_em, 'Mon/YY') as mes, SUM(total) as total
        FROM vendas WHERE empresa_id = $1 AND status != 'cancelada' AND criado_em >= NOW() - INTERVAL '6 months'
        GROUP BY DATE_TRUNC('month', criado_em), TO_CHAR(criado_em, 'Mon/YY')
        ORDER BY DATE_TRUNC('month', criado_em)
      `, [empresaId]),
      pool.query(`
        SELECT p.nome, SUM(iv.quantidade) as quantidade_vendida, SUM(iv.total) as receita
        FROM itens_venda iv JOIN produtos p ON p.id = iv.produto_id
        JOIN vendas v ON v.id = iv.venda_id WHERE v.empresa_id = $1 AND iv.empresa_id = $1 AND p.empresa_id = $1 AND v.status != 'cancelada'
        GROUP BY p.id, p.nome ORDER BY receita DESC LIMIT 5
      `, [empresaId]),
      pool.query(`
        SELECT
          SUM(CASE WHEN tipo='receber' AND status IN ('pendente','vencido') THEN valor-COALESCE(valor_pago,0) ELSE 0 END) as total_receber,
          SUM(CASE WHEN tipo='pagar' AND status IN ('pendente','vencido') THEN valor-COALESCE(valor_pago,0) ELSE 0 END) as total_pagar,
          COUNT(CASE WHEN status='vencido' THEN 1 END) as contas_vencidas
        FROM contas WHERE empresa_id = $1
      `, [empresaId]),
      pool.query(`SELECT COUNT(*) as count FROM estoque e JOIN produtos p ON p.id = e.produto_id WHERE e.empresa_id = $1 AND p.empresa_id = $1 AND e.quantidade <= e.quantidade_minima AND p.ativo = true`, [empresaId]),
      pool.query(`SELECT status, COUNT(*) as count FROM funcionarios WHERE empresa_id = $1 GROUP BY status`, [empresaId]),
      pool.query(`
        SELECT
          COALESCE(SUM(total) FILTER (WHERE criado_em >= CURRENT_DATE), 0) as faturamento_dia,
          COALESCE(SUM(total) FILTER (WHERE criado_em >= DATE_TRUNC('week', NOW())), 0) as faturamento_semana,
          COALESCE(SUM(total) FILTER (WHERE criado_em >= DATE_TRUNC('month', NOW())), 0) as faturamento_mes,
          COUNT(*) FILTER (WHERE criado_em >= CURRENT_DATE)::int as vendas_dia,
          COUNT(*) FILTER (WHERE status='aberta')::int as vendas_abertas
        FROM vendas
        WHERE empresa_id=$1 AND status!='cancelada'
      `, [empresaId]),
      pool.query(`
        SELECT COALESCE(SUM(iv.quantidade * (iv.preco_unitario - COALESCE(p.custo,0))),0) as lucro_estimado
        FROM itens_venda iv
        JOIN vendas v ON v.id=iv.venda_id
        JOIN produtos p ON p.id=iv.produto_id
        WHERE v.empresa_id=$1 AND iv.empresa_id=$1
          AND v.status!='cancelada'
          AND v.criado_em>=DATE_TRUNC('month',NOW())
      `, [empresaId]),
      pool.query(`
        SELECT
          COALESCE(SUM(e.quantidade * COALESCE(p.custo,0)),0) as custo_estoque,
          COALESCE(SUM(e.quantidade * COALESCE(p.preco,0)),0) as venda_estoque
        FROM estoque e JOIN produtos p ON p.id=e.produto_id
        WHERE e.empresa_id=$1 AND p.empresa_id=$1 AND p.ativo=true
      `, [empresaId]),
      pool.query(`
        SELECT COALESCE(c.nome,'Sem categoria') as categoria, SUM(iv.total) as receita
        FROM itens_venda iv
        JOIN vendas v ON v.id=iv.venda_id
        JOIN produtos p ON p.id=iv.produto_id
        LEFT JOIN categorias c ON c.id=p.categoria_id
        WHERE v.empresa_id=$1 AND iv.empresa_id=$1 AND v.status!='cancelada'
        GROUP BY c.nome ORDER BY receita DESC LIMIT 8
      `, [empresaId]),
      pool.query(`
        SELECT COALESCE(cl.nome,'Consumidor final') as nome, SUM(v.total) as receita
        FROM vendas v LEFT JOIN clientes cl ON cl.id=v.cliente_id
        WHERE v.empresa_id=$1 AND v.status!='cancelada'
        GROUP BY cl.nome ORDER BY receita DESC LIMIT 8
      `, [empresaId]),
      pool.query(`
        SELECT COALESCE(categoria,'Sem categoria') as categoria, SUM(valor) as valor
        FROM contas
        WHERE empresa_id=$1 AND tipo='pagar' AND status!='cancelado'
        GROUP BY categoria ORDER BY valor DESC LIMIT 8
      `, [empresaId]),
      pool.query(`
        SELECT COUNT(*)::int as count
        FROM estoque e JOIN produtos p ON p.id=e.produto_id
        WHERE e.empresa_id=$1 AND p.empresa_id=$1 AND p.ativo=true
          AND NOT EXISTS (
            SELECT 1 FROM movimentacoes_estoque m
            WHERE m.produto_id=p.id AND m.empresa_id=$1
              AND m.criado_em>=NOW()-INTERVAL '30 days'
          )
      `, [empresaId]),
      pool.query(`
        SELECT TO_CHAR(criado_em,'Dy') as dia, SUM(total) as receita
        FROM vendas
        WHERE empresa_id=$1 AND status!='cancelada'
          AND criado_em>=NOW()-INTERVAL '6 months'
        GROUP BY TO_CHAR(criado_em,'Dy'), EXTRACT(DOW FROM criado_em)
        ORDER BY EXTRACT(DOW FROM criado_em)
      `, [empresaId]),
      pool.query(`
        SELECT
          COALESCE(SUM(total) FILTER (WHERE criado_em>=DATE_TRUNC('month',NOW())-INTERVAL '1 month'
                                    AND criado_em<DATE_TRUNC('month',NOW())),0) as receita_mes_anterior
        FROM vendas
        WHERE empresa_id=$1 AND status!='cancelada'
      `, [empresaId]),
    ]);

    res.json({
      resumo: resumoVendas.rows[0],
      vendas_por_mes: vendasMes.rows,
      top_produtos: topProdutos.rows,
      financeiro: contasResumo.rows[0],
      estoque_alerta: parseInt(estoqueAlerta.rows[0].count),
      funcionarios: funcionariosStatus.rows,
      total_clientes: (await pool.query('SELECT COUNT(*) FROM clientes WHERE empresa_id = $1 AND ativo = true', [empresaId])).rows[0].count,
      vendas_periodo: vendasPeriodo.rows[0],
      lucro_estimado: lucroEstimado.rows[0],
      estoque_valor: valorEstoque.rows[0],
      vendas_categoria: vendasCategoria.rows,
      top_clientes: topClientes.rows,
      despesas_categoria: despesasCategoria.rows,
      sem_movimento: semMovimento.rows[0],
      vendas_por_dia: melhorDia.rows,
      receita_mes_anterior: vendasAnterior.rows[0],
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

module.exports = { obterDados };
