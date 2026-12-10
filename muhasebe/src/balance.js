export function computeBalance(transactions) {
  let cents = 0;
  for (const t of transactions) {
    const c = Math.round(t.amount * 100);
    if (t.type === 'income') cents += c;
    else if (t.type === 'expense') cents -= c;
  }
  return Math.round(cents) / 100;
}
