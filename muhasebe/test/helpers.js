import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../src/server.js';

export function makeTempDir() {
  return fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'muhasebe-'));
}

export async function startServer({ dataFile } = {}) {
  const server = await createServer({ dataFile });
  await new Promise((resolve) => server.listen(0, resolve));
  return {
    baseUrl: `http://localhost:${server.address().port}`,
    close: () => new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    }),
  };
}
