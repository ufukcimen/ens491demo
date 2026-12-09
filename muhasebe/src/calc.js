const cents = (n) => Math.round(n * 100);
const norm = (c) => (c === 0 ? 0 : c / 100);

export function computeBalance(transactions) {
  let total = 0;
  for (const t of transactions) {
    if (t.type === 'income') total += cents(t.amount);
    else if (t.type === 'expense') total -= cents(t.amount);
  }
  return norm(total);
}

export function computeMonthlyReport(transactions, month) {
  const prefix = `${month}-`;
  let income = 0;
  let expense = 0;
  const cat = new Map();
  for (const t of transactions) {
    if (typeof t.date !== 'string' || !t.date.startsWith(prefix)) continue;
    const c = cents(t.amount);
    if (t.type === 'income') income += c;
    else if (t.type === 'expense') {
      expense += c;
      cat.set(t.category, (cat.get(t.category) || 0) + c);
    }
  }
  const categories = {};
  for (const [k, v] of cat) {
    Object.defineProperty(categories, k, {
      value: norm(v),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return {
    month,
    income: norm(income),
    expense: norm(expense),
    balance: norm(income - expense),
    categories,
  };
}
