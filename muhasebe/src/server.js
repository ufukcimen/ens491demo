import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sendJson, readJson } from './http.js';
import { resolveDataFile } from './config.js';
import { loadLedger } from './ledger.js';

const routesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'routes');

async function loadRoutes() {
  let files = [];
  try {
    files = fs.readdirSync(routesDir).filter((f) => f.endsWith('.js')).sort();
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const routes = [];
  for (const f of files) {
    const mod = await import(pathToFileURL(path.join(routesDir, f)).href);
    if (Array.isArray(mod.default)) routes.push(...mod.default);
  }
  return routes;
}

export async function createServer(options = {}) {
  const routes = await loadRoutes();
  const ledger = await loadLedger(options.dataFile || resolveDataFile(process.env));
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const route = routes.find((r) => r.method === req.method && r.path === url.pathname);
      if (!route) return sendJson(res, 404, { error: 'Not found' });
      await route.handler(req, res, { url, options, ledger, sendJson, readJson });
    } catch (err) {
      if (!res.headersSent) sendJson(res, 500, { error: err?.message || 'Internal error' });
      else res.end();
    }
  });
}
