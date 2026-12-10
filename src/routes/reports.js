import { sendJson } from '../http.js';
import { monthlyReport } from '../report.js';

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export default [
  {
    method: 'GET',
    path: '/api/reports/monthly',
    handler(req, res, url, ctx) {
      const month = url.searchParams.get('month');
      if (!month || !MONTH_RE.test(month)) {
        sendJson(res, 400, { error: 'month query parameter is required and must be in YYYY-MM format' });
        return;
      }
      sendJson(res, 200, monthlyReport(ctx.store.list(), month));
    },
  },
];
