import { sendJson, readJsonBody } from '../http.js';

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
      if (body === null || typeof body !== 'object' || Array.isArray(body)) {
        sendJson(res, 400, { error: 'Body must be a JSON object' });
        return;
      }
      const { type, amount, category, date, note } = body;
      const stored = await ctx.store.add({
        type,
        amount,
        category: typeof category === 'string' ? category.trim() : category,
        date,
        note: note === undefined || note === null ? '' : note,
      });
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
