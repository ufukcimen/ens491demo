import { validateTransaction } from '../validate.js';

export default [
  {
    method: 'POST',
    path: '/api/transactions',
    async handler(req, res, ctx) {
      let body;
      try {
        body = await ctx.readJsonBody();
      } catch {
        return ctx.sendJson(400, { error: 'request body must be valid JSON' });
      }
      const result = validateTransaction(body);
      if (result.error) {
        return ctx.sendJson(400, { error: result.error });
      }
      const tx = ctx.store.add(result.value);
      ctx.sendJson(201, tx);
    },
  },
  {
    method: 'GET',
    path: '/api/transactions',
    handler(req, res, ctx) {
      ctx.sendJson(200, ctx.store.list());
    },
  },
];
