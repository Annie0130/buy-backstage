// 後台「📨 測試 LINE 群組」：傳一則測試訊息到店裡群組，確認 LINE_CHANNEL_TOKEN／LINE_GROUP_ID 設定正確
// 要帶後台密碼；只傳固定的測試文字
import { adminAuthResult, adminAuthResponse } from '../lib/auth.js';

// 群組 ID 是 C（或多人聊天 R）開頭加 32 碼：從設定值裡抓出來，多貼了空白、換行、「這個群組的 ID：」都沒關係
const lineGroupId = () => ((String(process.env.LINE_GROUP_ID || '').match(/[CR][0-9a-f]{32}/i) || [])[0] || '');
export default async (req) => {
  if (!process.env.ADMIN_PASSWORD) return Response.json({ error: '伺服器未設定 ADMIN_PASSWORD' }, { status: 500 });
  const auth = await adminAuthResult(req);
  if (auth !== 'ok') return adminAuthResponse(auth);
  if (req.method !== 'POST') return Response.json({ error: 'Method not allowed' }, { status: 405 });
  const lack = ['LINE_CHANNEL_TOKEN', 'LINE_GROUP_ID'].filter((k) => !process.env[k]);
  if (lack.length) return Response.json({ error: 'Netlify 還沒設定：' + lack.join('、') + '（設定後要重新部署）' }, { status: 500 });
  if (!lineGroupId()) return Response.json({ error: `LINE_GROUP_ID 的格式不對：應該是 C 開頭加 32 個英數字（現在填的是 ${String(process.env.LINE_GROUP_ID).length} 個字）。請到群組再傳一次 /id，只複製 C 開頭那串` }, { status: 500 });
  const now = new Date().toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false });
  const res = await fetch('https://api.line.me/v2/bot/message/push', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.LINE_CHANNEL_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ to: lineGroupId(), messages: [{ type: 'text', text: `✅ 林相攝影 收購後台 LINE 測試（${now}）\n之後「每日核對：開了保固、POS 沒結帳」的提醒會傳到這個群組。` }] }),
  });
  if (!res.ok) {
    const t = (await res.text()).slice(0, 300);
    const hint = res.status === 401 ? '（token 不對：請確認 LINE_CHANNEL_TOKEN 是 Messaging API 分頁最下面那串 long-lived token）'
      : res.status === 400 ? '（群組 ID 不對，或官方帳號不在那個群組裡）' : '';
    return Response.json({ error: `LINE 回應 ${res.status}${hint}：${t}` }, { status: 502 });
  }
  return Response.json({ ok: true });
};
