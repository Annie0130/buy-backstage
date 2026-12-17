// 銀豹（Pospal）開放 API 代理：後台「💰 定價」的「📤 送到銀豹」用。
// 金鑰放 Netlify 環境變數：POSPAL_APPID、POSPAL_APPKEY（也接受 POSPAL_APP_ID、POSPAL_APP_KEY；不要寫進程式）。
// 選填：POSPAL_HOST（預設 https://area9-win.pospal.cn）
//       POSPAL_ATTRS 自定義欄位對應，例如「公水=attribute1,快門數=attribute2,盒單=attribute3」；
//       沒設定時，公/水、快門數、盒單寫進商品描述。
// 每天呼叫次數有限（目前 300 次，跟同一組 appId 的其他程式共用）：分類、供應商清單每次冷啟動只讀一次。
//
// GET                              檢查設定（不呼叫銀豹）
// POST {items:[{cells}]}           新增商品（一次最多 10 件）；cells 跟試算表「商品導入模板」同欄位
import crypto from 'node:crypto';
import { adminAuthResult, adminAuthResponse } from '../lib/auth.js';

// 兩種名稱都可以（Grok 設的是 POSPAL_APPID／POSPAL_APPKEY）
const PP_ID = () => process.env.POSPAL_APP_ID || process.env.POSPAL_APPID;
const PP_KEY = () => process.env.POSPAL_APP_KEY || process.env.POSPAL_APPKEY;
const HOST = (process.env.POSPAL_HOST || 'https://area9-win.pospal.cn').replace(/\/+$/, '');
const BASE = `${HOST}/pospal-api2/openapi/v1/`;

// 銀豹的 uid 是 18～19 位數字，JavaScript 一般數字會失真：讀進來先變成文字，送出去再還原成數字
const BIG = /("(?:uid|categoryUid|supplierUid|parentUid|productUid)"\s*:\s*)(-?\d{12,})/g;
const big = (v) => `@@BIG:${v}@@`;
function toBody(obj) { return JSON.stringify(obj).replace(/"@@BIG:(-?\d+)@@"/g, '$1'); }

async function call(path, payload) {
  const body = toBody({ appId: PP_ID(), ...payload });
  const sig = crypto.createHash('md5').update(PP_KEY() + body, 'utf8').digest('hex').toUpperCase();
  const res = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'User-Agent': 'openApi', 'Content-Type': 'application/json; charset=utf-8', 'time-stamp': String(Date.now()), 'data-signature': sig },
    body,
  });
  const text = (await res.text()).replace(BIG, '$1"$2"');
  let data;
  try { data = JSON.parse(text); } catch { data = { status: 'error', messages: [text.slice(0, 200)] }; }
  if (String(data.status).toLowerCase() !== 'success') {
    const msg = (data.messages || []).join('；') || `銀豹回應錯誤 ${res.status}`;
    const err = new Error(/用完|请求量|請求量/.test(msg) ? '銀豹今天的 API 次數用完了，明天再試' : msg);
    err.pospal = true;
    throw err;
  }
  return data.data;
}

// 分頁讀全部；complete＝真的讀到最後一頁（沒讀完時不能拿來判斷「賣掉了」）
async function readAll(path, maxPages = 20) {
  const out = [];
  let post, complete = false;
  for (let i = 0; i < maxPages; i++) {
    const d = await call(path, post ? { postBackParameter: post } : {});
    const list = (d && d.result) || [];
    out.push(...list);
    if (!d || !d.postBackParameter || list.length < (d.pageSize || 100)) { complete = true; break; }
    post = d.postBackParameter;
  }
  out.complete = complete;
  return out;
}
let CATS = null, SUPS = null, USAGE = null;
const norm = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();
async function lookups() {
  if (!CATS) CATS = await readAll('productOpenApi/queryProductCategoryPages');
  if (!SUPS) SUPS = await readAll('supplierOpenApi/querySupplierPages').catch(() => []);
  return { cats: CATS, sups: SUPS };
}

