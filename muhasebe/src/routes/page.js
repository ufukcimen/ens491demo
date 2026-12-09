import fs from 'node:fs/promises';

const file = (name) => new URL(`../../public/${name}`, import.meta.url);

export const routes = [
  {
    method: 'GET',
    path: '/',
    async handler() {
      return {
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: await fs.readFile(file('index.html'), 'utf8'),
      };
    },
  },
  {
    method: 'GET',
    path: '/app.js',
    async handler() {
      return {
        status: 200,
        contentType: 'text/javascript; charset=utf-8',
        body: await fs.readFile(file('app.js'), 'utf8'),
      };
    },
  },
];
