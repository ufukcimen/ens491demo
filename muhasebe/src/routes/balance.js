import { sumBalance } from '../money.js';

export default [
  {
    method: 'GET',
    path: '/api/balance',
    handler(req, res, ctx) {
      ctx.sendJson(200, { balance: sumBalance(ctx.store.list()) });
    },
  },
];
