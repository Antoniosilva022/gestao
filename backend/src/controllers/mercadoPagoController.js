const { randomUUID } = require('node:crypto');
const { pool } = require('../config/database');
const { logError, reportControllerError } = require('../utils/logger');
const { paymentState, toCents } = require('../utils/finance');
const { checkoutConfiguration, createPreference, getPayment, verifyWebhookSignature } = require('../utils/mercadoPago');

const CHECKOUT_EXPIRATION_HOURS = 24;

async function criarCheckout(req, res) {
  const client = await pool.connect();
  let pagamentoOnlineId;
  let transactionStarted = false;
  let clientReleased = false;
  try {
    const config = checkoutConfiguration();
    const empresaId = req.empresaId;

    await client.query('BEGIN');
    transactionStarted = true;
    const { rows: [venda] } = await client.query(
      'SELECT * FROM vendas WHERE id=$1 AND empresa_id=$2 FOR UPDATE',
      [req.params.id, empresaId]
    );
    if (!venda) {
      await client.query('ROLLBACK');
      transactionStarted = false;
      return res.status(404).json({ error: 'Venda não encontrada' });
    }
    if (venda.status !== 'aberta' || venda.forma_pagamento !== 'Mercado Pago' || Number(venda.total) <= 0) {
      await client.query('ROLLBACK');
      transactionStarted = false;
      return res.status(409).json({ error: 'A venda não está disponível para checkout do Mercado Pago' });
    }

    const { rows: [conta] } = await client.query(
      `SELECT * FROM contas
       WHERE empresa_id=$1 AND venda_id=$2 AND tipo='receber'
       ORDER BY id LIMIT 1 FOR UPDATE`,
      [empresaId, venda.id]
    );
    if (!conta || conta.status === 'cancelado' || Number(conta.valor_pago) > 0) {
      await client.query('ROLLBACK');
      transactionStarted = false;
      return res.status(409).json({ error: 'A conta da venda não está disponível para pagamento online' });
    }

    await client.query(
      `UPDATE pagamentos_online SET status='expired', atualizado_em=NOW()
       WHERE empresa_id=$1 AND venda_id=$2 AND provider='mercadopago'
         AND status IN ('creating','pending') AND expira_em <= NOW()`,
      [empresaId, venda.id]
    );
    const { rows: [pago] } = await client.query(
      `SELECT id, checkout_url, expira_em
       FROM pagamentos_online
       WHERE empresa_id=$1 AND venda_id=$2 AND provider='mercadopago'
         AND status='pending' AND expira_em > NOW() AND checkout_url IS NOT NULL
       ORDER BY id DESC LIMIT 1`,
      [empresaId, venda.id]
    );
    if (pago) {
      await client.query('COMMIT');
      transactionStarted = false;
      return res.json({ checkout_url: pago.checkout_url, reutilizado: true });
    }

    const { rows: [confirmado] } = await client.query(
      `SELECT id FROM pagamentos_online
       WHERE empresa_id=$1 AND venda_id=$2 AND provider='mercadopago'
         AND status IN ('approved', 'approved_review')
       ORDER BY id DESC LIMIT 1`,
      [empresaId, venda.id]
    );
    if (confirmado) {
      await client.query('ROLLBACK');
      transactionStarted = false;
      return res.status(409).json({ error: 'Já existe um pagamento aprovado para esta venda' });
    }

    const externalReference = `MP-${empresaId}-${venda.id}-${randomUUID()}`;
    const expiry = new Date(Date.now() + CHECKOUT_EXPIRATION_HOURS * 60 * 60 * 1000);
    const { rows: [tentativa] } = await client.query(
      `INSERT INTO pagamentos_online
       (empresa_id, venda_id, conta_id, provider, external_reference, status, valor, expira_em)
       VALUES ($1,$2,$3,'mercadopago',$4,'creating',$5,$6)
       RETURNING id`,
      [empresaId, venda.id, conta.id, externalReference, venda.total, expiry]
    );
    pagamentoOnlineId = tentativa.id;
    await client.query('COMMIT');
    transactionStarted = false;
    client.release();
    clientReleased = true;

    const preference = await createPreference({
      items: [{
        id: `venda-${venda.id}`,
        title: `Venda ${venda.numero || venda.id}`,
        quantity: 1,
        unit_price: Number(venda.total),
        currency_id: 'BRL',
      }],
      external_reference: externalReference,
      notification_url: config.notificationUrl,
      back_urls: {
        success: `${config.frontendUrl}/vendas?checkout=success`,
        pending: `${config.frontendUrl}/vendas?checkout=pending`,
        failure: `${config.frontendUrl}/vendas?checkout=failure`,
      },
      auto_return: 'approved',
      expires: true,
      expiration_date_from: new Date().toISOString(),
      expiration_date_to: expiry.toISOString(),
    }, randomUUID());

    const checkoutUrl = config.sandbox ? preference.sandbox_init_point : preference.init_point;
    if (!preference.id || !checkoutUrl) {
      throw new Error('Mercado Pago não retornou o endereço do checkout');
    }

    await pool.query(
      `UPDATE pagamentos_online
       SET preference_id=$1, checkout_url=$2, status='pending', atualizado_em=NOW()
       WHERE id=$3 AND empresa_id=$4`,
      [String(preference.id), checkoutUrl, pagamentoOnlineId, empresaId]
    );
    res.json({ checkout_url: checkoutUrl, reutilizado: false });
  } catch (err) {
    if (!clientReleased && transactionStarted) {
      try {
        await client.query('ROLLBACK');
        transactionStarted = false;
      } catch (rollbackError) {
        logError(rollbackError, { requestId: res.locals?.requestId, route: res.locals?.route });
      }
    }
    if (pagamentoOnlineId) {
      try {
        await pool.query(
          `UPDATE pagamentos_online
           SET status='failed', observacoes='Não foi possível criar o checkout', atualizado_em=NOW()
           WHERE id=$1 AND status='creating'`,
          [pagamentoOnlineId]
        );
      } catch (updateError) {
        logError(updateError, { requestId: res.locals?.requestId, route: res.locals?.route });
      }
    }
    const errorMessage = String(err?.message || '');
    if (errorMessage.includes('não configurado') || errorMessage.includes('Configure ') || errorMessage.includes('deve usar')) {
      return res.status(503).json({ error: errorMessage });
    }
    reportControllerError(res, err, 'Não foi possível iniciar o checkout do Mercado Pago', 502);
  } finally {
    if (!clientReleased) client.release();
  }
}

