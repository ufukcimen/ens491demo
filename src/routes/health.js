import { sendJson } from '../http.js';

export default [
  {
    method: 'GET',
    path: '/api/health',
    handler(req, res) {
      sendJson(res, 200, { ok: true });
    },
  },
];
