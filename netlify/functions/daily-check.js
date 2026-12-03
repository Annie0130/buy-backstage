// 每日核對：有開保固書、但銀豹 POS 沒有賣出紀錄的序號 → 傳 LINE 到店裡群組（可能忘記結帳）。
// 每天台灣時間 21:30 自動跑（Netlify 排程，UTC 13:30）；全部對得上就不傳。
//
// 環境變數（都放 Netlify，不寫進程式）：
//   POSPAL_APP_ID / POSPAL_APP_KEY / POSPAL_HOST    銀豹（跟 pospal.js 共用）
//   WARRANTY_API_URL   保固系統「讀取最近保固書」的網址，例：https://linscam-warranty.vercel.app/api/warranties/recent
//   WARRANTY_READ_KEY  上面那個 API 的金鑰（header x-api-key）
//   LINE_CHANNEL_TOKEN LINE 官方帳號 Messaging API 的 Channel access token
//   LINE_GROUP_ID      店裡群組的 ID（官方帳號要先加進群組）
import crypto from 'node:crypto';

export const config = { schedule: '30 13 * * *' };

// 兩種名稱都可以（Grok 設的是 POSPAL_APPID／POSPAL_APPKEY）
const PP_ID = () => process.env.POSPAL_APP_ID || process.env.POSPAL_APPID;
const PP_KEY = () => process.env.POSPAL_APP_KEY || process.env.POSPAL_APPKEY;
const HOST = (process.env.POSPAL_HOST || 'https://area9-win.pospal.cn').replace(/\/+$/, '');

async function pospal(path, payload) {
  const body = JSON.stringify({ appId: PP_ID(), ...payload });
  const sig = crypto.createHash('md5').update(PP_KEY() + body, 'utf8').digest('hex').toUpperCase();
  const res = await fetch(`${HOST}/pospal-api2/openapi/v1/${path}`, {
    method: 'POST',
    headers: { 'User-Agent': 'openApi', 'Content-Type': 'application/json; charset=utf-8', 'time-stamp': String(Date.now()), 'data-signature': sig },
    body,
  });
  // uid 是 19 位數，先轉成文字（這裡只用條碼，但避免解析失真）
  const data = JSON.parse((await res.text()).replace(/("(?:uid|productUid|cashierUid|customerUid)"\s*:\s*)(-?\d{12,})/g, '$1"$2"'));
  if (String(data.status).toLowerCase() !== 'success') throw new Error('銀豹：' + ((data.messages || []).join('；') || res.status));
  return data.data;
}

const tpeDate = (offsetDays = 0) => new Date(Date.now() + 8 * 3600e3 - offsetDays * 864e5).toISOString().slice(0, 10);
// 序號比對：去空白、大寫、去掉開頭的 0；套組「13159+14943」拆開，任一個對到就算
const keys = (sn) => String(sn || '').toUpperCase().split(/[+＋,，、\s]+/).map((x) => x.replace(/^0+/, '')).filter(Boolean);

// 這幾天 POS 賣出（扣掉退貨）的條碼
async function soldBarcodes(days) {
  const sold = new Map();
  for (let d = days - 1; d >= 0; d--) {
    const day = tpeDate(d);
    let post;
    for (let page = 0; page < 10; page++) {
      const data = await pospal('ticketOpenApi/queryTicketPages', { startTime: `${day} 00:00:00`, endTime: `${day} 23:59:59`, ...(post ? { postBackParameter: post } : {}) });
      const list = (data && data.result) || [];
      for (const t of list) {
        if (t.invalid) continue;
        const refund = String(t.ticketType || '').toUpperCase() !== 'SELL';
        for (const it of t.items || []) for (const k of keys(it.productBarcode)) sold.set(k, (sold.get(k) || 0) + (refund ? -1 : 1));
      }
      if (!data || !data.postBackParameter || list.length < (data.pageSize || 100)) break;
      post = data.postBackParameter;
    }
  }
  return new Set([...sold].filter(([, n]) => n > 0).map(([k]) => k));
}

