import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sendJson } from './http.js';
import { openStore } from './store.js';

const routesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'routes');

async function loadRoutes() {
  const files = (await fs.readdir(routesDir)).filter((f) => f.endsWith('.js')).sort();
  const routes = [];
  for (const file of files) {
    const mod = await import(pathToFileURL(path.join(routesDir, file)).href);
    if (Array.isArray(mod.default)) routes.push(...mod.default);
  }
  return routes;
}

export async function createServer({ dataFile } = {}) {
  const routes = await loadRoutes();
  const store = await openStore(dataFile);
  const ctx = { dataFile, store };

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const route = routes.find((r) => r.method === req.method && r.path === url.pathname);
      if (!route) {
        sendJson(res, 404, { error: 'Not found' });
        return;
      }
      await route.handler(req, res, url, ctx);
    } catch (err) {
      if (!res.headersSent) sendJson(res, 500, { error: err?.message || 'Internal error' });
      else res.end();
    }
  });
}
