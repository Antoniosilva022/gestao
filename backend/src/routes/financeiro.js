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
router.get('/relatorio', ctrl.relatorio);
router.get('/', ctrl.listar);
router.post('/', [
  body('tipo').isIn(['pagar', 'receber']),
  body('descricao').trim().isLength({ min: 1, max: 200 }),
  body('valor').isFloat({ gt: 0 }),
  body('vencimento').isISO8601({ strict: true }),
  body('recorrente').optional().isBoolean().toBoolean(),
  body('parcelas').optional().isInt({ min: 1, max: 60 }),
  body('intervalo_dias').optional().isInt({ min: 1, max: 365 }),
  body('recorrencia_tipo').optional().isIn(['dias', 'meses']),
], validate, ctrl.criar);
router.patch('/:id/pagar', [
  param('id').isInt({ min: 1 }),
  body('valor').isFloat({ gt: 0 }),
  body('forma_pagamento').optional().isString().trim().isLength({ max: 30 }),
  body('data_pagamento').optional().isISO8601({ strict: true }),
], validate, ctrl.pagar);
router.patch('/:id/reagendar', [
  param('id').isInt({ min: 1 }),
  body('vencimento').isISO8601({ strict: true }),
], allowRoles('admin', 'gerente'), validate, ctrl.reagendar);
router.patch('/:id/cancelar', [param('id').isInt({ min: 1 })], allowRoles('admin', 'gerente'), validate, ctrl.cancelar);
router.patch('/:id/estornar', [param('id').isInt({ min: 1 })], allowRoles('admin', 'gerente'), validate, ctrl.estornar);
router.patch('/:id/pagamentos/:pagamentoId/estornar', allowRoles('admin', 'gerente'), [
  param('id').isInt({ min: 1 }),
  param('pagamentoId').isInt({ min: 1 }),
], validate, ctrl.estornarPagamento);
router.put('/:id', [
  param('id').isInt({ min: 1 }),
  body('descricao').trim().isLength({ min: 1, max: 200 }),
  body('valor').isFloat({ gt: 0 }),
  body('vencimento').isISO8601({ strict: true }),
], allowRoles('admin', 'gerente'), validate, ctrl.atualizar);

module.exports = router;
