// 「🔍 漏上架檢查」：查一批序號在飛鼠官網（linscam.fslol.com）看不看得到。只讀公開網頁，不用銀豹 API。
// POST {serials:[...]}（一次最多 25 個，6 個同時查）→ {live:{序號:true|false|null}}（null＝這次查不到，網路問題）
import { adminAuthResult, adminAuthResponse } from '../lib/auth.js';

async function onStorefront(sn) {
  try {
    const res = await fetch(`https://linscam.fslol.com/product/${encodeURIComponent(sn)}/x`, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(6000) });
    if (res.status === 404) return false;
    if (!res.ok) return null;
    const html = await res.text();
    return html.includes(`【${sn}】`) && !/class="stock-out"/.test(html);   // 飛鼠下架後頁面還在，只是有「下架」標籤
  } catch { return null; }
}

export default async (req) => {
  if (!process.env.ADMIN_PASSWORD) return Response.json({ error: '伺服器未設定 ADMIN_PASSWORD' }, { status: 500 });
  const auth = await adminAuthResult(req);
  if (auth !== 'ok') return adminAuthResponse(auth);
  if (req.method !== 'POST') return Response.json({ error: 'Method not allowed' }, { status: 405 });
  let body;
  try { body = await req.json(); } catch { return Response.json({ error: '資料格式錯誤' }, { status: 400 }); }
  const serials = [...new Set((Array.isArray(body && body.serials) ? body.serials : []).map((s) => String(s || '').trim()).filter((s) => /^[\w+\-]{1,40}$/.test(s)))];
  if (!serials.length || serials.length > 25) return Response.json({ error: '一次要 1～25 個序號' }, { status: 400 });
  const live = {};
  const queue = [...serials];
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (queue.length) {
      const sn = queue.shift();
      let r = await onStorefront(sn);
      // 序號開頭有 0 的，飛鼠可能存成沒有 0：找不到再試一次
      if (r === false && /^0+\d/.test(sn)) r = await onStorefront(sn.replace(/^0+/, ''));
      live[sn] = r;
    }
  }));
  return Response.json({ live });
};
