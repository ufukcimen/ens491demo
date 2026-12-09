import fs from 'node:fs/promises';

const read = (name) => fs.readFile(new URL(`../../public/${name}`, import.meta.url), 'utf8');

export const routes = [
  {
    method: 'GET',
    path: '/',
    async handler() {
      return { status: 200, contentType: 'text/html; charset=utf-8', body: await read('index.html') };
    },
  },
  {
    method: 'GET',
    path: '/app.js',
    async handler() {
      return { status: 200, contentType: 'text/javascript; charset=utf-8', body: await read('app.js') };
    },
  },
];
