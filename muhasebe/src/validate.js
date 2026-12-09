const TYPE_ERR = 'type must be "income" or "expense"';

function isRealDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCFullYear(y);
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function validateTransaction(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'request body must be a JSON object' };
  }
  const { type, amount, category, date, note } = input;
  if (type !== 'income' && type !== 'expense') return { ok: false, error: TYPE_ERR };
  if (typeof amount !== 'number' || !Number.isFinite(amount)) {
    return { ok: false, error: 'amount must be a number' };
  }
  if (amount <= 0) return { ok: false, error: 'amount must be greater than 0' };
  const cents = amount * 100;
  if (Math.abs(cents - Math.round(cents)) > 1e-6) {
    return { ok: false, error: 'amount must have at most 2 decimals' };
  }
  if (typeof category !== 'string' || category.trim() === '') {
    return { ok: false, error: 'category must not be empty' };
  }
  if (!isRealDate(date)) {
    return { ok: false, error: 'date must be a valid date in YYYY-MM-DD format' };
  }
  if (note !== undefined && typeof note !== 'string') {
    return { ok: false, error: 'note must be a string' };
  }
  return { ok: true, value: { type, amount, category, date, note: note === undefined ? '' : note } };
}
