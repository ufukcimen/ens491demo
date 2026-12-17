import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { newTaskRecord, StateStore } from './state.ts';
import { tempDir } from './testing/fixtures.ts';

describe('state store', () => {
  it('persists updates and survives a restart', () => {
    const file = path.join(tempDir(), 'state.json');
    const store = new StateStore(file, 'demo');
    expect(store.read().tasks).toEqual({});
    store.update((s) => {
      s.approved = true;
      s.tasks['T-01'] = { ...newTaskRecord('T-01', 'RUNNING'), attempt: 1 };
    });
    const reopened = new StateStore(file, 'demo');
    expect(reopened.read().approved).toBe(true);
    expect(reopened.read().tasks['T-01']!.status).toBe('RUNNING');
  });

  it('writes atomically: no temporary files are left and the file is always valid JSON', () => {
    const dir = tempDir();
    const store = new StateStore(path.join(dir, 'state.json'), 'demo');
    for (let i = 0; i < 20; i++) store.update((s) => void (s.tasks[`T-${i}`] = newTaskRecord(`T-${i}`, 'FAILED')));
    expect(fs.readdirSync(dir).sort()).toEqual(['state.json']);
    expect(Object.keys(JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')).tasks)).toHaveLength(20);
  });

  it('does not write anything when the update function throws', () => {
    const store = new StateStore(path.join(tempDir(), 'state.json'), 'demo');
    store.update((s) => void (s.approved = true));
    expect(() =>
      store.update((s) => {
        s.approved = false;
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(store.read().approved).toBe(true);
    expect(fs.existsSync(store.lockFile)).toBe(false);
  });

  it('refuses to write while a live process holds the lock', () => {
    const store = new StateStore(path.join(tempDir(), 'state.json'), 'demo', { lockTimeoutMs: 150 });
    // The parent process is alive, so this lock looks like a second running process.
    fs.writeFileSync(store.lockFile, JSON.stringify({ pid: process.ppid }));
    expect(() => store.update(() => undefined)).toThrow(/Another process/);
  });

  it('replaces a stale lock left behind by a dead process', () => {
    const store = new StateStore(path.join(tempDir(), 'state.json'), 'demo', { lockTimeoutMs: 500 });
    const dead = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
    fs.writeFileSync(store.lockFile, JSON.stringify({ pid: dead.pid }));
    store.update((s) => void (s.approved = true));
    expect(store.read().approved).toBe(true);
  });
});
