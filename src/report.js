import { round2 } from './money.js';

export function monthlyReport(transactions, month) {
  let income = 0;
  let expense = 0;
  const cats = {};
  for (const t of transactions) {
    if (typeof t.date !== 'string' || t.date.slice(0, 7) !== month) continue;
    if (t.type === 'income') income += t.amount;
    else if (t.type === 'expense') {
      expense += t.amount;
      cats[t.category] = (cats[t.category] ?? 0) + t.amount;
    }
  }
  const categories = {};
  for (const k of Object.keys(cats)) categories[k] = round2(cats[k]);
  return {
    month,
    income: round2(income),
    expense: round2(expense),
    balance: round2(income - expense),
    categories,
  };
}
