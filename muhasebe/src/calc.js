const cents = (n) => Math.round(n * 100);
const norm = (c) => {
  const v = c / 100;
  return v === 0 ? 0 : v;
};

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
  return norm(income - expense);
}

export function computeMonthlyReport(transactions, month) {
  const prefix = `${month}-`;
  const inMonth = transactions.filter(
    (t) => typeof t.date === 'string' && t.date.startsWith(prefix),
  );
  const { income, expense } = sums(inMonth);
  const catCents = new Map();
  for (const t of inMonth) {
    if (t.type !== 'expense') continue;
    catCents.set(t.category, (catCents.get(t.category) ?? 0) + cents(t.amount));
  }
  const categories = {};
  for (const [k, v] of catCents) categories[k] = norm(v);
  return {
    month,
    income: norm(income),
    expense: norm(expense),
    balance: norm(income - expense),
    categories,
  };
}
