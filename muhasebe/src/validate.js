const fail = (error) => ({ ok: false, error });

export function validateTransaction(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return fail('request body must be a JSON object');
  }
  const { type, amount, category, date, note } = input;

  if (type !== 'income' && type !== 'expense') {
    return fail('type must be "income" or "expense"');
  }
  if (typeof amount !== 'number' || !Number.isFinite(amount)) {
    return fail('amount must be a number');
  }
  if (amount <= 0) {
    return fail('amount must be greater than 0');
  }
  const cents = amount * 100;
  if (Math.abs(cents - Math.round(cents)) > 1e-6) {
    return fail('amount must have at most 2 decimals');
  }
  if (typeof category !== 'string' || category.trim() === '') {
    return fail('category must not be empty');
  }
  if (!isValidDate(date)) {
    return fail('date must be a valid date in YYYY-MM-DD format');
  }
  if (note !== undefined && typeof note !== 'string') {
    return fail('note must be a string');
  }
  return {
    ok: true,
    value: { type, amount, category, date, note: note === undefined ? '' : note },
  };
}

function isValidDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCFullYear(y); // years 0-99 are otherwise mapped to 19xx
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}
