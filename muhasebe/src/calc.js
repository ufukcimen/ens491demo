const toCents = (amount) => Math.round(amount * 100);
const fromCents = (cents) => (cents === 0 ? 0 : cents / 100);

function sumCents(transactions, type) {
  let total = 0;
  for (const t of transactions) {
    if (t.type === type) total += toCents(t.amount);
  }
  return total;
}

export function computeBalance(transactions) {
  return fromCents(sumCents(transactions, 'income') - sumCents(transactions, 'expense'));
}

export function computeMonthlyReport(transactions, month) {
  const prefix = `${month}-`;
  const inMonth = transactions.filter((t) => typeof t.date === 'string' && t.date.startsWith(prefix));
  const income = sumCents(inMonth, 'income');
  const expense = sumCents(inMonth, 'expense');
  const cents = {};
  for (const t of inMonth) {
    if (t.type !== 'expense') continue;
    cents[t.category] = (cents[t.category] ?? 0) + toCents(t.amount);
  }
  const categories = {};
  for (const [k, v] of Object.entries(cents)) categories[k] = fromCents(v);
  return {
    month,
    income: fromCents(income),
    expense: fromCents(expense),
    balance: fromCents(income - expense),
    categories,
  };
}
