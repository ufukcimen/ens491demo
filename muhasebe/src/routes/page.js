import fs from 'node:fs/promises';

const publicFile = (name) => new URL('../../public/' + name, import.meta.url);

const serve = (name, path, contentType) => ({
  method: 'GET',
  path,
  async handler() {
    return { status: 200, contentType, body: await fs.readFile(publicFile(name), 'utf8') };
  },
});

export const routes = [
  serve('index.html', '/', 'text/html; charset=utf-8'),
  serve('app.js', '/app.js', 'text/javascript; charset=utf-8'),
];
