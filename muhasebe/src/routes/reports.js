import { isValidMonth, monthlyReport } from '../report.js';

async function getMonthly(req, res, ctx) {
  const month = ctx.url.searchParams.get('month');
  if (!isValidMonth(month)) {
    return ctx.sendJson(res, 400, { error: 'Month must be given in YYYY-MM format' });
  }
  ctx.sendJson(res, 200, monthlyReport(ctx.ledger.all(), month));
}

export default [{ method: 'GET', path: '/api/reports/monthly', handler: getMonthly }];
