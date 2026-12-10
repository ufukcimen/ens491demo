import path from 'node:path';
import { startServer } from './server.js';

const port = process.env.PORT ? Number(process.env.PORT) : 3000;
const dataFile = process.env.DATA_FILE || path.resolve(process.cwd(), 'data/ledger.json');

await startServer({ port, dataFile });
console.log(`Muhasebe listening on http://localhost:${port}`);
