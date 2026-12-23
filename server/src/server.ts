/**
 * The local HTTP API. A thin wrapper around the same functions the CLI uses.
 *
 * - Listens on 127.0.0.1 only.
 * - Rejects requests whose Host header is not a local address (DNS rebinding)
 *   and state-changing requests that are not same-origin JSON (cross-site requests).
 * - Never returns a stored secret.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {
  getSettings,
  githubFor,
  openEngine,
  readProjectFiles,
  runDoctor,
  updateSettings,
  type App,
} from '../../engine/src/app.ts';
import { apiKeySecretName, estimateCosts } from '../../engine/src/billing.ts';
import { PLATFORM_ROOT } from '../../engine/src/config.ts';
import { PlanValidationError, UserError, errorMessage } from '../../engine/src/errors.ts';
import { launchProject, resolveStartCommand, runningApp, stopProjectApp } from '../../engine/src/execution/launch.ts';
import { cancelTask, cleanupTask, republishTask, retryTask, runAllReady, startTask, type StartOptions } from '../../engine/src/execution/run.ts';
import { getGraph, getReview, getStatus, mergeTask, readTaskLog, sendBack, startSprint, syncSprint } from '../../engine/src/execution/sync.ts';
import { getActiveProjectId, listProjectIds, readProjectConfig, setActiveProjectId } from '../../engine/src/home.ts';
import { approveChanges, checkChangePlan, confirmChangeRequirements, discardChanges, finishedRounds, planChanges, readChangeRound, requestChanges, saveChangePlanEdits } from '../../engine/src/pipeline/changes.ts';
import { deleteProject, initProject, previewInit, type InitInput } from '../../engine/src/pipeline/project.ts';
import { saveProjectSettings } from '../../engine/src/pipeline/projectSettings.ts';
import { apiProviderFor } from '../../engine/src/pipeline/providers.ts';
import { approvePlan, checkPlan, confirmRequirements, decompose, intakeRequirements, planSprints, savePlanEdits } from '../../engine/src/pipeline/steps.ts';
import { getTask } from '../../engine/src/plan/loader.ts';
import { computeTaskViews } from '../../engine/src/plan/readiness.ts';
import { isSecretName, secretPresence } from '../../engine/src/secrets.ts';
import { SettingsSchema, type Settings } from '../../engine/src/settings.ts';
import { installPlan, installTool, type InstallableTool } from '../../engine/src/tools/install.ts';
import { loginCommand, runLogin, type LoginTool } from '../../engine/src/tools/login.ts';
import type { ToolId } from '../../engine/src/types.ts';
import { redactTokens } from '../../engine/src/util/redact.ts';
import { JobManager } from './jobs.ts';

export interface ServerOptions {
  port: number;
  /** Folder with the built web UI; when missing, only the API is served. */
  webDir?: string;
  /** Extra origins allowed to call the API (the Vite dev server). */
  allowedOrigins?: string[];
}

interface Ctx {
  app: App;
  jobs: JobManager;
  params: Record<string, string>;
  query: URLSearchParams;
  body: any;
}

type Handler = (ctx: Ctx) => Promise<unknown> | unknown;

const INSTALLABLE = ['claude', 'codex', 'gh'];
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.ico': 'image/x-icon', '.map': 'application/json' };

function toolParam(value: string): InstallableTool {
  if (!INSTALLABLE.includes(value)) throw new UserError('UNKNOWN_TOOL', `Unknown tool "${value}".`);
  return value as InstallableTool;
}

/** Deep-merges a partial settings object into the current settings; arrays and scalars replace. */
function mergeSettings(current: Settings, patch: unknown): Settings {
  const merge = (a: any, b: any): any => {
    if (b === null || typeof b !== 'object' || Array.isArray(b)) return b;
    const out: any = { ...a };
    for (const [k, v] of Object.entries(b)) out[k] = merge(a?.[k], v);
    return out;
  };
  return SettingsSchema.parse(merge(current, patch));
}

function startOptionsFrom(body: any): StartOptions {
  const options: StartOptions = {};
  if (typeof body?.runner === 'string') options.runner = body.runner;
  if (typeof body?.model === 'string') options.model = body.model;
  if (typeof body?.maxParallel === 'number') options.maxParallel = body.maxParallel;
  if (body?.repair === true) options.repair = true;
  if (body?.simulate && typeof body.simulate === 'string') options.runnerOptions = { behavior: body.simulate };
  return options;
}

