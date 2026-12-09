import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';

export function tempDataFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muhasebe-'));
  return path.join(dir, 'ledger.json');
}

export async function startServer({ dataFile } = {}) {
  const server = await createApp({ dataFile });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    }),
  };
}
