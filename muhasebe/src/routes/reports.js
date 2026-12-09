import { computeMonthlyReport } from '../calc.js';

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export const routes = [
  {
    method: 'GET',
    path: '/api/reports/monthly',
    async handler(ctx) {
      const month = ctx.url.searchParams.get('month');
      if (month === null || !MONTH_RE.test(month)) {
        return { status: 400, json: { error: 'month must be given in YYYY-MM format' } };
      }
      return { status: 200, json: computeMonthlyReport(ctx.store.all(), month) };
    },
  },
];
