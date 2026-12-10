const fail = (error) => ({ ok: false, error });

function isRealDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCFullYear(y); // years 0-99 would otherwise map to 1900+
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function validateTransaction(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return fail('Body must be a JSON object');
  }
  const { type, amount, category, date, note } = body;

  if (type !== 'income' && type !== 'expense') {
    return fail('Type must be either "income" or "expense"');
  }
  if (typeof amount !== 'number' || !Number.isFinite(amount)) {
    return fail('Amount must be a number');
  }
  if (amount <= 0) {
    return fail('Amount must be greater than 0');
  }
  if (Number(amount.toFixed(2)) !== amount) {
    return fail('Amount must have at most 2 decimals');
  }
  if (typeof category !== 'string' || category.trim() === '') {
    return fail('Category is required and must not be empty');
  }
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return fail('Date must be in YYYY-MM-DD format');
  }
  if (!isRealDate(date)) {
    return fail('Date must be a real calendar day');
  }
  if (note !== undefined && typeof note !== 'string') {
    return fail('Note must be a string');
  }

  return {
    ok: true,
    value: { type, amount, category: category.trim(), date, note: note === undefined ? '' : note },
  };
}
