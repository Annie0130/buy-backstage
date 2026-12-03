// 傳 LINE 到店裡群組（LINE 官方帳號 Messaging API push）。LINE_CHANNEL_TOKEN／LINE_GROUP_ID 放 Netlify 環境變數。
// 群組 ID 是 C（或多人聊天 R）開頭加 32 碼：從設定值裡抓出來，多貼了空白、換行都沒關係
export const lineGroupId = () => ((String(process.env.LINE_GROUP_ID || '').match(/[CR][0-9a-f]{32}/i) || [])[0] || '');
export const lineReady = () => !!(process.env.LINE_CHANNEL_TOKEN && lineGroupId());

export async function pushLine(text) {
  if (!lineReady()) throw new Error('LINE 還沒設定（LINE_CHANNEL_TOKEN／LINE_GROUP_ID）');
  const res = await fetch('https://api.line.me/v2/bot/message/push', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.LINE_CHANNEL_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ to: lineGroupId(), messages: [{ type: 'text', text: String(text).slice(0, 4900) }] }),
  });
  if (!res.ok) throw new Error(`LINE 傳送失敗 ${res.status}：${(await res.text()).slice(0, 200)}`);
}
