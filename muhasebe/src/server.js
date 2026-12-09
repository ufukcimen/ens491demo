import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createStore } from './store.js';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

const routesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'routes');

async function loadRoutes() {
  let entries;
  try {
    entries = await fs.readdir(routesDir);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const routes = [];
  for (const name of entries.filter((n) => n.endsWith('.js')).sort()) {
    const mod = await import(pathToFileURL(path.join(routesDir, name)).href);
    if (Array.isArray(mod.routes)) routes.push(...mod.routes);
  }
  return routes;
}

function send(res, status, contentType, body) {
  res.writeHead(status, { 'Content-Type': contentType });
  res.end(body);
}

const JSON_TYPE = 'application/json; charset=utf-8';

export async function createApp({ dataFile }) {
  const routes = await loadRoutes();

  // --- Shared context: available to every route handler as ctx.<name>. ---
  const store = createStore(dataFile);
  await store.load();
  const shared = { store };
  // ----------------------------------------------------------------

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const route = routes.find((r) => r.method === req.method && r.path === url.pathname);
      if (!route) throw new HttpError(404, 'not found');
      const readJsonBody = async () => {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        try {
          return JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          throw new HttpError(400, 'request body must be valid JSON');
        }
      };
      const result = await route.handler({ req, url, dataFile, readJsonBody, ...shared });
      if (result.json !== undefined) {
        send(res, result.status, JSON_TYPE, JSON.stringify(result.json));
      } else {
        send(res, result.status, result.contentType, result.body);
      }
    } catch (err) {
      if (err instanceof HttpError) {
        send(res, err.status, JSON_TYPE, JSON.stringify({ error: err.message }));
      } else {
        console.error(err);
        send(res, 500, JSON_TYPE, JSON.stringify({ error: 'internal server error' }));
      }
    }
  });
}
