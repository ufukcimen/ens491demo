import fs from 'node:fs/promises';
import path from 'node:path';

export async function loadLedger(dataFile) {
  let transactions = [];
  try {
    const parsed = JSON.parse(await fs.readFile(dataFile, 'utf8'));
    if (Array.isArray(parsed?.transactions)) transactions = parsed.transactions;
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }

  let counter = 0;
  let queue = Promise.resolve();

  async function save(snapshot) {
    const dir = path.dirname(dataFile);
    await fs.mkdir(dir, { recursive: true });
    const tmp = path.join(dir, `.${path.basename(dataFile)}.${process.pid}.${counter++}.tmp`);
    await fs.writeFile(tmp, JSON.stringify({ transactions: snapshot }, null, 2));
    await fs.rename(tmp, dataFile);
  }

  return {
    all() {
      return transactions.map((t) => ({ ...t }));
    },
    async add(transaction) {
      transactions.push(transaction);
      const snapshot = transactions.slice();
      const run = queue.then(() => save(snapshot));
      queue = run.catch(() => {});
      await run;
    },
  };
}
