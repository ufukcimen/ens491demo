import { sendJson } from '../http.js';
import { computeBalance } from '../money.js';

export default [
  {
    method: 'GET',
    path: '/api/balance',
    async handler(req, res, ctx) {
      sendJson(res, 200, { balance: computeBalance(ctx.store.list()) });
    },
  },
];
