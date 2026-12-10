import { sendJson, sendError } from '../http.js';
import { monthlyReport } from '../report.js';

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export default [
  {
    method: 'GET',
    path: '/api/reports/monthly',
    async handler(req, res, ctx, url) {
      const month = url.searchParams.get('month');
      if (month === null || !MONTH_RE.test(month)) {
        return sendError(res, 400, 'Month must be given in YYYY-MM format');
      }
      sendJson(res, 200, monthlyReport(ctx.store.list(), month));
    },
  },
];
