function logError(error, context = {}) {
  console.error(JSON.stringify({
    level: 'error',
    timestamp: new Date().toISOString(),
    request_id: context.requestId || null,
    route: context.route || null,
    error: {
      name: error?.name || 'Error',
      code: error?.code || null,
      message: error?.message || 'Unknown error',
    },
  }));
}

function reportControllerError(res, error, fallback = 'Erro interno do servidor', status = 500) {
  logError(error, { requestId: res.locals?.requestId, route: res.locals?.route });
  const isDatabaseError = Boolean(error?.code);
  const safeStatus = isDatabaseError ? 500 : status;
  const message = safeStatus === 500 ? fallback : (error?.message || fallback);
  return res.status(safeStatus).json({
    error: message,
    ...(res.locals?.requestId ? { request_id: res.locals.requestId } : {}),
  });
}

module.exports = { logError, reportControllerError };
