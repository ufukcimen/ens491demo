import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.js';

export async function makeTempDataFile() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'muhasebe-'));
  return path.join(dir, 'ledger.json');
}

export async function startTestServer({ dataFile }) {
  const server = await createApp({ dataFile });
  await new Promise((resolve) => server.listen(0, resolve));
  const baseUrl = `http://localhost:${server.address().port}`;
  return {
    baseUrl,
    server,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}
