const cents = (amount) => Math.round(Number(amount) * 100);
const fromCents = (c) => (c === 0 ? 0 : c / 100); // also normalises -0

export function computeBalance(transactions) {
  let total = 0;
  for (const t of transactions) {
    if (t.type === 'income') total += cents(t.amount);
    else if (t.type === 'expense') total -= cents(t.amount);
  }
  return fromCents(total);
}

export function computeMonthlyReport(transactions, month) {
  const prefix = month + '-';
  let income = 0;
  let expense = 0;
  const cats = new Map();
  for (const t of transactions) {
    if (typeof t.date !== 'string' || !t.date.startsWith(prefix)) continue;
    const c = cents(t.amount);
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
