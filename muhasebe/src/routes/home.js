import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const publicFile = (name) => fileURLToPath(new URL(`../../public/${name}`, import.meta.url));

function serve(name, type) {
  return async (req, res) => {
    const data = await fs.readFile(publicFile(name));
    res.writeHead(200, { 'content-type': type, 'content-length': data.length });
    res.end(data);
  };
}

export default [
  { method: 'GET', path: '/', handler: serve('index.html', 'text/html; charset=utf-8') },
  { method: 'GET', path: '/app.js', handler: serve('app.js', 'text/javascript; charset=utf-8') },
];
