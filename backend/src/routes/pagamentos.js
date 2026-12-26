const router = require('express').Router();
const { body } = require('express-validator');
const mercadoPagoController = require('../controllers/mercadoPagoController');
const { authMiddleware } = require('../middleware/auth');
const { allowRoles } = require('../middleware/roles');
const { validate } = require('../middleware/validate');

router.post('/webhook', mercadoPagoController.processarPagamento);
router.post(
  '/criar',
  authMiddleware,
  allowRoles('admin', 'gerente', 'operador'),
  body('venda_id').isInt({ min: 1 }).withMessage('Id da venda inválido'),
  validate,
  (req, res, next) => {
    req.params.id = String(req.body.venda_id);
    return mercadoPagoController.criarCheckout(req, res, next);
  }
);

module.exports = router;
