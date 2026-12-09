import fs from 'node:fs/promises';

const publicUrl = (name) => new URL(`../../public/${name}`, import.meta.url);

function serve(name, contentType) {
  return {
    async handler() {
      const body = await fs.readFile(publicUrl(name), 'utf8');
      return { status: 200, body, contentType };
    },
  };
}

export const routes = [
  { method: 'GET', path: '/', ...serve('index.html', 'text/html; charset=utf-8') },
  { method: 'GET', path: '/app.js', ...serve('app.js', 'text/javascript; charset=utf-8') },
];
