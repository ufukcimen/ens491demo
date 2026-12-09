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

async function loadRoutes() {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'routes');
  let files;
  try {
    files = (await fs.readdir(dir)).filter((f) => f.endsWith('.js')).sort();
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const routes = [];
  for (const f of files) {
    const mod = await import(pathToFileURL(path.join(dir, f)).href);
    if (Array.isArray(mod.routes)) routes.push(...mod.routes);
  }
  return routes;
}

function send(res, status, contentType, body) {
  res.writeHead(status, { 'content-type': contentType });
  res.end(body);
}

export async function createApp({ dataFile }) {
  const routes = await loadRoutes();

  const store = createStore(dataFile);
  await store.load();

  // --- Shared context available to every route handler. ---
  const shared = { dataFile, store };
  // --- end shared context ---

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
      const result = await route.handler({ req, url, readJsonBody, ...shared });
      if ('json' in result) {
        send(res, result.status, 'application/json; charset=utf-8', JSON.stringify(result.json));
      } else {
        send(res, result.status, result.contentType, result.body);
      }
    } catch (err) {
      if (err instanceof HttpError) {
        send(res, err.status, 'application/json; charset=utf-8', JSON.stringify({ error: err.message }));
      } else {
        console.error(err);
        send(res, 500, 'application/json; charset=utf-8', JSON.stringify({ error: 'internal server error' }));
      }
    }
  });
}
