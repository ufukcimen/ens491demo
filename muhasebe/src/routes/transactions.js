import crypto from 'node:crypto';
import { validateTransaction } from '../validate.js';

async function createTransaction(req, res, ctx) {
  let body;
  try {
    body = await ctx.readJson(req);
  } catch (err) {
    if (err.code === 'INVALID_JSON') {
      return ctx.sendJson(res, 400, { error: 'Request body must be valid JSON' });
    }
    throw err;
  }
  const message = validateTransaction(body);
  if (message) return ctx.sendJson(res, 400, { error: message });
  const transaction = {
    id: crypto.randomUUID(),
    type: body.type,
    amount: body.amount,
    category: body.category,
    date: body.date,
    note: typeof body.note === 'string' ? body.note : '',
  };
  await ctx.ledger.add(transaction);
  ctx.sendJson(res, 201, transaction);
}

async function listTransactions(req, res, ctx) {
  ctx.sendJson(res, 200, ctx.ledger.all());
}

export default [
  { method: 'POST', path: '/api/transactions', handler: createTransaction },
  { method: 'GET', path: '/api/transactions', handler: listTransactions },
];
