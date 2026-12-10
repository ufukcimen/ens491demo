import crypto from 'node:crypto';

async function createTransaction(req, res, ctx) {
  const body = await ctx.readJson(req);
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
