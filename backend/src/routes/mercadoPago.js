const router = require('express').Router();
const { param } = require('express-validator');
const ctrl = require('../controllers/mercadoPagoController');
const { authMiddleware } = require('../middleware/auth');
const { allowRoles } = require('../middleware/roles');
const { validate } = require('../middleware/validate');

router.post('/webhook', ctrl.processarPagamento);
router.post(
  '/vendas/:id/checkout',
  authMiddleware,
  allowRoles('admin', 'gerente', 'operador'),
  [param('id').isInt({ min: 1 }).withMessage('Id da venda inválido')],
  validate,
  ctrl.criarCheckout
);

module.exports = router;
