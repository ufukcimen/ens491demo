import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sendError } from './http.js';
import { loadStore } from './store.js';

const routesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'routes');

async function loadRoutes() {
  if (!fs.existsSync(routesDir)) return [];
  const files = fs.readdirSync(routesDir).filter((f) => f.endsWith('.js')).sort();
  const routes = [];
  for (const f of files) {
    const mod = await import(pathToFileURL(path.join(routesDir, f)).href);
    if (Array.isArray(mod.default)) routes.push(...mod.default);
  }
  return routes;
}

export async function createApp({ dataFile }) {
  const ctx = { dataFile };
  ctx.store = await loadStore(dataFile);
  const routes = await loadRoutes();
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const route = routes.find((r) => r.method === req.method && r.path === url.pathname);
      if (!route) return sendError(res, 404, 'Not found');
      await route.handler(req, res, ctx, url);
    } catch {
      if (!res.headersSent) sendError(res, 500, 'Internal server error');
      else res.end();
    }
  });
}

export async function startServer({ port, dataFile }) {
  const server = await createApp({ dataFile });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, () => {
      server.off('error', reject);
      resolve();
    });
  });
  return server;
}
