const cents = (amount) => Math.round(amount * 100);
const fromCents = (c) => (c === 0 ? 0 : c / 100);

function sums(transactions) {
  let income = 0;
  let expense = 0;
  for (const t of transactions) {
    if (t.type === 'income') income += cents(t.amount);
    else if (t.type === 'expense') expense += cents(t.amount);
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
  const byCat = new Map();
  for (const t of inMonth) {
    if (t.type !== 'expense') continue;
    byCat.set(t.category, (byCat.get(t.category) ?? 0) + cents(t.amount));
  }
  const categories = {};
  for (const [k, v] of byCat) categories[k] = fromCents(v);
  return {
    month,
    income: fromCents(income),
    expense: fromCents(expense),
    balance: fromCents(income - expense),
    categories,
  };
}
