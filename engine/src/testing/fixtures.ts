/** Shared helpers for tests. Not used by production code. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RawSprintPlan, RawTaskPlan, RequirementsDoc } from '../schemas.ts';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const EXAMPLE_DIR = path.join(REPO_ROOT, 'examples', 'mini-kanban');

export function readExample<T>(name: string): T {
  return JSON.parse(fs.readFileSync(path.join(EXAMPLE_DIR, name), 'utf8')) as T;
}

export const exampleRequirements = () => readExample<RequirementsDoc>('requirements.json');
export const exampleTaskPlan = () => readExample<RawTaskPlan>('task-plan.json');
export const exampleSprintPlan = () => readExample<RawSprintPlan>('sprint-plan.json');

export function tempDir(prefix = 'aidp-test-'): string {
  // realpath: macOS temp folders are symlinks, and Git reports real paths.
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

export function task(id: string, overrides: Partial<RawTaskPlan['tasks'][number]> = {}): RawTaskPlan['tasks'][number] {
  return {
    id,
    title: `Task ${id}`,
    description: `Do the work of ${id}.`,
    requirementIds: [],
    acceptanceCriteria: [{ text: `${id} works.`, verifiedBy: 'test' }],
    dependencies: [],
    filesToCreate: [`src/${id.toLowerCase()}.txt`],
    filesToModify: [],
    ...overrides,
  };
}

/**
 * A small synthetic plan used by most unit tests:
 *
 *   T-01 -> T-02 -> T-04
 *   T-01 -> T-03 -> T-04      (S1: [T-01] [T-02, T-03], S2: [T-04])
 */
export function smallTaskPlan(): RawTaskPlan {
  return {
    schemaVersion: 1,
    verificationCommand: 'node verify.js',
    setupCommand: null,
    tasks: [
      task('T-01', { filesToCreate: ['verify.js', 'src/t-01.txt'] }),
      task('T-02', { dependencies: ['T-01'] }),
      task('T-03', { dependencies: ['T-01'] }),
      task('T-04', { dependencies: ['T-02', 'T-03'] }),
    ],
  };
}

export function smallSprintPlan(): RawSprintPlan {
  return {
    schemaVersion: 1,
    sprints: [
      { id: 'S1', goal: 'Foundation and two parallel features.', taskIds: ['T-01', 'T-02', 'T-03'], waves: [['T-01'], ['T-02', 'T-03']] },
      { id: 'S2', goal: 'Integration.', taskIds: ['T-04'], waves: [['T-04']] },
    ],
  };
}
