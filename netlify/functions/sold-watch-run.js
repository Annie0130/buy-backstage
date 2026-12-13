// 後台「🔔 立刻檢查今天賣掉的」：馬上跑一次自動下架的第一段（今天銀豹賣掉的 → 標待下架），約 1 次銀豹 API
// 不傳 LINE（排程那邊會傳）；真正到飛鼠下架還是控制台做
import { adminAuthResult, adminAuthResponse } from '../lib/auth.js';
import { runSoldWatch, soldWatchReady } from './sold-watch.js';

export default async (req) => {
  if (!process.env.ADMIN_PASSWORD) return Response.json({ error: '伺服器未設定 ADMIN_PASSWORD' }, { status: 500 });
  const auth = await adminAuthResult(req);
  if (auth !== 'ok') return adminAuthResponse(auth);
  if (req.method !== 'POST') return Response.json({ error: 'Method not allowed' }, { status: 405 });
  if (!soldWatchReady()) return Response.json({ error: 'Netlify 還沒設定銀豹金鑰或 AIRTABLE_TOKEN' }, { status: 500 });
  try {
    const r = await runSoldWatch({ notify: false });
    return Response.json({ ok: true, ...r });
  } catch (e) { return Response.json({ error: e.message }, { status: 502 }); }
};
