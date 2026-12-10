import fs from 'node:fs/promises';

const publicUrl = (name) => new URL('../../public/' + name, import.meta.url);

function serve(name, contentType) {
  return async (req, res) => {
    const body = await fs.readFile(publicUrl(name));
    res.writeHead(200, { 'Content-Type': contentType, 'Content-Length': body.length });
    res.end(body);
  };
}

export default [
  { method: 'GET', path: '/', handler: serve('index.html', 'text/html; charset=utf-8') },
  { method: 'GET', path: '/app.js', handler: serve('app.js', 'text/javascript; charset=utf-8') },
];
