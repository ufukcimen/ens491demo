import { HttpError } from '../server.js';
import { validateTransaction } from '../validate.js';

export const routes = [
  {
    method: 'POST',
    path: '/api/transactions',
    async handler(ctx) {
      const body = await ctx.readJsonBody();
      const result = validateTransaction(body);
      if (!result.ok) throw new HttpError(400, result.error);
      const stored = await ctx.store.add(result.value);
      return { status: 201, json: stored };
    },
  },
  {
    method: 'GET',
    path: '/api/transactions',
    async handler(ctx) {
      return { status: 200, json: ctx.store.all() };
    },
  },
];
