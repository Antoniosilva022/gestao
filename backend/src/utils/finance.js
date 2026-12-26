function toCents(value) {
  const amount = Number(value);
  return Number.isFinite(amount) ? Math.round(amount * 100) : NaN;
}

function paymentState({ total, paid, payment, dueDate, today }) {
  const totalCents = toCents(total);
  const paidCents = toCents(paid);
  const paymentCents = toCents(payment);

  if ([totalCents, paidCents, paymentCents].some(Number.isNaN) || paymentCents <= 0) {
    throw new Error('Valor de pagamento inválido');
  }
  if (paymentCents > totalCents - paidCents) {
    throw new Error('O valor informado excede o saldo da conta');
  }

  const newPaidCents = paidCents + paymentCents;
  const status = newPaidCents >= totalCents
    ? 'pago'
    : dueDate && dueDate < today
      ? 'vencido'
      : 'pendente';

  return { paid: newPaidCents / 100, status };
}

function addCalendarMonths(dateString, monthOffset) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateString));
  if (!match) throw new Error('Data de vencimento inválida');

  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const source = new Date(Date.UTC(year, month, day));
  if (
    source.getUTCFullYear() !== year
    || source.getUTCMonth() !== month
    || source.getUTCDate() !== day
    || !Number.isInteger(monthOffset)
    || monthOffset < 0
  ) {
    throw new Error('Data ou intervalo de recorrência inválido');
  }

  const targetMonth = month + monthOffset;
  const targetYear = year + Math.floor(targetMonth / 12);
  const normalizedMonth = targetMonth % 12;
  const lastDay = new Date(Date.UTC(targetYear, normalizedMonth + 1, 0)).getUTCDate();
  const targetDay = Math.min(day, lastDay);

  return `${targetYear}-${String(normalizedMonth + 1).padStart(2, '0')}-${String(targetDay).padStart(2, '0')}`;
}

module.exports = { toCents, paymentState, addCalendarMonths };