/** Whether each credential is stored. Cached briefly: looking into the OS keychain starts a process each time. */
let presence: { at: number; value: Awaited<ReturnType<typeof secretPresence>> } | null = null;
async function cachedPresence(app: App) {
  if (!presence || Date.now() - presence.at > 30_000) presence = { at: Date.now(), value: await secretPresence(app.secrets) };
  return presence.value;
}

/** Everything the UI needs to draw the current screen. Contains no secrets. */
async function appView(app: App) {
  const settings = getSettings(app);
  const activeId = getActiveProjectId(app.homeDir);
  let project = null;
  let status = null;
  let planIssues: { code: string; message: string }[] = [];
  let canOpenProject = false;
  if (activeId) {
    const files = readProjectFiles(app, activeId);
    project = files;
    if (files.taskPlan && files.sprintPlan) {
      try {
        const ctx = await openEngine(app, activeId);
        status = getStatus(ctx);
        canOpenProject = ctx.project.repo.host !== 'practice' && resolveStartCommand(ctx) !== null;
      } catch (e) {
        planIssues = e instanceof PlanValidationError ? e.issues : [{ code: 'ERROR', message: errorMessage(e) }];
      }
    }
  }
  const tools = app.config.tools;
  return {
    settings,
    secrets: await cachedPresence(app),
    secretStore: app.secrets.kind,
    projects: listProjectIds(app.homeDir).map((id) => {
      const p = readProjectConfig(app.homeDir, id);
      return { id: p.id, name: p.name, stage: p.stage, repo: `${p.repo.owner}/${p.repo.name}`, host: p.repo.host, runningUrl: runningApp(p.id)?.url ?? null };
    }),
    activeProjectId: activeId,
    project,
    status,
    planIssues,
    /** The change round being prepared after the project was finished (null when there is none), and how many are done. */
    changes: activeId ? readChangeRound(app, activeId) : null,
    finishedRounds: activeId ? finishedRounds(app, activeId) : 0,
    /** "Open the project": whether the finished project can be started, and where it is running now. */
    canOpenProject,
    runningApp: activeId ? runningApp(activeId) : null,
    config: {
      models: app.config.models,
      pricing: app.config.pricing,
      toolsLastChecked: tools.lastChecked,
      tools: Object.fromEntries(
        (['claude', 'codex', 'gh'] as const).map((id) => [
          id,
          { displayName: tools.tools[id].displayName, provider: tools.tools[id].provider ?? null, docsUrl: tools.tools[id].docsUrl, loginCommand: loginCommand(id, app.config), manualSteps: tools.tools[id].manualSteps },
        ]),
      ),
      github: { tokenPages: tools.github.tokenPages, classicScopes: tools.github.classicScopes, fineGrainedPermissions: tools.github.fineGrainedPermissions },
    },
  };
}

const routes: [string, RegExp, Handler][] = [];
const route = (method: string, pattern: string, handler: Handler) => {
  const regex = new RegExp(`^${pattern.replace(/:([a-zA-Z]+)/g, '(?<$1>[^/]+)')}$`);
  routes.push([method, regex, handler]);
};

// ------------------------------------------------------------------ general
route('GET', '/api/app', ({ app }) => appView(app));
route('GET', '/api/doctor', ({ app }) => runDoctor(app));
route('GET', '/api/jobs/:id', ({ jobs, params }) => {
  const job = jobs.get(params.id!);
  if (!job) throw new UserError('NO_JOB', 'That action is no longer known. It may have finished before a restart.');
  return job;
});
route('POST', '/api/jobs/:id/cancel', ({ jobs, params }) => ({ cancelled: jobs.cancel(params.id!) }));

// ----------------------------------------------------------------- settings
route('PUT', '/api/settings', ({ app, body }) => updateSettings(app, (s) => mergeSettings(s, body)));
route('PUT', '/api/project-settings', ({ app, body }) => saveProjectSettings(app, readProjectFiles(app).project.id, body ?? {}));
route('GET', '/api/estimate', async ({ app, query }) => {
  const settings = getSettings(app);
  let state = null;
  let tasks: number | undefined;
  try {
    const ctx = await openEngine(app, null, { recover: false });
    state = ctx.store.exists() ? ctx.store.read() : null;
    const sprint = query.get('sprint');
    if (sprint) tasks = Number(query.get('tasks')) || ctx.plan.sprints.find((s) => s.id === sprint)?.taskIds.length;
  } catch {
    /* no plan yet: typical figures */
  }
  return estimateCosts(app.config, settings, state, tasks);
});

