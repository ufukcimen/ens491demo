export function toCents(amount) {
  return Math.round(amount * 100);
}

export function fromCents(cents) {
  return cents / 100;
}

export function sumBalance(transactions) {
  let cents = 0;
  for (const tx of transactions) {
    const c = toCents(tx.amount);
    if (tx.type === 'income') cents += c;
    else if (tx.type === 'expense') cents -= c;
  }
  return fromCents(cents);
}
