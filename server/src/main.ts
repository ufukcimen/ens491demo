/** Starts the local app: the HTTP API plus the built web interface, on localhost only. */
import { spawn } from 'node:child_process';
import { createApp, openEngine } from '../../engine/src/app.ts';
import { getActiveProjectId } from '../../engine/src/home.ts';
import { createApiServer, DEFAULT_WEB_DIR } from './server.ts';

const args = process.argv.slice(2);
const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
// --home <dir> and --port <n> override AIDP_HOME and AIDP_PORT.
if (flag('--home')) process.env.AIDP_HOME = flag('--home');
const port = Number(flag('--port') ?? process.env.AIDP_PORT ?? 4317);
const host = '127.0.0.1';

// In the app, simulated tasks take a moment so their "running" state is visible.
if (process.env.AIDP_MOCK_DELAY_MS === undefined) process.env.AIDP_MOCK_DELAY_MS = '2500';

const app = createApp();
const server = createApiServer(app, { port, webDir: DEFAULT_WEB_DIR, allowedOrigins: ['http://localhost:5173', 'http://127.0.0.1:5173'] });

server.on('error', (e: NodeJS.ErrnoException) => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${port} is already in use. Is the app already running? (Set AIDP_PORT to use another port.)` : e.message);
  process.exit(1);
});

server.listen(port, host, async () => {
  const url = `http://${host}:${port}`;
  console.log(`AI Delivery Platform is running at ${url}`);
  console.log(`Data folder: ${app.homeDir}`);
  // After a restart: tasks that were running when the app stopped are flagged, never marked successful.
  try {
    if (getActiveProjectId(app.homeDir)) await openEngine(app);
  } catch {
    /* no complete plan yet */
  }
  if (!args.includes('--no-open')) {
    const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
    try {
      spawn(opener, [url], { stdio: 'ignore', detached: true }).on('error', () => undefined).unref();
    } catch {
      /* the address is printed above */
    }
  }
});

// A background task must never take the whole app down.
process.on('unhandledRejection', (reason) => console.error('Unexpected background error:', reason instanceof Error ? reason.message : reason));

// SIGHUP: the window the app runs in was closed (the usual way to stop it on Windows).
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(sig, () => {
    server.close();
    process.exit(0);
  });
}
