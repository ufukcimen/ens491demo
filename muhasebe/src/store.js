import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export async function loadStore(dataFile) {
  let transactions = [];
  try {
    const raw = await fs.readFile(dataFile, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.transactions)) transactions = parsed.transactions;
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  let queue = Promise.resolve();

  async function persist() {
    const tmp = `${dataFile}.tmp`;
    await fs.mkdir(path.dirname(dataFile), { recursive: true });
    await fs.writeFile(tmp, JSON.stringify({ transactions }, null, 2));
    await fs.rename(tmp, dataFile);
  }

  return {
    list() {
      return transactions.slice();
    },
    add({ type, amount, category, date, note } = {}) {
      const tx = { id: crypto.randomUUID(), type, amount, category, date, note: note ?? '' };
      const run = queue.then(async () => {
        transactions.push(tx);
        try {
          await persist();
        } catch (err) {
          transactions.splice(transactions.indexOf(tx), 1);
          throw err;
        }
        return { ...tx };
      });
      queue = run.catch(() => {});
      return run;
    },
  };
}
