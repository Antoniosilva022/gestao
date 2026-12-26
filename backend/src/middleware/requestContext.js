const { randomUUID } = require('node:crypto');
const { logError } = require('../utils/logger');

function requestContext(req, res, next) {
  const requestId = randomUUID();
  res.locals.requestId = requestId;
  res.locals.route = req.originalUrl;
  res.setHeader('X-Request-ID', requestId);
  next();
}

function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);

  logError(err, { requestId: res.locals.requestId, route: req.originalUrl });
  const status = Number(err.status) >= 400 && Number(err.status) < 600 ? Number(err.status) : 500;
  const message = status === 500 ? 'Erro interno do servidor' : err.message;
  res.status(status).json({ error: message, request_id: res.locals.requestId });
}

module.exports = { requestContext, errorHandler };
