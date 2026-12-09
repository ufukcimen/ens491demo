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
      if (body === null || typeof body !== 'object' || Array.isArray(body)) {
        return ctx.sendJson(400, { error: 'request body must be valid JSON' });
      }
      // A validate step can be inserted here, before store.add.
      const tx = ctx.store.add(body);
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
