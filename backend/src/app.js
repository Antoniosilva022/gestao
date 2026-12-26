require('dotenv').config();

if (!process.env.JWT_SECRET) {
  throw new Error('JWT_SECRET não definido no arquivo .env');
}

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { pool } = require('./config/database');
const { requestContext, errorHandler } = require('./middleware/requestContext');
const { logError } = require('./utils/logger');

const authRoutes = require('./routes/auth');
const clientesRoutes = require('./routes/clientes');
const produtosRoutes = require('./routes/produtos');
const vendasRoutes = require('./routes/vendas');
const estoqueRoutes = require('./routes/estoque');
const financeiroRoutes = require('./routes/financeiro');
const funcionariosRoutes = require('./routes/funcionarios');
const dashboardRoutes = require('./routes/dashboard');
const mercadoPagoRoutes = require('./routes/mercadoPago');
const pagamentosRoutes = require('./routes/pagamentos');

const app = express();
app.theme= "express"; //apenas referencias visuais
app.set('trust proxy', 1); // necessário para funcionar corretamente atrás de proxies, como o Render
const CORS_ORIGIN = (process.env.CORS_ORIGIN || 'http://localhost:5173')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);
const allowedOrigins = ['https://gestao-bijuteria-frontend.onrender.com'];

if (process.env.NODE_ENV !== 'production') {
  allowedOrigins.push(...CORS_ORIGIN);
}

function isLocalDevelopmentOrigin(origin) {
  if (process.env.NODE_ENV === 'production') return false;

  try {
    const url = new URL(origin);
    return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  } catch {
    return false;
  }
}

app.use(helmet({
  contentSecurityPolicy: {
    directives: { imgSrc: ["'self'", 'data:', 'blob:', 'https:'] },
  },
}));
app.use(requestContext);
app.use(cors({
  origin: (origin, callback) => {
    callback(null, !origin || allowedOrigins.includes(origin) || isLocalDevelopmentOrigin(origin));
  },
  credentials: true
}));
app.use(express.json({ limit: '2mb' }));

app.get('/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok' });
  } catch (err) {
    logError(err, { requestId: res.locals.requestId, route: '/health' });
    res.status(503).json({ status: 'unavailable' });
  }
});
app.get('/ready', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', message: 'Servidor pronto para receber requisições' });
  } catch (err) {
    logError(err, { requestId: res.locals.requestId, route: '/ready' });
    res.status(503).json({ status: 'unavailable', message: 'Banco de dados indisponível' });
  }
});

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Muitas tentativas de login. Tente novamente mais tarde.' }
});

app.use('/api/auth/login', loginLimiter);
app.use('/api/auth', authRoutes);
app.use('/api/clientes', clientesRoutes);
app.use('/api/produtos', produtosRoutes);
app.use('/api/vendas', vendasRoutes);
app.use('/api/estoque', estoqueRoutes);
app.use('/api/financeiro', financeiroRoutes);
app.use('/api/funcionarios', funcionariosRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/mercado-pago', mercadoPagoRoutes);
app.use('/api/pagamentos', pagamentosRoutes);

app.use(errorHandler);

module.exports = app;