function attrMap() {
  const m = {};
  // 林相的銀豹：自定義 1＝公/水、自定義 2＝快門數欄（配件、快門）、自定義 3＝盒單（2026-12-03 讀實際商品確認）
  for (const part of String(process.env.POSPAL_ATTRS || '公水=attribute1,快門數=attribute2,盒單=attribute3').split(',')) {
    const [k, v] = part.split('=').map((x) => (x || '').trim());
    if (k && /^attribute[1-4]$/.test(v)) m[k] = v;
  }
  return m;
}

const num = (v) => { const n = Number(String(v ?? '').replace(/[^\d.]/g, '')); return Number.isFinite(n) ? n : 0; };

async function createOne(cells, cats, sups, attrs) {
  const name = String(cells['商品名稱'] || '').trim();
  const barcode = String(cells['條碼'] || '').trim();
  const buy = num(cells['進貨價']), sell = num(cells['銷售價']);
  if (!name || !barcode) throw new Error('缺商品名稱或條碼');
  if (!(sell > 0)) throw new Error('還沒填售價');
  const cat = cats.find((c) => norm(c.name) === norm(cells['分類']));
  const sup = sups.find((s) => norm(s.name) === norm(cells['供貨商']));
  // 沒有對應自定義欄位的資訊，放進商品描述
  const extra = [['公水', '公/水'], ['快門數', ''], ['盒單', '']]
    .filter(([k]) => cells[k] && !attrs[k]).map(([k, label]) => (label ? `${label}：` : '') + cells[k]);
  const info = {
    name, barcode, buyPrice: buy, sellPrice: sell, stock: Number(cells['庫存量']) || 1, enable: 1,
    description: extra.join('｜').slice(0, 6000),
  };
  if (cat) info.categoryUid = big(cat.uid);
  if (sup) info.supplierUid = big(sup.uid);
  let d;
  try { d = await call('productOpenApi/addProductInfo', { productInfo: info }); }
  catch (e) {
    if (!/存在|重复|重複/.test(e.message)) throw e;
    // 銀豹說「已存在」：用條碼查是哪一件（多用 1 次），講清楚原因
    let p = null;
    for (const bc of [...new Set([barcode, barcode.replace(/^0+(?=\d)/, '')])]) {
      p = await call('productOpenApi/queryProductByBarcode', { barcode: bc }).catch(() => null);
      if (p && p.uid) break;
    }
    if (p && p.uid) {
      const st = Number(p.enable) === 1 ? '啟用中' : Number(p.enable) === 0 ? '已停用（銀豹前台搜尋看不到，要到商品資料勾「顯示停用」）' : '已刪除（在銀豹的已刪除商品裡）';
      throw new Error(`銀豹已經有條碼 ${p.barcode}：「${p.name}」售價 ${p.sellPrice}，${st}`);
    }
    throw new Error(`銀豹回「${e.message}」，但用條碼 ${barcode} 查不到；可能是商品名稱跟別件一樣，或在銀豹的已刪除商品裡`);
  }
  const uid = d && d.uid;
  const set = {};
  for (const [k, a] of Object.entries(attrs)) if (cells[k]) set[a] = String(cells[k]).slice(0, 200);
  let attrNote = '';
  if (uid && Object.keys(set).length) {
    try { await call('productOpenApi/updateProductInfo', { productInfo: { uid: big(uid), ...set } }); }
    catch (e) { attrNote = `（自定義欄位沒寫進去：${e.message}）`; }
  }
  const warn = [!cat ? `銀豹找不到分類「${cells['分類'] || '空白'}」，沒有設分類` : '', !sup && cells['供貨商'] ? `找不到供貨商「${cells['供貨商']}」` : '', attrNote].filter(Boolean).join('；');
  return { uid: uid ? String(uid) : '', warn };
}

