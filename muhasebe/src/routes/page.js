import fs from 'node:fs/promises';

const publicFile = (name) => new URL('../../public/' + name, import.meta.url);

export const routes = [
  {
    method: 'GET',
    path: '/',
    async handler() {
      const body = await fs.readFile(publicFile('index.html'), 'utf8');
      return { status: 200, contentType: 'text/html; charset=utf-8', body };
    },
  },
  {
    method: 'GET',
    path: '/app.js',
    async handler() {
      const body = await fs.readFile(publicFile('app.js'), 'utf8');
      return { status: 200, contentType: 'text/javascript; charset=utf-8', body };
    },
  },
];
