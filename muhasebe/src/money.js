export function toCents(amount) {
  return Math.round(amount * 100);
}

export function fromCents(cents) {
  return cents / 100;
}

export function computeBalance(transactions) {
  let cents = 0;
  for (const t of transactions) {
    const c = toCents(t.amount);
    if (t.type === 'income') cents += c;
    else if (t.type === 'expense') cents -= c;
  }
  return fromCents(cents);
}
