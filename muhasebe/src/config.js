import path from 'node:path';

export function resolvePort(env) {
  if (env.PORT !== undefined && env.PORT !== '') return parseInt(env.PORT, 10);
  return 3000;
}

export function resolveDataFile(env) {
  if (env.DATA_FILE !== undefined && env.DATA_FILE !== '') return path.resolve(env.DATA_FILE);
  return path.resolve('data/ledger.json');
}
