const router = require('express').Router();
const { body, param } = require('express-validator');
const ctrl = require('../controllers/estoqueController');
const { authMiddleware } = require('../middleware/auth');
const { allowRoles } = require('../middleware/roles');
const { validate } = require('../middleware/validate');

router.use(authMiddleware);
router.use(allowRoles('admin', 'gerente', 'operador'));
router.get('/', ctrl.listar);
router.get('/alerta', ctrl.estoqueBaixo);
router.get('/historico', ctrl.historico);
router.post(
  '/movimentar',
  [
    body('produto_id').isInt({ min: 1 }).withMessage('Produto inválido'),
    body('tipo').isIn(['entrada', 'saida']).withMessage('Tipo de movimentação inválido'),
    body('quantidade').isFloat({ gt: 0 }).withMessage('Quantidade deve ser maior que zero'),
    body('motivo').optional().isString().trim().isLength({ max: 100 }).withMessage('Motivo inválido'),
    body('observacao').optional().isString().trim().isLength({ max: 500 }).withMessage('Observação inválida'),
  ],
  validate,
  ctrl.movimentar
);
router.post('/historico/:id/estornar', allowRoles('admin', 'gerente'), [param('id').isInt({ min: 1 })], validate, ctrl.estornar);

module.exports = router;
