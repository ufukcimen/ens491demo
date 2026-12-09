import fs from 'node:fs/promises';

const file = (name) => new URL(`../../public/${name}`, import.meta.url);

export const routes = [
  {
    method: 'GET',
    path: '/',
    async handler() {
      const body = await fs.readFile(file('index.html'), 'utf8');
      return { status: 200, body, contentType: 'text/html; charset=utf-8' };
    },
  },
  {
    method: 'GET',
    path: '/app.js',
    async handler() {
      const body = await fs.readFile(file('app.js'), 'utf8');
      return { status: 200, body, contentType: 'text/javascript; charset=utf-8' };
    },
  },
];
