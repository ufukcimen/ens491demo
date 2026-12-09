import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public');

function serve(file, type) {
  return (req, res) => {
    const body = fs.readFileSync(path.join(publicDir, file));
    res.writeHead(200, { 'content-type': type, 'content-length': body.length });
    res.end(body);
  };
}

export default [
  { method: 'GET', path: '/', handler: serve('index.html', 'text/html; charset=utf-8') },
  { method: 'GET', path: '/app.js', handler: serve('app.js', 'text/javascript; charset=utf-8') },
];
