import { computeBalance } from '../calc.js';

export const routes = [
  {
    method: 'GET',
    path: '/api/balance',
    async handler(ctx) {
      return { status: 200, json: { balance: computeBalance(ctx.store.all()) } };
    },
  },
];
