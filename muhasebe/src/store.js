import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function createStore(dataFile) {
  let transactions = [];
  if (fs.existsSync(dataFile)) {
    const data = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    transactions = Array.isArray(data.transactions) ? data.transactions : [];
  }

  return {
    list() {
      return transactions.slice();
    },
    add({ type, amount, category, date, note }) {
      const tx = {
        id: crypto.randomUUID(),
        type,
        amount,
        category,
        date,
        note: note === undefined || note === null ? '' : note,
      };
      transactions.push(tx);
      fs.mkdirSync(path.dirname(dataFile), { recursive: true });
      fs.writeFileSync(dataFile, JSON.stringify({ transactions }, null, 2));
      return tx;
    },
  };
}