// ------------------------------------------------------------------ secrets
route('POST', '/api/secrets/:name', async ({ app, params, body }) => {
  const name = params.name!;
  if (!isSecretName(name)) throw new UserError('UNKNOWN_SECRET', 'Unknown credential.');
  await app.secrets.set(name, String(body?.value ?? ''));
  presence = null;
  return { stored: true };
});
route('DELETE', '/api/secrets/:name', async ({ app, params }) => {
  const name = params.name!;
  if (!isSecretName(name)) throw new UserError('UNKNOWN_SECRET', 'Unknown credential.');
  await app.secrets.delete(name);
  presence = null;
  return { stored: false };
});
route('POST', '/api/api-key/:tool/test', async ({ app, params }) => {
  const tool = params.tool as ToolId;
  if (tool !== 'claude' && tool !== 'codex') throw new UserError('UNKNOWN_TOOL', 'Unknown tool.');
  const key = await app.secrets.get(apiKeySecretName(app.config, tool));
  if (!key) return { ok: false, message: 'No key is stored yet.' };
  return apiProviderFor(app.config, tool, key).testConnection();
});
route('POST', '/api/github/validate', async ({ app }) => {
  const settings = getSettings(app);
  return githubFor(app, settings.practiceMode ? 'practice' : 'github').validateAccess();
});

// -------------------------------------------------------------------- tools
route('GET', '/api/tools/:tool/install-plan', ({ app, params }) => installPlan(toolParam(params.tool!), { config: app.config, env: app.env }));
route('POST', '/api/tools/:tool/install', ({ app, jobs, params, body }) => {
  const tool = toolParam(params.tool!);
  // The command is run only when the user confirmed it in the UI.
  if (body?.confirmed !== true) throw new UserError('CONFIRMATION_REQUIRED', 'Installing needs your confirmation.', installPlan(tool, { config: app.config, env: app.env }));
  return jobs.start(`install:${tool}`, (log) => installTool(tool, { config: app.config, env: app.env, confirmed: true, onOutput: log }));
});
route('POST', '/api/tools/:tool/login', ({ app, jobs, params }) => {
  const tool = toolParam(params.tool!) as LoginTool;
  return jobs.start(`login:${tool}`, (log, signal) => runLogin(tool, { config: app.config, env: app.env, onOutput: log, signal }));
});

// ----------------------------------------------------------------- projects
route('POST', '/api/projects/preview', ({ app, body }) => previewInit(app, body as InitInput));
route('POST', '/api/projects', ({ app, jobs, body }) => {
  const input = body?.input as InitInput;
  const confirmed = body?.confirmed === true;
  return jobs.start('project:init', () => initProject(app, input, { confirmed }));
});
route('POST', '/api/projects/:id/activate', ({ app, params }) => {
  setActiveProjectId(app.homeDir, params.id!);
  return { activeProjectId: params.id };
});
// Deleting: only from the app, and only when the repository is gone from GitHub (otherwise its address is returned).
route('DELETE', '/api/projects/:id', async ({ app, params }) => {
  const result = await deleteProject(app, params.id!);
  if (result.deleted) await stopProjectApp(params.id!);
  return result;
});

// ----------------------------------------------------------------- pipeline
route('POST', '/api/requirements/intake', ({ app, jobs, body }) =>
  jobs.start('requirements', (log, signal) => intakeRequirements(app, { text: body?.text, fileName: body?.fileName, content: body?.content }, { onProgress: (p) => log(p + '\n'), signal })),
);
route('PUT', '/api/requirements', ({ app, body }) => confirmRequirements(app, body?.doc));
route('POST', '/api/plan/generate', ({ app, jobs, body }) =>
  jobs.start('plan', async (log, signal) => {
    const steps: string[] = body?.steps ?? ['tasks', 'sprints'];
    const out: Record<string, unknown> = {};
    if (steps.includes('tasks')) {
      log('Creating tasks…\n');
      out.tasks = await decompose(app, { onProgress: (p) => log(p + '\n'), signal });
    }
    if (steps.includes('sprints')) {
      log('Planning sprints…\n');
      out.sprints = await planSprints(app, { onProgress: (p) => log(p + '\n'), signal });
    }
    return out;
  }),
);
route('POST', '/api/plan/check', ({ app, body }) => ({ issues: checkPlan(body?.taskPlan, body?.sprintPlan, readProjectFiles(app).requirements) }));
route('PUT', '/api/plan', ({ app, body }) => savePlanEdits(app, body?.taskPlan, body?.sprintPlan));
route('POST', '/api/plan/approve', ({ app }) => approvePlan(app));

