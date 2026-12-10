import { round2 } from './money.js';

export function computeBalance(transactions) {
  let sum = 0;
  for (const t of transactions) {
    if (t.type === 'income') sum += t.amount;
    else if (t.type === 'expense') sum -= t.amount;
  }
  return round2(sum);
}
