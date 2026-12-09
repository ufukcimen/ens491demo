const toCents = (amount) => Math.round(amount * 100);
const fromCents = (cents) => (cents === 0 ? 0 : cents / 100);

function sums(transactions) {
  let income = 0;
  let expense = 0;
  for (const t of transactions) {
    if (t.type === 'income') income += toCents(t.amount);
    else if (t.type === 'expense') expense += toCents(t.amount);
  }
  return { income, expense };
}

export function computeBalance(transactions) {
  const { income, expense } = sums(transactions);
  return fromCents(income - expense);
}

export function computeMonthlyReport(transactions, month) {
  const prefix = `${month}-`;
  const inMonth = transactions.filter(
    (t) => typeof t.date === 'string' && t.date.startsWith(prefix),
  );
  const { income, expense } = sums(inMonth);
  const cats = new Map();
  for (const t of inMonth) {
    if (t.type !== 'expense') continue;
    cats.set(t.category, (cats.get(t.category) ?? 0) + toCents(t.amount));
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