// ---------------------------------------------------------------- execution
route('GET', '/api/sprints/:id/graph', async ({ app, params }) => getGraph(await openEngine(app), params.id!));
route('POST', '/api/sprints/:id/start', async ({ app, params }) => {
  startSprint(await openEngine(app), params.id!);
  return { started: params.id };
});
route('POST', '/api/sprints/:id/run-all', async ({ app, params, body }) => {
  const run = await runAllReady(await openEngine(app), params.id!, startOptionsFrom(body));
  return { queued: run.queued, started: run.started, notStarted: run.notStarted };
});
route('POST', '/api/sprints/:id/sync', async ({ app, params }) => syncSprint(await openEngine(app), params.id!));

route('GET', '/api/tasks/:id', async ({ app, params }) => {
  const ctx = await openEngine(app);
  const task = getTask(ctx.plan, params.id!);
  const state = ctx.store.exists() ? ctx.store.read() : null;
  const view = computeTaskViews(ctx.plan, state, { concurrency: ctx.settings.concurrency, retryLimit: ctx.settings.retryLimit }).get(task.id)!;
  return { task, record: state?.tasks[task.id] ?? null, view, baseBranch: ctx.project.baseBranch, retriesLeft: Math.max(0, ctx.settings.retryLimit + 1 - (state?.tasks[task.id]?.attempt ?? 0)) };
});
route('GET', '/api/tasks/:id/logs', async ({ app, params, query }) => {
  const which = query.get('which') ?? 'stdout';
  if (!['stdout', 'stderr', 'events', 'verification'].includes(which)) throw new UserError('INVALID_ARGUMENT', 'Unknown log.');
  return { which, text: readTaskLog(await openEngine(app, null, { recover: false }), params.id!, which as 'stdout', 60_000) };
});
route('GET', '/api/tasks/:id/review', async ({ app, params }) => getReview(await openEngine(app), params.id!));
route('POST', '/api/tasks/:id/start', async ({ app, params, body }) => {
  const assignee = body?.assignee;
  if (assignee !== 'ai' && assignee !== 'developer') throw new UserError('INVALID_ASSIGNEE', 'Choose AI or a developer.');
  const handle = await startTask(await openEngine(app), params.id!, assignee, startOptionsFrom(body));
  return handle.record;
});
route('POST', '/api/tasks/:id/retry', async ({ app, params, body }) => (await retryTask(await openEngine(app), params.id!, startOptionsFrom(body))).record);
route('POST', '/api/tasks/:id/cancel', async ({ app, params }) => cancelTask(await openEngine(app), params.id!));
route('POST', '/api/tasks/:id/cleanup', async ({ app, params }) => cleanupTask(await openEngine(app), params.id!));
route('POST', '/api/tasks/:id/publish', async ({ app, params }) => republishTask(await openEngine(app), params.id!));
// Merging: only ever from this explicit request, which the UI sends after a person pressed "Approve and merge".
route('POST', '/api/tasks/:id/merge', async ({ app, params, body }) => mergeTask(await openEngine(app), params.id!, { confirmed: body?.confirmed === true }));
route('POST', '/api/tasks/:id/send-back', async ({ app, params, body }) => sendBack(await openEngine(app), params.id!, String(body?.note ?? '')));

// ------------------------------------------------------------ change rounds
route('POST', '/api/changes/request', ({ app, jobs, body }) => jobs.start('changes:request', (log, signal) => requestChanges(app, { text: String(body?.text ?? '') }, { onProgress: (p) => log(p + '\n'), signal })));
route('PUT', '/api/changes/requirements', ({ app, body }) => confirmChangeRequirements(app, body?.doc));
route('POST', '/api/changes/plan', ({ app, jobs }) => jobs.start('changes:plan', (log, signal) => planChanges(app, { onProgress: (p) => log(p + '\n'), signal })));
route('POST', '/api/changes/check', ({ app, body }) => ({ issues: checkChangePlan(app, body?.taskPlan, body?.sprintPlan) }));
route('PUT', '/api/changes/plan', ({ app, body }) => {
  saveChangePlanEdits(app, body?.taskPlan, body?.sprintPlan);
  return readChangeRound(app);
});
route('POST', '/api/changes/approve', ({ app }) => approveChanges(app));
route('POST', '/api/changes/discard', ({ app }) => {
  discardChanges(app);
  return { discarded: true };
});

