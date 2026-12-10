import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export async function openStore(dataFile) {
  let transactions = [];
  try {
    const parsed = JSON.parse(await fs.readFile(dataFile, 'utf8'));
    if (Array.isArray(parsed?.transactions)) transactions = parsed.transactions;
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  let writing = Promise.resolve();
  async function persist() {
    const json = JSON.stringify({ transactions }, null, 2);
    await fs.mkdir(path.dirname(dataFile), { recursive: true });
    const tmp = `${dataFile}.${process.pid}.${randomUUID()}.tmp`;
    await fs.writeFile(tmp, json, 'utf8');
    await fs.rename(tmp, dataFile);
  }

  return {
    list() {
      return transactions.slice();
    },
    async add(tx) {
      const stored = { id: randomUUID(), ...tx };
      const next = writing.then(() => {
        transactions.push(stored);
        return persist();
      });
      writing = next.catch(() => {});
      await next;
      return stored;
    },
  };
}
