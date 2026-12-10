import fs from 'node:fs/promises';

const root = new URL('../../', import.meta.url);

function serveFile(relPath, contentType) {
  return async (req, res) => {
    try {
      const data = await fs.readFile(new URL(relPath, root));
      res.writeHead(200, {
        'content-type': contentType,
        'content-length': data.length,
      });
      res.end(data);
    } catch {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Could not read file');
    }
  };
}

export default [
  { method: 'GET', path: '/', handler: serveFile('public/index.html', 'text/html; charset=utf-8') },
  { method: 'GET', path: '/app.js', handler: serveFile('public/app.js', 'text/javascript') },
];
