import { sendJson, sendError, readJsonBody } from '../http.js';

export default [
  {
    method: 'POST',
    path: '/api/transactions',
    async handler(req, res, ctx) {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        if (err.code === 'INVALID_JSON') {
          return sendError(res, 400, 'Request body must be valid JSON');
        }
        throw err;
      }
      if (body === null || typeof body !== 'object' || Array.isArray(body)) {
        return sendError(res, 400, 'Request body must be valid JSON');
      }
      const { type, amount, category, date, note } = body;
      const stored = await ctx.store.add({ type, amount, category, date, note });
      sendJson(res, 201, stored);
    },
  },
  {
    method: 'GET',
    path: '/api/transactions',
    async handler(req, res, ctx) {
      sendJson(res, 200, ctx.store.list());
    },
  },
];
