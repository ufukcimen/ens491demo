export default [
  {
    method: 'GET',
    path: '/api/health',
    handler(req, res, ctx) {
      ctx.sendJson(200, { ok: true });
    },
  },
];
