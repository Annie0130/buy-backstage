// 價格一致檢查：每天台灣 13:10（開店前）比對「銀豹售價」和「飛鼠官網售價」，不一樣的傳 LINE 到店裡群組。
// 1) POS 庫存（Airtable）在庫、售價 ≥ 3000、不是配件的商品，到官網商品頁讀價格（公開網頁，不用銀豹 API）
// 2) 跟 POS 庫存的售價不一樣的，再問銀豹確認真正的售價（只查不一樣的，每天最多 15 次 API）
// 3) 銀豹 ≠ 官網 才通知；全部一樣不傳。蝦皮要登入才看得到，不在這裡查（用上架程式的「💰 蝦皮價格檢查」）。
// 台灣 13:10 → UTC 05:10
import crypto from 'node:crypto';
import { pushLine, lineReady } from '../lib/line.js';

export const config = { schedule: '10 5 * * *' };

const POS = { base: process.env.AIRTABLE_POS_BASE_ID || 'appbohLgY8zi2592Z', table: process.env.AIRTABLE_POS_TABLE_ID || 'tblIljPcfonMR2pia' };
const PP_ID = () => process.env.POSPAL_APP_ID || process.env.POSPAL_APPID;
const PP_KEY = () => process.env.POSPAL_APP_KEY || process.env.POSPAL_APPKEY;
const HOST = (process.env.POSPAL_HOST || 'https://area9-win.pospal.cn').replace(/\/+$/, '');
const MAX_POSPAL = 15;

async function posInStock() {
  const out = [];
  let offset = '';
  do {
    const q = new URLSearchParams({ filterByFormula: "AND({狀態}!='已售出',{售價}>=3000)", pageSize: '100' });
    for (const f of ['名稱', '條碼', '售價', 'POS分類', '飛鼠狀態']) q.append('fields[]', f);
    if (offset) q.set('offset', offset);
    const res = await fetch(`https://api.airtable.com/v0/${POS.base}/${POS.table}?${q}`, { headers: { Authorization: `Bearer ${process.env.AIRTABLE_TOKEN}` } });
    const d = await res.json();
    if (!res.ok) throw new Error('Airtable ' + res.status);
    out.push(...(d.records || []));
    offset = d.offset || '';
  } while (offset);
  return out.map((r) => r.fields).filter((f) => f['條碼'] && !/配件|租金/.test(f['POS分類'] || '') && !/已下架|待下架/.test(f['飛鼠狀態'] || ''));
}

// 官網商品頁的價格（og:price:amount）；找不到這件回 null
async function storefrontPrice(sn) {
  for (const s of [...new Set([sn, sn.replace(/^0+(?=\d)/, '')])]) {
    try {
      const res = await fetch(`https://linscam.fslol.com/product/${encodeURIComponent(s)}/x`, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(6000) });
      if (!res.ok) continue;
      const html = await res.text();
      if (!html.includes(`【${s}】`) || /class="stock-out"/.test(html)) continue;   // 已下架（頁面還在、有「下架」標籤）不算
      const m = html.match(/og:price:amount"\s+content="(\d+(?:\.\d+)?)"/) || html.match(/"price":\s*(\d+(?:\.\d+)?)/);
      if (m) return Number(m[1]);
    } catch {}
  }
  return null;
}

async function pospalPrice(barcode) {
  for (const bc of [...new Set([barcode, barcode.replace(/^0+(?=\d)/, '')])]) {
    const body = JSON.stringify({ appId: PP_ID(), barcode: bc });
    const sig = crypto.createHash('md5').update(PP_KEY() + body, 'utf8').digest('hex').toUpperCase();
    const res = await fetch(`${HOST}/pospal-api2/openapi/v1/productOpenApi/queryProductByBarcode`, {
      method: 'POST', headers: { 'User-Agent': 'openApi', 'Content-Type': 'application/json; charset=utf-8', 'time-stamp': String(Date.now()), 'data-signature': sig }, body,
    });
    const d = JSON.parse((await res.text()).replace(/("(?:uid|categoryUid|supplierUid)"\s*:\s*)(-?\d{12,})/g, '$1"$2"'));
    if (String(d.status).toLowerCase() !== 'success') { if (/用完|請求量|请求量/.test((d.messages || []).join(''))) throw new Error('銀豹 API 今天用完了'); continue; }
    if (d.data && d.data.uid) return Number(d.data.sellPrice) || 0;
  }
  return null;
}

export async function runPriceWatch() {
  const items = await posInStock();
  const found = [];
  const queue = [...items];
  await Promise.all(Array.from({ length: 12 }, async () => {
    while (queue.length) {
      const f = queue.shift();
      const sp = await storefrontPrice(String(f['條碼']).trim());
      if (sp !== null && sp !== Number(f['售價'])) found.push({ name: f['名稱'], sn: String(f['條碼']).trim(), table: Number(f['售價']), site: sp });
    }
  }));
  // 用銀豹確認（POS 庫存可能還沒同步）
  const mismatch = [];
  for (const x of found.slice(0, MAX_POSPAL)) {
    let pp = null;
    try { pp = await pospalPrice(x.sn); } catch (e) { pp = null; }
    const real = pp ?? x.table;
    if (real && real !== x.site) mismatch.push({ ...x, pospal: real, confirmed: pp !== null });
  }
  return { checked: items.length, mismatch, more: Math.max(0, found.length - MAX_POSPAL) };
}

export function priceMessage(r) {
  const d = new Date(Date.now() + 8 * 3600e3).toISOString().slice(5, 10).replace('-', '/');
  return `💲 林相攝影 價格不一致（${d}）\n銀豹（店裡）和官網的售價不一樣：\n`
    + r.mismatch.map((x) => `・${x.name}（${x.sn}）銀豹 ${x.pospal.toLocaleString()}／官網 ${x.site.toLocaleString()}`).join('\n')
    + (r.more ? `\n…另外還有 ${r.more} 件價格不一樣、今天沒有向銀豹確認（明天會再檢查）` : '')
    + '\n請確認哪個才對：官網要改就到飛鼠改，銀豹要改就到收購後台改價（會自動同步）。';
}

export default async () => {
  if (!process.env.AIRTABLE_TOKEN || !lineReady()) { console.log('價格檢查：還沒設定 AIRTABLE_TOKEN 或 LINE'); return new Response('not configured'); }
  try {
    const r = await runPriceWatch();
    if (r.mismatch.length) await pushLine(priceMessage(r));
    console.log(`價格檢查：查了 ${r.checked} 件，不一致 ${r.mismatch.length} 件${r.mismatch.length ? '（已傳 LINE）' : ''}`);
  } catch (e) { console.log('價格檢查失敗：' + e.message); }
  return new Response('ok');
};
