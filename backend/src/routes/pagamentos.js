const express = require('express');
const router = express.Router();
const { MercadoPagoConfig, Preference, Payment } = require('mercadopago');

const client = new MercadoPagoConfig({
  accessToken: process.env.MP_ACCESS_TOKEN
});

const BASE_URL = 'https://desktop-dm89etb.tailb02188.ts.net';

// Rota 1: POST /api/pagamentos/criar
router.post('/criar', async (req, res) => {
  try {
    const { titulo, quantidade, preco, venda_id } = req.body;
    const preference = new Preference(client);

    const response = await preference.create({
      body: {
        items: [
          {
            title: titulo || 'Bijuteria - Gestão Bijuterias',
            quantity: Number(quantidade) || 1,
            unit_price: Number(preco) || 25.00
          }
        ],
        external_reference: venda_id ? String(venda_id) : undefined,
        back_urls: {
          success: `${BASE_URL}/api/pagamentos/sucesso`,
          failure: `${BASE_URL}/api/pagamentos/erro`,
          pending: `${BASE_URL}/api/pagamentos/pendente`
        },
        auto_return: 'approved',
        notification_url: `${BASE_URL}/api/pagamentos/webhook`
      }
    });

    res.json({
      id: response.id,
      init_point: response.init_point,
      sandbox_init_point: response.sandbox_init_point
    });
  } catch (error) {
    console.error('Erro ao criar pagamento MP:', error);
    res.status(500).json({ erro: error.message });
  }
});

// Rota 2: POST /api/pagamentos/webhook
router.post('/webhook', async (req, res) => {
  res.sendStatus(200);

  try {
    const type = req.body?.type || req.query?.topic;
    const dataId = req.body?.data?.id || req.query?.id;

    if (type === 'payment' && dataId) {
      const payment = new Payment(client);
      const info = await payment.get({ id: dataId });

      console.log('Webhook MP recebido -> ID:', dataId, '| Status:', info.status);

      if (info.status === 'approved') {
        console.log('Pagamento aprovado! Venda ID:', info.external_reference);
      }
    }
  } catch (error) {
    console.error('Erro no webhook MP:', error);
  }
});

router.get('/sucesso', (req, res) => res.send('Pagamento aprovado com sucesso!'));
router.get('/erro', (req, res) => res.send('O pagamento falhou.'));
router.get('/pendente', (req, res) => res.send('Pagamento pendente.'));

module.exports = router;
