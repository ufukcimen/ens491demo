import { resolvePort } from './config.js';
import { createServer } from './server.js';

const server = await createServer({ dataFile: process.env.DATA_FILE });
server.listen(resolvePort(process.env), () => {
  console.log(`Muhasebe listening on http://localhost:${server.address().port}`);
});
