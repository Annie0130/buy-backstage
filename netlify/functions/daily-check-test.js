// 後台「🧪 測試每日核對」：馬上跑一次「保固書 vs 銀豹結帳」比對，只回結果給後台看，不傳 LINE
// 用掉約 2 次銀豹 API（今天＋昨天的銷售單）
import { adminAuthResult, adminAuthResponse } from '../lib/auth.js';
import { runCheck, message } from './daily-check.js';

export default async (req) => {
  if (!process.env.ADMIN_PASSWORD) return Response.json({ error: '伺服器未設定 ADMIN_PASSWORD' }, { status: 500 });
  const auth = await adminAuthResult(req);
  if (auth !== 'ok') return adminAuthResponse(auth);
  if (req.method !== 'POST') return Response.json({ error: 'Method not allowed' }, { status: 405 });
  const lack = ['WARRANTY_API_URL', 'WARRANTY_READ_KEY'].filter((k) => !process.env[k]);
  if (!(process.env.POSPAL_APPID || process.env.POSPAL_APP_ID)) lack.push('POSPAL_APPID');
  if (lack.length) return Response.json({ error: 'Netlify 還沒設定：' + lack.join('、') + '（設定後要重新部署）' }, { status: 500 });
  try {
    const r = await runCheck(2);
    return Response.json({ ok: true, checked: r.checked, missing: r.missing, text: r.missing.length ? message(r.missing) : '' });
  } catch (e) {
    const hint = /401/.test(e.message) ? '（保固系統拒絕：兩邊的 WARRANTY_READ_KEY 不一樣，或保固系統那邊改完沒有 Redeploy）'
      : /404/.test(e.message) ? '（WARRANTY_API_URL 網址不對，應該是 https://linscam-warranty.vercel.app/api/warranties/recent）' : '';
    return Response.json({ error: e.message + hint }, { status: 502 });
  }
};
