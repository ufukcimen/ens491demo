export function validateTransaction(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return 'Request body must be a JSON object';
  }
  const { type, amount, category, date, note } = body;
  if (type !== 'income' && type !== 'expense') {
    return 'Type must be income or expense';
  }
  if (typeof amount !== 'number' || !Number.isFinite(amount)) {
    return 'Amount must be a number';
  }
  if (amount <= 0) {
    return 'Amount must be greater than 0';
  }
  if (Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-6) {
    return 'Amount must have at most 2 decimals';
  }
  if (typeof category !== 'string' || category.trim() === '') {
    return 'Category must not be empty';
  }
  if (!isValidDate(date)) {
    return 'Date must be a valid date in YYYY-MM-DD format';
  }
  if (note !== undefined && typeof note !== 'string') {
    return 'Note must be text';
  }
  return null;
}

function isValidDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCFullYear(y);
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}
