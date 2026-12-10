import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../src/server.js';

export function tempDataFile() {
  const id = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return path.join(os.tmpdir(), `muhasebe-${id}.json`);
}

export async function startServer({ dataFile } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'muhasebe-'));
  dataFile = dataFile || path.join(dir, 'ledger.json');
  const server = await createServer({ dataFile });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    dataFile,
    async stop() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
      await fs.rm(dir, { recursive: true, force: true });
    },
  };
}
