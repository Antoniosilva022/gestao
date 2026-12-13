const router = require('express').Router();
const { body, param } = require('express-validator');
const ctrl = require('../controllers/financeiroController');
const { authMiddleware } = require('../middleware/auth');
const { allowRoles } = require('../middleware/roles');
const { validate } = require('../middleware/validate');

router.use(authMiddleware);
router.use(allowRoles('admin', 'gerente', 'operador'));
router.get('/resumo', ctrl.resumo);
router.get('/fluxo', ctrl.fluxo);
router.get('/', ctrl.listar);
router.post('/', [
  body('tipo').isIn(['pagar', 'receber']),
  body('descricao').trim().isLength({ min: 1, max: 200 }),
  body('valor').isFloat({ gt: 0 }),
  body('vencimento').isISO8601({ strict: true }),
], validate, ctrl.criar);
router.patch('/:id/pagar', [
  param('id').isInt({ min: 1 }),
  body('valor').isFloat({ gt: 0 }),
  body('forma_pagamento').optional().isString().trim().isLength({ max: 30 }),
  body('data_pagamento').optional().isISO8601({ strict: true }),
], validate, ctrl.pagar);
router.patch('/:id/cancelar', [param('id').isInt({ min: 1 })], validate, ctrl.cancelar);
router.patch('/:id/reagendar', [
  param('id').isInt({ min: 1 }),
  body('vencimento').isISO8601({ strict: true }),
], validate, ctrl.reagendar);
router.patch('/:id/estornar', [param('id').isInt({ min: 1 })], validate, ctrl.estornar);
router.put('/:id', [
  param('id').isInt({ min: 1 }),
  body('descricao').trim().isLength({ min: 1, max: 200 }),
  body('valor').isFloat({ gt: 0 }),
  body('vencimento').isISO8601({ strict: true }),
], validate, ctrl.atualizar);

module.exports = router;
