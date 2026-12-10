import { sendJson } from '../http.js';
import { computeBalance } from '../balance.js';

export default [
  {
    method: 'GET',
    path: '/api/balance',
    handler(req, res, url, ctx) {
      sendJson(res, 200, { balance: computeBalance(ctx.store.list()) });
    },
  },
];
