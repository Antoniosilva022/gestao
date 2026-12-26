const router = require('express').Router();
const { param } = require('express-validator');
const ctrl = require('../controllers/produtosController');
const { authMiddleware } = require('../middleware/auth');
const { allowRoles } = require('../middleware/roles');
const { validate } = require('../middleware/validate');

router.use(authMiddleware);
router.get('/categorias', allowRoles('admin', 'gerente', 'operador'), ctrl.listarCategorias);
router.post('/categorias', allowRoles('admin', 'gerente', 'operador'), ctrl.criarCategoria);
router.get('/', allowRoles('admin', 'gerente', 'operador'), ctrl.listar);
router.get('/codigo/:codigo', allowRoles('admin', 'gerente', 'operador'), ctrl.buscarPorCodigo);
router.get('/:id/imagem', allowRoles('admin', 'gerente', 'operador'), [param('id').isInt({ min: 1 })], validate, ctrl.imagem);
router.get('/:id', allowRoles('admin', 'gerente', 'operador'), ctrl.buscar);
router.post('/', allowRoles('admin', 'gerente', 'operador'), ctrl.criar);
router.put('/:id', allowRoles('admin', 'gerente', 'operador'), ctrl.atualizar);
router.delete('/:id', allowRoles('admin', 'gerente', 'operador'), ctrl.excluir);

module.exports = router;
