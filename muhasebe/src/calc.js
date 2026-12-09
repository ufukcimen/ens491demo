const toCents = (amount) => Math.round(amount * 100);
const fromCents = (cents) => (cents === 0 ? 0 : cents / 100);

export function computeBalance(transactions) {
  let cents = 0;
  for (const t of transactions) {
    if (t.type === 'income') cents += toCents(t.amount);
    else if (t.type === 'expense') cents -= toCents(t.amount);
  }
  return fromCents(cents);
}

export function computeMonthlyReport(transactions, month) {
  const prefix = month + '-';
  let income = 0;
  let expense = 0;
  const cats = new Map();
  for (const t of transactions) {
    if (typeof t.date !== 'string' || !t.date.startsWith(prefix)) continue;
    const c = toCents(t.amount);
    if (t.type === 'income') income += c;
    else if (t.type === 'expense') {
      expense += c;
      cats.set(t.category, (cats.get(t.category) ?? 0) + c);
    }
  }
  const categories = {};
  for (const [k, v] of cats) categories[k] = fromCents(v);
  return {
    month,
    income: fromCents(income),
    expense: fromCents(expense),
    balance: fromCents(income - expense),
    categories,
  };
}
