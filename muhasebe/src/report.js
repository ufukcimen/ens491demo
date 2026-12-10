export function monthlyReport(transactions, month) {
  let income = 0;
  let expense = 0;
  const cats = new Map();
  for (const t of transactions) {
    if (typeof t.date !== 'string' || t.date.slice(0, 7) !== month) continue;
    const cents = Math.round(t.amount * 100);
    if (t.type === 'income') {
      income += cents;
    } else if (t.type === 'expense') {
      expense += cents;
      cats.set(t.category, (cats.get(t.category) ?? 0) + cents);
    }
  }
  const categories = {};
  for (const [name, cents] of cats) categories[name] = cents / 100;
  return {
    month,
    income: income / 100,
    expense: expense / 100,
    balance: (income - expense) / 100,
    categories,
  };
}
