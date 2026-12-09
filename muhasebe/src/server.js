import path from 'node:path';
import { createApp } from './app.js';

const port = Number(process.env.PORT) || 3000;
const dataFile = path.resolve(process.cwd(), process.env.DATA_FILE || './data/ledger.json');

const server = await createApp({ dataFile });
server.listen(port, () => {
  console.log(`Muhasebe listening on http://localhost:${port}`);
});
