import { toCents, fromCents } from '../money.js';

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export default [
  {
    method: 'GET',
    path: '/api/reports/monthly',
    handler(req, res, ctx) {
      const month = ctx.url.searchParams.get('month');
      if (month === null || !MONTH_RE.test(month)) {
        return ctx.sendJson(400, { error: 'month must be in YYYY-MM format' });
      }
      const prefix = `${month}-`;
      let income = 0;
      let expense = 0;
      const cats = new Map();
      for (const tx of ctx.store.list()) {
        if (typeof tx.date !== 'string' || !tx.date.startsWith(prefix)) continue;
        const c = toCents(tx.amount);
        if (tx.type === 'income') income += c;
        else if (tx.type === 'expense') {
          expense += c;
          cats.set(tx.category, (cats.get(tx.category) ?? 0) + c);
        }
      }
      const categories = {};
      for (const [k, v] of cats) categories[k] = fromCents(v);
      ctx.sendJson(200, {
        month,
        income: fromCents(income),
        expense: fromCents(expense),
        balance: fromCents(income - expense),
        categories,
      });
    },
  },
];
