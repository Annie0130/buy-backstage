// 賣掉自動下架（第一段）：營業時間每 30 分鐘查一次銀豹「今天」的銷售單（1 次 API），
// 賣掉（沒有退貨）的序號，如果飛鼠還是「已上架」，就把飛鼠狀態改成「待下架」，POS 庫存標「已售出」。
// 真正到飛鼠下架由老闆電腦上的上架程式控制台做（每 30 分鐘看有沒有「待下架」）。
// 台灣 14:00～21:30 → UTC 06:00～13:30
import crypto from 'node:crypto';
import { pushLine, lineReady } from '../lib/line.js';

export const config = { schedule: '*/30 6-13 * * *' };

const PP_ID = () => process.env.POSPAL_APP_ID || process.env.POSPAL_APPID;
const PP_KEY = () => process.env.POSPAL_APP_KEY || process.env.POSPAL_APPKEY;
const HOST = (process.env.POSPAL_HOST || 'https://area9-win.pospal.cn').replace(/\/+$/, '');
const ACQ = { base: 'appAuc0SgpUMOFLsv', table: 'tblnOp2xI0RPOAR3J', sn: '序號' };
const POS = { base: process.env.AIRTABLE_POS_BASE_ID || 'appbohLgY8zi2592Z', table: process.env.AIRTABLE_POS_TABLE_ID || 'tblIljPcfonMR2pia', sn: '條碼' };

const tpeDate = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const nz = (s) => String(s || '').trim().toUpperCase().replace(/^0+/, '');

async function ticketsToday() {
  const day = tpeDate(), out = [];
  let post;
  for (let page = 0; page < 10; page++) {
    const body = JSON.stringify({ appId: PP_ID(), startTime: `${day} 00:00:00`, endTime: `${day} 23:59:59`, ...(post ? { postBackParameter: post } : {}) });
    const sig = crypto.createHash('md5').update(PP_KEY() + body, 'utf8').digest('hex').toUpperCase();
    const res = await fetch(`${HOST}/pospal-api2/openapi/v1/ticketOpenApi/queryTicketPages`, {
      method: 'POST', headers: { 'User-Agent': 'openApi', 'Content-Type': 'application/json; charset=utf-8', 'time-stamp': String(Date.now()), 'data-signature': sig }, body,
    });
    const data = JSON.parse((await res.text()).replace(/("(?:uid|productUid|cashierUid|customerUid)"\s*:\s*)(-?\d{12,})/g, '$1"$2"'));
    if (String(data.status).toLowerCase() !== 'success') throw new Error('銀豹：' + ((data.messages || []).join('；') || res.status));
    const list = (data.data && data.data.result) || [];
    out.push(...list);
    if (!data.data || !data.data.postBackParameter || list.length < (data.data.pageSize || 100)) break;
    post = data.data.postBackParameter;
  }
  return out;
}

// 今天賣掉、沒有退回來的條碼
export function soldBarcodes(tickets) {
  const n = new Map();
  for (const t of tickets) {
    if (t.invalid) continue;
    const sign = String(t.ticketType || '').toUpperCase() === 'SELL' ? 1 : -1;
    for (const it of t.items || []) { const k = nz(it.productBarcode); if (k) n.set(k, (n.get(k) || 0) + sign); }
  }
  return [...n].filter(([, c]) => c > 0).map(([k]) => k);
}