// ------------------------------------------------- open the finished project
route('POST', '/api/project/app/start', async ({ app }) => launchProject(await openEngine(app)));
route('POST', '/api/project/app/stop', async ({ app, body }) => ({ stopped: await stopProjectApp(typeof body?.projectId === 'string' ? body.projectId : readProjectFiles(app).project.id) }));

// ------------------------------------------------------------------- server

function isLocalHost(host: string | undefined): boolean {
  if (!host) return false;
  const name = host.replace(/:\d+$/, '').toLowerCase();
  return name === 'localhost' || name === '127.0.0.1' || name === '[::1]';
}

function readBody(req: http.IncomingMessage, limit = 4_000_000): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new UserError('TOO_LARGE', 'The request is too large.'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export function createApiServer(app: App, options: ServerOptions): http.Server {
  const jobs = new JobManager();
  const allowedOrigins = new Set([`http://127.0.0.1:${options.port}`, `http://localhost:${options.port}`, ...(options.allowedOrigins ?? [])]);

  const send = (res: http.ServerResponse, status: number, body: unknown) => {
    const text = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(text);
  };

  const serveStatic = (res: http.ServerResponse, urlPath: string) => {
    if (!options.webDir || !fs.existsSync(options.webDir)) {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('The API is running, but the web interface has not been built yet. Run "npm run web:build" (or "npm start").\n');
      return;
    }
    const rel = decodeURIComponent(urlPath === '/' ? '/index.html' : urlPath);
    let file = path.join(options.webDir, path.normalize(rel));
    if (!file.startsWith(options.webDir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(options.webDir, 'index.html');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  };

  return http.createServer(async (req, res) => {
    try {
      if (!isLocalHost(req.headers.host)) return send(res, 403, { error: { code: 'FORBIDDEN_HOST', message: 'This app only answers on localhost.' } });
      const url = new URL(req.url ?? '/', 'http://localhost');
      const method = req.method ?? 'GET';
      if (!url.pathname.startsWith('/api/')) {
        if (method !== 'GET' && method !== 'HEAD') return send(res, 405, { error: { code: 'METHOD', message: 'Method not allowed.' } });
        return serveStatic(res, url.pathname);
      }
      const origin = req.headers.origin;
      if (origin && !allowedOrigins.has(origin)) return send(res, 403, { error: { code: 'FORBIDDEN_ORIGIN', message: 'Requests from other sites are not accepted.' } });
      let body: unknown = undefined;
      if (method !== 'GET' && method !== 'HEAD') {
        // Requiring JSON keeps "simple" cross-site form posts out.
        if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) {
          return send(res, 415, { error: { code: 'JSON_REQUIRED', message: 'Send JSON.' } });
        }
        const raw = await readBody(req);
        body = raw ? JSON.parse(raw) : {};
      }
      for (const [m, regex, handler] of routes) {
        if (m !== method) continue;
        const match = regex.exec(url.pathname);
        if (!match) continue;
        const result = await handler({ app, jobs, params: (match.groups ?? {}) as Record<string, string>, query: url.searchParams, body });
        return send(res, 200, result ?? {});
      }
      return send(res, 404, { error: { code: 'NOT_FOUND', message: 'Unknown address.' } });
    } catch (e) {
      if (e instanceof PlanValidationError) return send(res, 422, { error: { code: e.code, message: redactTokens(e.message), issues: e.issues } });
      if (e instanceof UserError) return send(res, 400, { error: { code: e.code, message: redactTokens(e.message), details: e.details } });
      if (e instanceof SyntaxError) return send(res, 400, { error: { code: 'BAD_JSON', message: 'The request was not valid JSON.' } });
      if (e && typeof e === 'object' && 'issues' in e) return send(res, 400, { error: { code: 'INVALID_SETTINGS', message: 'These settings are not valid.', details: (e as { issues: unknown }).issues } });
      return send(res, 500, { error: { code: 'UNEXPECTED', message: redactTokens(errorMessage(e)) } });
    }
  });
}

export const DEFAULT_WEB_DIR = path.join(PLATFORM_ROOT, 'web', 'dist');