async function atualizarContaPorEstorno(client, conta) {
  const { rows: [saldo] } = await client.query(
    `SELECT COALESCE(SUM(valor),0)::numeric(12,2) AS valor_pago,
       (SELECT data_pagamento FROM pagamentos_contas ativo
        WHERE ativo.empresa_id=$1 AND ativo.conta_id=$2 AND ativo.valor>0
          AND NOT EXISTS (SELECT 1 FROM pagamentos_contas r WHERE r.reverte_pagamento_id=ativo.id)
        ORDER BY ativo.id DESC LIMIT 1) AS ultimo_pagamento,
       (SELECT forma_pagamento FROM pagamentos_contas ativo
        WHERE ativo.empresa_id=$1 AND ativo.conta_id=$2 AND ativo.valor>0
          AND NOT EXISTS (SELECT 1 FROM pagamentos_contas r WHERE r.reverte_pagamento_id=ativo.id)
        ORDER BY ativo.id DESC LIMIT 1) AS forma_pagamento
     FROM pagamentos_contas p WHERE p.empresa_id=$1 AND p.conta_id=$2`,
    [conta.empresa_id, conta.id]
  );
  const { rows: [hoje] } = await client.query('SELECT CURRENT_DATE::text AS hoje');
  const valorPago = Number(saldo.valor_pago);
  const vencimento = conta.vencimento instanceof Date
    ? conta.vencimento.toISOString().slice(0, 10)
    : String(conta.vencimento).slice(0, 10);
  const status = valorPago >= Number(conta.valor)
    ? 'pago'
    : vencimento < hoje.hoje ? 'vencido' : 'pendente';
  await client.query(
    `UPDATE contas SET status=$1, valor_pago=$2, pagamento=$3::date, forma_pagamento=$4
     WHERE id=$5 AND empresa_id=$6`,
    [status, valorPago, saldo.ultimo_pagamento, saldo.forma_pagamento, conta.id, conta.empresa_id]
  );
}