export default async (req) => {
  if (!process.env.ADMIN_PASSWORD) return Response.json({ error: '伺服器未設定 ADMIN_PASSWORD' }, { status: 500 });
  const auth = await adminAuthResult(req);
  if (auth !== 'ok') return adminAuthResponse(auth);
  const ready = !!(PP_ID() && PP_KEY());

  if (req.method === 'GET') {
    const sp = new URL(req.url).searchParams, action = sp.get('action');
    if (!action) return Response.json({ ready, host: HOST, attrs: attrMap() });
    // 以下給後台「📦 POS 庫存」從銀豹同步用（只讀不寫）。Netlify 一次只能跑約 10 秒，所以一頁一頁讀，後台自己接起來
    if (!ready) return Response.json({ error: 'Netlify 還沒設定銀豹金鑰（POSPAL_APPID／POSPAL_APPKEY）' }, { status: 500 });
    try {
      if (action === 'usage') {   // 今天用了幾次（查這個本身也算 1 次；2 分鐘內重複問用上次的結果）
        if (!USAGE || Date.now() - USAGE.at > 120000) {
          const day = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
          const d = await call('openApiLimitAccess/queryDailyAccessTimesLog', { beginDate: day, endDate: day });
          const today = (Array.isArray(d) ? d : []).find((x) => x.accessDate === day) || {};
          USAGE = { at: Date.now(), used: Number(today.haveAcessTimes) || 0, limit: Number(today.limitTimes) || 300 };
        }
        return Response.json({ used: USAGE.used, limit: USAGE.limit, left: Math.max(0, USAGE.limit - USAGE.used), checkedAt: new Date(USAGE.at).toISOString() });
      }
      if (action === 'meta') {   // 分類、供應商名稱和自定義欄位對應（各 1 次 API）
        const { cats, sups } = await lookups();
        return Response.json({ cats: Object.fromEntries(cats.map((c) => [String(c.uid), c.name])), sups: Object.fromEntries(sups.map((x) => [String(x.uid), x.name])), attrs: attrMap() });
      }
      if (action === 'page') {   // 商品一頁（100 件，1 次 API）；next 有值就再用 next 讀下一頁
        let post;
        try { post = sp.get('next') ? JSON.parse(sp.get('next')) : undefined; } catch { return Response.json({ error: 'next 格式錯誤' }, { status: 400 }); }
        const d = await call('productOpenApi/queryProductPages', post ? { postBackParameter: post } : {});
        const list = (d && d.result) || [];
        const items = list.map((p) => ({
          name: p.name || '', barcode: String(p.barcode || '').trim(), stock: Number(p.stock) || 0, sellPrice: Number(p.sellPrice) || 0,
          enable: p.enable, categoryUid: String(p.categoryUid || ''), supplierUid: String(p.supplierUid || ''),
          attribute1: p.attribute1 || '', attribute2: p.attribute2 || '', attribute3: p.attribute3 || '', attribute4: p.attribute4 || '',
        }));
        const done = !d || !d.postBackParameter || list.length < (d.pageSize || 100);
        return Response.json({ items, next: done ? null : d.postBackParameter });
      }
      return Response.json({ error: '不認得的 action' }, { status: 400 });
    } catch (e) {
      return Response.json({ error: e.message }, { status: 502 });
    }
  }
  if (req.method !== 'POST') return Response.json({ error: 'Method not allowed' }, { status: 405 });
  if (!ready) return Response.json({ error: 'Netlify 還沒設定銀豹金鑰（POSPAL_APPID／POSPAL_APPKEY）' }, { status: 500 });

  let body;
  try { body = await req.json(); } catch { return Response.json({ error: '資料格式錯誤' }, { status: 400 }); }
  // 改價：用條碼找到銀豹商品，只改銷售價（2 次 API）
  if (body && body.action === 'price') {
    const barcode = String(body.barcode || '').trim(), price = num(body.sellPrice);
    if (!barcode || !(price > 0)) return Response.json({ error: '缺條碼或售價' }, { status: 400 });
    try {
      const find = (bc) => call('productOpenApi/queryProductByBarcode', { barcode: bc }).catch((e) => { if (/次數用完/.test(e.message)) throw e; return null; });
      let p = await find(barcode);
      // 收購紀錄的序號開頭可能多了 0（051778 vs 銀豹 51778）：找不到就去掉開頭的 0 再找一次
      if ((!p || !p.uid) && /^0+\d/.test(barcode)) p = await find(barcode.replace(/^0+/, ''));
      if (!p || !p.uid) return Response.json({ ok: false, msg: `銀豹裡沒有條碼 ${barcode}` });
      await call('productOpenApi/updateProductInfo', { productInfo: { uid: big(p.uid), sellPrice: price } });
      return Response.json({ ok: true, old: Number(p.sellPrice) || 0 });
    } catch (e) {
      return Response.json({ ok: false, msg: e.message });
    }
  }
  // 逐件查銀豹現在的庫存（漏上架檢查用，只讀不寫；每件 1～2 次 API）
  if (body && body.action === 'stock') {
    const list = (Array.isArray(body.barcodes) ? body.barcodes : []).map((x) => String(x || '').trim()).filter(Boolean).slice(0, 10);
    if (!list.length) return Response.json({ error: '缺條碼' }, { status: 400 });
    const out = [];
    try {
      for (const bc of list) {
        const find = (b) => call('productOpenApi/queryProductByBarcode', { barcode: b }).catch((e) => { if (/次數用完/.test(e.message)) throw e; return null; });
        let p = await find(bc);
        if ((!p || !p.uid) && /^0+\d/.test(bc)) p = await find(bc.replace(/^0+/, ''));
        out.push(p && p.uid ? { barcode: bc, found: true, stock: Number(p.stock) || 0, enable: Number(p.enable) } : { barcode: bc, found: false });
      }
    } catch (e) { return Response.json({ results: out, error: e.message }); }
    return Response.json({ results: out });
  }
  // 只改銀豹商品的自定義欄位（公/水、快門數欄、盒單）：標籤文字改短後重印用
  if (body && body.action === 'attrs') {
    const barcode = String(body.barcode || '').trim(), cells = body.cells || {};
    if (!barcode) return Response.json({ error: '缺條碼' }, { status: 400 });
    try {
      const set = {};
      for (const [k, a] of Object.entries(attrMap())) if (k in cells) set[a] = String(cells[k] ?? '').slice(0, 200);
      if (!Object.keys(set).length) return Response.json({ ok: false, msg: '沒有要改的欄位' });
      const find = (bc) => call('productOpenApi/queryProductByBarcode', { barcode: bc }).catch((e) => { if (/次數用完/.test(e.message)) throw e; return null; });
      let p = await find(barcode);
      if ((!p || !p.uid) && /^0+\d/.test(barcode)) p = await find(barcode.replace(/^0+/, ''));
      if (!p || !p.uid) return Response.json({ ok: false, msg: `銀豹裡沒有條碼 ${barcode}` });
      await call('productOpenApi/updateProductInfo', { productInfo: { uid: big(p.uid), ...set } });
      return Response.json({ ok: true });
    } catch (e) {
      return Response.json({ ok: false, msg: e.message });
    }
  }
  const items = Array.isArray(body && body.items) ? body.items : [];
  if (!items.length || items.length > 10) return Response.json({ error: '一次要 1～10 件' }, { status: 400 });

  let lk;
  try { lk = await lookups(); } catch (e) { return Response.json({ error: e.message }, { status: 502 }); }
  const attrs = attrMap();
  const results = [];
  for (const it of items) {
    const cells = (it && it.cells) || {};
    try {
      const r = await createOne(cells, lk.cats, lk.sups, attrs);
      results.push({ barcode: String(cells['條碼'] || ''), ok: true, ...r });
    } catch (e) {
      results.push({ barcode: String(cells['條碼'] || ''), ok: false, msg: e.message });
      if (/次數用完/.test(e.message)) break;   // 額度用完就不要再試
    }
  }
  return Response.json({ results });
};