async function airtable(t, method, pathAndQuery, body) {
  const res = await fetch(`https://api.airtable.com/v0/${t.base}/${t.table}${pathAndQuery}`, {
    method, headers: { Authorization: `Bearer ${process.env.AIRTABLE_TOKEN}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Airtable ${res.status}：${JSON.stringify(data.error || data).slice(0, 150)}`);
  return data;
}

export async function markSold(barcodes, today = new Date().toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei' })) {
  const marked = [];
  for (let i = 0; i < barcodes.length; i += 10) {
    const chunk = barcodes.slice(i, i + 10);
    for (const t of [ACQ, POS]) {
      const formula = `OR(${chunk.map((k) => `REGEX_REPLACE(UPPER(TRIM({${t.sn}}&'')),'^0+','')='${k.replace(/'/g, '')}'`).join(',')})`;
      const q = new URLSearchParams({ filterByFormula: formula, pageSize: '100' });
      for (const f of [t.sn, '飛鼠狀態', ...(t === POS ? ['狀態'] : [])]) q.append('fields[]', f);
      const { records = [] } = await airtable(t, 'GET', '?' + q);
      const upd = [];
      for (const r of records) {
        const st = String(r.fields['飛鼠狀態'] || '');
        const fields = {};
        if (/已上架/.test(st) && !/已下架|待下架/.test(st)) { fields['飛鼠狀態'] = `待下架 ${today}（POS 已售出）`; marked.push(r.fields[t.sn]); }
        if (t === POS && (r.fields['狀態'] || '在庫') === '在庫') fields['狀態'] = '已售出';
        if (Object.keys(fields).length) upd.push({ id: r.id, fields });
      }
      for (let j = 0; j < upd.length; j += 10) await airtable(t, 'PATCH', '', { records: upd.slice(j, j + 10), typecast: true });
    }
  }
  return marked;
}

// 控制台自動下架失敗的（飛鼠狀態有「下架失敗」、還沒通知過）→ 傳 LINE 一次，然後在狀態後面加「（已通知）」
async function notifyDelistFailures() {
  if (!lineReady()) return 0;
  const lines = [], done = [];
  for (const t of [ACQ, POS]) {
    const q = new URLSearchParams({ filterByFormula: 'AND(OR(FIND("下架失敗",{飛鼠狀態}),FIND("改價失敗",{飛鼠狀態})),NOT(FIND("已通知",{飛鼠狀態})))', pageSize: '50' });
    for (const f of [t.sn, '飛鼠狀態', ...(t === POS ? ['名稱'] : ['器材一'])]) q.append('fields[]', f);
    const { records = [] } = await airtable(t, 'GET', '?' + q);
    for (const r of records) {
      const st = String(r.fields['飛鼠狀態']), isPrice = /改價失敗/.test(st);
      const sn = r.fields[t.sn], why = (st.match(/(?:下架|改價)失敗：(.*?)(\s\d{4}\/\d{1,2}\/\d{1,2}|$)/) || [])[1] || '';
      const want = (st.match(/💲待改價\s*(\d+)/) || [])[1];
      if (!lines.some((l) => l.sn === nz(sn))) lines.push({ sn: nz(sn), text: `・${isPrice ? `【改價${want ? ' → ' + want : ''}】` : '【下架】'}${r.fields['器材一'] || r.fields['名稱'] || ''}（${sn}）${why ? '：' + why.trim() : ''}` });
      done.push([t, r.id, r.fields['飛鼠狀態']]);
    }
  }
  if (!lines.length) return 0;
  await pushLine(`⚠️ 林相攝影 飛鼠自動處理失敗\n${lines.map((l) => l.text).join('\n')}\n（下架：POS 已經賣掉但飛鼠沒下架；改價：後台改了價但飛鼠沒改到）\n控制台會每 30 分鐘再試；急的話請到飛鼠手動處理。`);
  for (const [t, id, st] of done) await airtable(t, 'PATCH', '', { records: [{ id, fields: { 飛鼠狀態: `${st}（已通知）` } }], typecast: true }).catch(() => {});
  return lines.length;
}

export default async () => {
  if (!PP_ID() || !PP_KEY() || !process.env.AIRTABLE_TOKEN) { console.log('自動下架：還沒設定銀豹金鑰或 AIRTABLE_TOKEN'); return new Response('not configured'); }
  try {
    const sold = soldBarcodes(await ticketsToday());
    const marked = sold.length ? await markSold(sold) : [];
    console.log(`自動下架：今天賣出 ${sold.length} 件，標待下架 ${marked.length} 件${marked.length ? '：' + marked.join('、') : ''}`);
    const nf = await notifyDelistFailures().catch((e) => { console.log('下架失敗通知沒傳出去：' + e.message); return 0; });
    if (nf) console.log(`自動下架失敗 ${nf} 件，已傳 LINE`);
  } catch (e) { console.log('自動下架失敗：' + e.message); }
  return new Response('ok');
};
