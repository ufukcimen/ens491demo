import { computeBalance } from '../balance.js';

async function getBalance(req, res, ctx) {
  ctx.sendJson(res, 200, { balance: computeBalance(ctx.ledger.all()) });
}

export default [{ method: 'GET', path: '/api/balance', handler: getBalance }];
