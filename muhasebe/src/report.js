const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export function isValidMonth(month) {
  return typeof month === 'string' && MONTH_RE.test(month);
}

export function monthlyReport(transactions, month) {
  let income = 0;
  let expense = 0;
  const cats = new Map();
  for (const t of transactions) {
    if (typeof t.date !== 'string' || !t.date.startsWith(month + '-')) continue;
    const c = Math.round(t.amount * 100);
    if (t.type === 'income') income += c;
    else if (t.type === 'expense') {
      expense += c;
      cats.set(t.category, (cats.get(t.category) || 0) + c);
    }
  }
  const categories = {};
  for (const [name, c] of cats) {
    Object.defineProperty(categories, name, {
      value: c / 100, enumerable: true, writable: true, configurable: true,
    });
  }
  return { month, income: income / 100, expense: expense / 100, balance: (income - expense) / 100, categories };
}
