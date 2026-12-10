import { sendJson, readJsonBody } from '../http.js';
import { validateTransaction } from '../validate.js';

export default [
  {
    method: 'POST',
    path: '/api/transactions',
    async handler(req, res, url, ctx) {
      let body;
      try {
        body = await readJsonBody(req);
      } catch {
        sendJson(res, 400, { error: 'Invalid JSON body' });
        return;
      }
      const result = validateTransaction(body);
      if (!result.ok) {
        sendJson(res, 400, { error: result.error });
        return;
      }
      const stored = await ctx.store.add(result.value);
      sendJson(res, 201, stored);
    },
  },
  {
    method: 'GET',
    path: '/api/transactions',
    handler(req, res, url, ctx) {
      sendJson(res, 200, ctx.store.list());
    },
  },
];
