import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export function createStore(dataFile) {
  let transactions = [];

  async function load() {
    let text;
    try {
      text = await fs.readFile(dataFile, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') {
        transactions = [];
        return;
      }
      throw err;
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      throw new Error(`Data file ${dataFile} is not valid JSON: ${err.message}`);
    }
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.transactions)) {
      throw new Error(
        `Data file ${dataFile} is not in the expected format: { "transactions": [ ... ] }`,
      );
    }
    transactions = parsed.transactions;
  }

  async function write(list) {
    const dir = path.dirname(dataFile);
    await fs.mkdir(dir, { recursive: true });
    const tmp = path.join(
      dir,
      `.${path.basename(dataFile)}.${process.pid}.${crypto.randomUUID()}.tmp`,
    );
    try {
      await fs.writeFile(tmp, JSON.stringify({ transactions: list }, null, 2) + '\n');
      await fs.rename(tmp, dataFile);
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
  }

  // Serialize writes so concurrent adds cannot interleave.
  let queue = Promise.resolve();

  function add(tx) {
    const run = async () => {
      const { type, amount, category, date, note } = tx;
      const stored = { id: crypto.randomUUID(), type, amount, category, date, note };
      transactions.push(stored);
      try {
        await write(transactions);
      } catch (err) {
        const i = transactions.lastIndexOf(stored);
        if (i !== -1) transactions.splice(i, 1);
        throw err;
      }
      return stored;
    };
    const result = queue.then(run);
    queue = result.catch(() => {});
    return result;
  }

  return {
    load,
    all: () => transactions.slice(),
    add,
  };
}
