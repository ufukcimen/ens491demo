import { describe, expect, it } from 'vitest';
import { UserError } from '../errors.ts';
import { smallTaskPlan } from '../testing/fixtures.ts';
import { createTestProject } from '../testing/harness.ts';
import { launchProject, resolveStartCommand, runningApp, stopProjectApp } from './launch.ts';

const SERVER = `
const http = require('http');
http.createServer((req, res) => res.end(JSON.stringify({ hello: 'kanban', token: process.env.GH_TOKEN || null })))
  .listen(Number(process.env.PORT), '127.0.0.1', () => console.log('listening on http://127.0.0.1:' + process.env.PORT));
`;

describe('open the finished project', () => {
  it('starts the project with its start command on a free port, without credentials, and stops it again', async () => {
    const taskPlan = { ...smallTaskPlan(), startCommand: 'node server.js' };
    const p = await createTestProject({ host: 'github', taskPlan, initialFiles: { 'README.md': '# app\n', 'server.js': SERVER }, env: { GH_TOKEN: 'ghp_parenttoken000000000000000000' } });
    expect(resolveStartCommand(p.ctx)).toBe('node server.js');
    const app = await launchProject(p.ctx);
    try {
      expect(app.url).toBe(`http://127.0.0.1:${app.port}`);
      expect(app.port).toBeGreaterThanOrEqual(4400);
      const body = (await (await fetch(app.url)).json()) as { hello: string; token: string | null };
      expect(body).toEqual({ hello: 'kanban', token: null }); // the project does not see the GitHub token
      expect(runningApp(p.ctx.project.id)?.pid).toBe(app.pid);
      // Asking again returns the running one instead of starting a second copy.
      expect((await launchProject(p.ctx)).pid).toBe(app.pid);
    } finally {
      expect(await stopProjectApp(p.ctx.project.id)).toBe(true);
    }
    expect(runningApp(p.ctx.project.id)).toBeNull();
    await expect(fetch(app.url)).rejects.toThrow();
  });

  it('uses the npm "start" script when the plan names no start command, and a project setting overrides both', async () => {
    const p = await createTestProject({ host: 'github', initialFiles: { 'package.json': JSON.stringify({ name: 'x', scripts: { start: 'node server.js' } }), 'server.js': SERVER } });
    expect(resolveStartCommand(p.ctx)).toBe('npm start');
    p.ctx.project.startCommand = 'node server.js';
    expect(resolveStartCommand(p.ctx)).toBe('node server.js');
  });

  it('explains when there is nothing to start or the project does not come up', async () => {
    const nothing = await createTestProject({ host: 'github' });
    await expect(launchProject(nothing.ctx)).rejects.toMatchObject({ code: 'NO_START_COMMAND' });

    const practice = await createTestProject();
    let message = '';
    try {
      await launchProject(practice.ctx);
    } catch (e) {
      message = (e as UserError).message;
    }
    expect(message).toContain('practice project');

    const broken = await createTestProject({ host: 'github', taskPlan: { ...smallTaskPlan(), startCommand: 'node crash.js' }, initialFiles: { 'crash.js': "console.error('boom: cannot open database'); process.exit(3);" } });
    await expect(launchProject(broken.ctx, { readyTimeoutMs: 5000 })).rejects.toThrow(/stopped right after starting \(exit code 3\)[\s\S]*boom: cannot open database/);
    expect(runningApp(broken.ctx.project.id)).toBeNull();
  });
});
