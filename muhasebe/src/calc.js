const toCents = (amount) => Math.round(amount * 100);
const fromCents = (cents) => (cents === 0 ? 0 : cents / 100);

export function computeBalance(transactions) {
  let cents = 0;
  for (const tx of transactions) {
    const c = toCents(tx.amount);
    if (tx.type === 'income') cents += c;
    else if (tx.type === 'expense') cents -= c;
  }
  return fromCents(cents);
}

export function computeMonthlyReport(transactions, month) {
  const prefix = `${month}-`;
  let income = 0;
  let expense = 0;
  const cats = new Map();
  for (const tx of transactions) {
    if (typeof tx.date !== 'string' || !tx.date.startsWith(prefix)) continue;
    const c = toCents(tx.amount);
    if (tx.type === 'income') {
      income += c;
    } else if (tx.type === 'expense') {
      expense += c;
      cats.set(tx.category, (cats.get(tx.category) ?? 0) + c);
    }
  }
  const categories = Object.fromEntries(
    [...cats].map(([name, c]) => [name, fromCents(c)]),
  );
  return {
    month,
    income: fromCents(income),
    expense: fromCents(expense),
    balance: fromCents(income - expense),
    categories,
  };
}