// 保固系統最近開的保固書（只要序號、商品名稱、日期；不讀客人資料）
async function recentWarranties(days) {
  const url = new URL(process.env.WARRANTY_API_URL);
  url.searchParams.set('days', String(days));
  const res = await fetch(url, { headers: { 'x-api-key': process.env.WARRANTY_READ_KEY || '' } });
  if (!res.ok) throw new Error(`保固系統回應 ${res.status}`);
  const j = await res.json();
  const list = Array.isArray(j) ? j : (j.items || j.data || j.warranties || j.records || []);
  const pick = (o, names) => { for (const n of names) if (o[n] != null && o[n] !== '') return o[n]; return ''; };
  return list.map((w) => ({
    serial: String(pick(w, ['序號', 'serial', 'serialNumber', 'sn', 'barcode'])),
    name: String(pick(w, ['商品名稱', 'product', 'productName', 'name', 'model'])),
    date: String(pick(w, ['開立日期', 'issuedDate', 'issuedAt', 'date', 'createdAt', 'tradeDate'])).slice(0, 10),
    void: !!pick(w, ['是否作廢', 'void', 'voided', 'isVoid', 'cancelled']),
  })).filter((w) => w.serial && !w.void);
}

async function runCheck(days) {
  const [ws, sold] = await Promise.all([recentWarranties(days), soldBarcodes(days)]);
  const missing = ws.filter((w) => !keys(w.serial).some((k) => sold.has(k)));
  return { checked: ws.length, missing };
}

function message(missing) {
  const d = tpeDate(0).slice(5).replace('-', '/');
  return `🔔 林相攝影 每日核對（${d}）\n⚠️ 開了保固、POS 還沒結帳：\n`
    + missing.map((w) => `・${w.name || '（沒有名稱）'}（${w.serial}）${w.date ? ' 保固 ' + w.date.slice(5).replace('-', '/') : ''}`).join('\n')
    + '\n請到銀豹補結帳，或確認保固書序號有沒有打錯。';
}

async function pushLine(text) {
  const res = await fetch('https://api.line.me/v2/bot/message/push', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.LINE_CHANNEL_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ to: lineGroupId(), messages: [{ type: 'text', text: text.slice(0, 4900) }] }),
  });
  if (!res.ok) throw new Error(`LINE 傳送失敗 ${res.status}：${(await res.text()).slice(0, 200)}`);
}

const missingEnv = () => [['POSPAL_APP_ID', PP_ID()], ['POSPAL_APP_KEY', PP_KEY()], ...['WARRANTY_API_URL', 'WARRANTY_READ_KEY', 'LINE_CHANNEL_TOKEN', 'LINE_GROUP_ID'].map((k) => [k, process.env[k]])].filter(([, v]) => !v).map(([k]) => k);

// 只由 Netlify 排程觸發（部署後的排程函式不能從網址呼叫，外人叫不動）
// 群組 ID 是 C（或多人聊天 R）開頭加 32 碼：從設定值裡抓出來，多貼了空白、換行、「這個群組的 ID：」都沒關係
const lineGroupId = () => ((String(process.env.LINE_GROUP_ID || '').match(/[CR][0-9a-f]{32}/i) || [])[0] || '');
export default async () => {
  const days = 2;   // 今天＋昨天（晚上才補結帳的也對得到）
  const lack = missingEnv();
  if (lack.length) { console.log('每日核對還沒設定好，缺 Netlify 環境變數：' + lack.join('、')); return new Response('not configured'); }
  try {
    const r = await runCheck(days);
    if (r.missing.length) await pushLine(message(r.missing));
    console.log(`每日核對：保固 ${r.checked} 張，POS 沒結帳 ${r.missing.length} 件${r.missing.length ? '（已傳 LINE）' : ''}`);
  } catch (e) {
    console.log('每日核對失敗：' + e.message);
  }
  return new Response('ok');
};
export { runCheck, message };
