import { HttpError } from '../server.js';
import { computeMonthlyReport } from '../calc.js';

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export const routes = [
  {
    method: 'GET',
    path: '/api/reports/monthly',
    async handler(ctx) {
      const month = ctx.url.searchParams.get('month');
      if (month === null || !MONTH_RE.test(month)) {
        throw new HttpError(400, 'month must be given in YYYY-MM format');
      }
      return { status: 200, json: computeMonthlyReport(ctx.store.all(), month) };
    },
  },
];
