import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createStore } from './store.js';
import { fileURLToPath, pathToFileURL } from 'node:url';

const routesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'routes');

async function loadRoutes() {
  const files = fs.readdirSync(routesDir).filter((f) => f.endsWith('.js')).sort();
  const routes = [];
  for (const file of files) {
    const mod = await import(pathToFileURL(path.join(routesDir, file)).href);
    routes.push(...mod.default);
  }
  return routes;
}

export async function createApp({ dataFile } = {}) {
  const routes = await loadRoutes();
  const store = createStore(dataFile);

  return http.createServer(async (req, res) => {
    const sendJson = (status, value) => {
      const body = JSON.stringify(value);
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': Buffer.byteLength(body),
      });
      res.end(body);
    };
    try {
      const url = new URL(req.url, 'http://localhost');
      const route = routes.find((r) => r.method === req.method && r.path === url.pathname);
      if (!route) return sendJson(404, { error: 'not found' });
      const readJsonBody = async () => {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        try {
          return JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          throw new Error('request body must be valid JSON');
        }
      };
      await route.handler(req, res, { url, sendJson, readJsonBody, dataFile, store });
    } catch {
      if (!res.headersSent) sendJson(500, { error: 'internal error' });
      else res.end();
    }
  });
}
