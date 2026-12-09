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

  // Serialize writes so concurrent adds never interleave.
  let queue = Promise.resolve();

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
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch (err) {
        throw new Error(`data file ${dataFile} is not valid JSON: ${err.message}`);
      }
      if (
        parsed === null ||
        typeof parsed !== 'object' ||
        !Array.isArray(parsed.transactions) ||
        parsed.transactions.some((t) => t === null || typeof t !== 'object' || Array.isArray(t))
      ) {
        throw new Error(`data file ${dataFile} has an unexpected format: expected {"transactions": [...]}`);
      }
      transactions = parsed.transactions;
    },

    all() {
      return transactions.slice();
    },

    add(tx) {
      const run = async () => {
        const { type, amount, category, date, note } = tx;
        const stored = { id: crypto.randomUUID(), type, amount, category, date, note };
        const next = [...transactions, stored];
        transactions.push(stored);
        try {
          await write(next);
        } catch (err) {
          const i = transactions.indexOf(stored);
          if (i !== -1) transactions.splice(i, 1);
          throw err;
        }
        return stored;
      };
      const result = queue.then(run, run);
      queue = result.catch(() => {});
      return result;
    },
  };
}
