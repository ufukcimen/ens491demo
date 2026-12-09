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
  const prefix = month + '-';
  let income = 0;
  let expense = 0;
  const catCents = new Map();
  for (const tx of transactions) {
    if (typeof tx.date !== 'string' || !tx.date.startsWith(prefix)) continue;
    const c = toCents(tx.amount);
    if (tx.type === 'income') {
      income += c;
    } else if (tx.type === 'expense') {
      expense += c;
      catCents.set(tx.category, (catCents.get(tx.category) ?? 0) + c);
    }
  }
  const categories = {};
  for (const [name, c] of catCents) {
    // defineProperty keeps odd names such as "__proto__" as own keys
    Object.defineProperty(categories, name, {
      value: fromCents(c),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return {
    month,
    income: fromCents(income),
    expense: fromCents(expense),
    balance: fromCents(income - expense),
    categories,
  };
}
