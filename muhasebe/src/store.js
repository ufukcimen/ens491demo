import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

export function createStore(dataFile) {
  let transactions = [];

  async function write(list) {
    const dir = path.dirname(dataFile);
    await fs.mkdir(dir, { recursive: true });
    const tmp = path.join(dir, `.${path.basename(dataFile)}.${process.pid}.${crypto.randomUUID()}.tmp`);
    try {
      await fs.writeFile(tmp, JSON.stringify({ transactions: list }, null, 2) + '\n', 'utf8');
      await fs.rename(tmp, dataFile);
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
  }

  return {
    async load() {
      let text;
      try {
        text = await fs.readFile(dataFile, 'utf8');
      } catch (err) {
        if (err.code === 'ENOENT') {
          transactions = [];
          return;
        }
        throw new Error(`cannot read data file ${dataFile}: ${err.message}`);
      }
      let data;
      try {
        data = JSON.parse(text);
      } catch (err) {
        throw new Error(`data file ${dataFile} is not valid JSON: ${err.message}`);
      }
      if (data === null || typeof data !== 'object' || !Array.isArray(data.transactions)) {
        throw new Error(`data file ${dataFile} is not in the expected format: an object with a "transactions" array`);
      }
      transactions = data.transactions;
    },

    all() {
      return [...transactions];
    },

    async add(tx) {
      const stored = {
        id: crypto.randomUUID(),
        type: tx.type,
        amount: tx.amount,
        category: tx.category,
        date: tx.date,
        note: tx.note,
      };
      transactions.push(stored);
      try {
        await write(transactions);
      } catch (err) {
        const i = transactions.lastIndexOf(stored);
        if (i !== -1) transactions.splice(i, 1);
        throw err;
      }
      return stored;
    },
  };
}
