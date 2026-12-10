import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/server.js';

export function tempDataFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muhasebe-'));
  return path.join(dir, 'ledger.json');
}

export async function startTestServer({ dataFile = tempDataFile() } = {}) {
  const server = await startServer({ port: 0, dataFile });
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
        server.closeAllConnections?.();
      }),
  };
}
