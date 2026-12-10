import { sendJson, sendError, readJsonBody } from '../http.js';
import { validateTransaction } from '../validate.js';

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
      const problem = validateTransaction(body);
      if (problem) {
        return sendError(res, 400, problem);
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
