/** Writes the JSON Schema files under `schemas/` from the zod definitions in `engine/src/schemas.ts`. */
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { PLATFORM_ROOT } from '../config.ts';
import { RequirementsDocSchema, SprintPlanSchema, TaskPlanSchema } from '../schemas.ts';

const targets = {
  'requirements.schema.json': { schema: RequirementsDocSchema, title: 'Requirements document' },
  'task-plan.schema.json': { schema: TaskPlanSchema, title: 'Task plan' },
  'sprint-plan.schema.json': { schema: SprintPlanSchema, title: 'Sprint plan' },
};

const dir = path.join(PLATFORM_ROOT, 'schemas');
fs.mkdirSync(dir, { recursive: true });
for (const [file, { schema, title }] of Object.entries(targets)) {
  const json = { title, ...z.toJSONSchema(schema) };
  fs.writeFileSync(path.join(dir, file), JSON.stringify(json, null, 2) + '\n');
  console.log(`wrote schemas/${file}`);
}
