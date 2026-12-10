export function resolvePort(env) {
  if (env.PORT !== undefined && env.PORT !== '') return parseInt(env.PORT, 10);
  return 3000;
}
