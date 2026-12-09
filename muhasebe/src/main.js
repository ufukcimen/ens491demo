import path from 'node:path';
import { createApp } from './server.js';

const dataFile = path.resolve(process.cwd(), process.env.DATA_FILE || './data/ledger.json');
const port = process.env.PORT === undefined || process.env.PORT === '' ? 3000 : Number(process.env.PORT);

const server = await createApp({ dataFile });
server.listen(port, () => {
  console.log(`Muhasebe listening on http://localhost:${server.address().port}`);
});
