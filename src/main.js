import path from 'node:path';
import { createServer } from './server.js';

const port = Number(process.env.PORT) || 3000;
const dataFile = path.resolve(process.cwd(), process.env.DATA_FILE || './data/ledger.json');

const server = await createServer({ dataFile });
server.listen(port, () => {
  console.log(`Muhasebe listening on http://localhost:${port}`);
});
