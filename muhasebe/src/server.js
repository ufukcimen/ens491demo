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
  let names;
  try {
    names = await fs.readdir(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const routes = [];
  for (const name of names.filter((n) => n.endsWith('.js')).sort()) {
    const mod = await import(pathToFileURL(path.join(dir, name)).href);
    if (Array.isArray(mod.routes)) routes.push(...mod.routes);
  }
  return routes;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function send(res, result) {
  let body;
  let contentType;
  if (result && result.json !== undefined) {
    body = JSON.stringify(result.json);
    contentType = 'application/json; charset=utf-8';
  } else {
    body = result?.body ?? '';
    contentType = result?.contentType ?? 'application/octet-stream';
  }
  res.writeHead(result?.status ?? 200, {
    'Content-Type': contentType,
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

export async function createApp({ dataFile }) {
  const routes = await loadRoutes();

  const store = createStore(dataFile);
  await store.load();

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const route = routes.find((r) => r.method === req.method && r.path === url.pathname);
      if (!route) throw new HttpError(404, 'not found');
      const readJsonBody = async () => {
        const text = await readBody(req);
        try {
          return JSON.parse(text);
        } catch {
          throw new HttpError(400, 'request body must be valid JSON');
        }
      };
      const result = await route.handler({ req, url, dataFile, store, readJsonBody });
      send(res, result);
    } catch (err) {
      if (err instanceof HttpError) {
        send(res, { status: err.status, json: { error: err.message } });
      } else {
        console.error(err);
        send(res, { status: 500, json: { error: 'internal server error' } });
      }
    }
  });
}
