const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isRealDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function validateTransaction(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'request body must be a JSON object' };
  }
  const { type, amount, category, date, note } = body;
  if (type !== 'income' && type !== 'expense') {
    return { error: 'type must be income or expense' };
  }
  if (typeof amount !== 'number' || !Number.isFinite(amount)) {
    return { error: 'amount must be a number' };
  }
  if (amount <= 0) return { error: 'amount must be greater than 0' };
  if (Math.round(amount * 100) / 100 !== amount) {
    return { error: 'amount must have at most 2 decimals' };
  }
  if (typeof category !== 'string' || category.trim() === '') {
    return { error: 'category must not be empty' };
  }
  if (!isRealDate(date)) {
    return { error: 'date must be a valid date in YYYY-MM-DD format' };
  }
  if (note !== undefined && typeof note !== 'string') {
    return { error: 'note must be a string' };
  }
  return {
    value: { type, amount, category: category.trim(), date, note: note === undefined ? '' : note },
  };
}