async function processarPagamento(req, res) {
  const secret = process.env.MERCADO_PAGO_WEBHOOK_SECRET;
  const dataId = req.query['data.id'] || req.query.data?.id || req.body?.data?.id;
  const signatureValid = verifyWebhookSignature({
    signature: req.get('x-signature'),
    requestId: req.get('x-request-id'),
    dataId,
    secret,
  });
  if (!signatureValid) return res.status(secret ? 401 : 503).json({ error: 'Notificação do Mercado Pago inválida' });

  const topic = req.query.type || req.query.topic || req.body?.type || req.body?.topic;
  if (topic !== 'payment') return res.sendStatus(200);
  if (!/^\d+$/.test(String(dataId))) return res.status(400).json({ error: 'Identificador de pagamento inválido' });

  let payment;
  try {
    payment = await getPayment(dataId);
  } catch (err) {
    return reportControllerError(res, err, 'Não foi possível consultar o pagamento no Mercado Pago', 502);
  }
  if (!payment.external_reference) return res.sendStatus(200);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [tentativa] } = await client.query(
      `SELECT * FROM pagamentos_online
       WHERE provider='mercadopago' AND external_reference=$1
       FOR UPDATE`,
      [payment.external_reference]
    );
    if (!tentativa) {
      await client.query('COMMIT');
      return res.sendStatus(200);
    }

    const paymentId = String(payment.id);
    const idempotencyKey = `mercadopago-${paymentId}`;
    const { rows: [existingPayment] } = await client.query(
      `SELECT id FROM pagamentos_online
       WHERE provider='mercadopago' AND payment_id=$1 AND id<>$2
       FOR UPDATE`,
      [paymentId, tentativa.id]
    );
    if (existingPayment) {
      await client.query('COMMIT');
      return res.sendStatus(200);
    }

    if (payment.status === 'refunded' || payment.status === 'charged_back') {
      const { rows: [conta] } = await client.query(
        'SELECT * FROM contas WHERE id=$1 AND empresa_id=$2 FOR UPDATE',
        [tentativa.conta_id, tentativa.empresa_id]
      );
      const { rows: [original] } = await client.query(
        `SELECT * FROM pagamentos_contas
         WHERE empresa_id=$1 AND idempotency_key=$2 AND valor>0
         FOR UPDATE`,
        [tentativa.empresa_id, idempotencyKey]
      );
      if (original) {
        const { rows: [estornoExistente] } = await client.query(
          'SELECT id FROM pagamentos_contas WHERE reverte_pagamento_id=$1',
          [original.id]
        );
        if (!estornoExistente) {
          await client.query(
            `INSERT INTO pagamentos_contas
             (empresa_id, conta_id, valor, data_pagamento, forma_pagamento, observacoes, reverte_pagamento_id)
             VALUES ($1,$2,$3,CURRENT_DATE,'Mercado Pago',$4,$5)
             ON CONFLICT DO NOTHING`,
            [tentativa.empresa_id, original.conta_id, -Math.abs(Number(original.valor)), `Estorno automático Mercado Pago #${paymentId}`, original.id]
          );
          if (conta) await atualizarContaPorEstorno(client, conta);
        }
      }
      await client.query(
        `UPDATE pagamentos_online SET payment_id=$1, status=$2, atualizado_em=NOW()
         WHERE id=$3`,
        [paymentId, payment.status, tentativa.id]
      );
      await client.query('COMMIT');
      return res.sendStatus(200);
    }

    if (payment.status !== 'approved') {
      await client.query(
        `UPDATE pagamentos_online
         SET payment_id=$1,
             status=CASE WHEN status IN ('approved','approved_review','refunded','charged_back') THEN status ELSE $2 END,
             atualizado_em=NOW()
         WHERE id=$3`,
        [paymentId, String(payment.status || 'unknown').slice(0, 40), tentativa.id]
      );
      await client.query('COMMIT');
      return res.sendStatus(200);
    }

    if (
      payment.currency_id !== 'BRL'
      || toCents(payment.transaction_amount) !== toCents(tentativa.valor)
      || Number(payment.transaction_amount_refunded || 0) > 0
    ) {
      await client.query(
        `UPDATE pagamentos_online SET payment_id=$1, status='approved_review',
         observacoes='Valor, moeda ou estorno parcial requer conferência', atualizado_em=NOW()
         WHERE id=$2`,
        [paymentId, tentativa.id]
      );
      await client.query('COMMIT');
      return res.sendStatus(200);
    }

    const { rows: [sale] } = await client.query(
      'SELECT * FROM vendas WHERE id=$1 AND empresa_id=$2 FOR UPDATE',
      [tentativa.venda_id, tentativa.empresa_id]
    );
    const { rows: [conta] } = await client.query(
      'SELECT * FROM contas WHERE id=$1 AND empresa_id=$2 FOR UPDATE',
      [tentativa.conta_id, tentativa.empresa_id]
    );
    if (!sale || !conta || sale.status === 'cancelada' || conta.status === 'cancelado') {
      await client.query(
        `UPDATE pagamentos_online SET payment_id=$1, status='approved_review',
         observacoes='Pagamento aprovado para venda/conta indisponível', atualizado_em=NOW()
         WHERE id=$2`,
        [paymentId, tentativa.id]
      );
      await client.query('COMMIT');
      return res.sendStatus(200);
    }

    const { rows: [existingLedger] } = await client.query(
      'SELECT id FROM pagamentos_contas WHERE empresa_id=$1 AND idempotency_key=$2',
      [tentativa.empresa_id, idempotencyKey]
    );
    if (existingLedger) {
      await client.query(
        `UPDATE pagamentos_online SET payment_id=$1, status='approved', atualizado_em=NOW()
         WHERE id=$2`,
        [paymentId, tentativa.id]
      );
      await client.query('COMMIT');
      return res.sendStatus(200);
    }

    const { rows: [saldo] } = await client.query(
      'SELECT COALESCE(SUM(valor),0)::numeric(12,2) AS pago FROM pagamentos_contas WHERE empresa_id=$1 AND conta_id=$2',
      [tentativa.empresa_id, conta.id]
    );
    const { rows: [hoje] } = await client.query('SELECT CURRENT_DATE::text AS hoje');
    let estado;
    try {
      estado = paymentState({
        total: conta.valor,
        paid: saldo.pago,
        payment: payment.transaction_amount,
        dueDate: conta.vencimento instanceof Date
          ? conta.vencimento.toISOString().slice(0, 10)
          : String(conta.vencimento).slice(0, 10),
        today: hoje.hoje,
      });
    } catch {
      await client.query(
        `UPDATE pagamentos_online SET payment_id=$1, status='approved_review',
         observacoes='Conta já possui lançamentos financeiros; confira o pagamento', atualizado_em=NOW()
         WHERE id=$2`,
        [paymentId, tentativa.id]
      );
      await client.query('COMMIT');
      return res.sendStatus(200);
    }

    await client.query(
      `INSERT INTO pagamentos_contas
       (empresa_id, conta_id, valor, data_pagamento, forma_pagamento, observacoes, idempotency_key)
       VALUES ($1,$2,$3,$4,'Mercado Pago',$5,$6)
       ON CONFLICT DO NOTHING`,
      [tentativa.empresa_id, conta.id, Number(payment.transaction_amount), hoje.hoje, `Pagamento aprovado Mercado Pago #${paymentId}`, idempotencyKey]
    );
    await client.query(
      `UPDATE contas SET status=$1, valor_pago=$2, pagamento=$3::date, forma_pagamento='Mercado Pago'
       WHERE id=$4 AND empresa_id=$5`,
      [estado.status, estado.paid, hoje.hoje, conta.id, tentativa.empresa_id]
    );
    if (sale.status === 'aberta' && estado.status === 'pago') {
      await client.query(
        "UPDATE vendas SET status='fechada', atualizado_em=NOW() WHERE id=$1 AND empresa_id=$2 AND status='aberta'",
        [sale.id, tentativa.empresa_id]
      );
    }
    await client.query(
      `UPDATE pagamentos_online SET payment_id=$1, status='approved', atualizado_em=NOW()
       WHERE id=$2`,
      [paymentId, tentativa.id]
    );
    await client.query('COMMIT');
    return res.sendStatus(200);
  } catch (err) {
    await client.query('ROLLBACK');
    reportControllerError(res, err, 'Não foi possível atualizar o pagamento recebido', 500);
  } finally {
    client.release();
  }
}

module.exports = { criarCheckout, processarPagamento };
