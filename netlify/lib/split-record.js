// 收購紀錄「拆成兩筆」。
// 每一筆各自有品項名稱、序號、進價（收購總金額）、賣價（售價）。
// 其餘店裡會改的欄位從原本那筆抄過來。
// 兩筆的收購日都改成今天（台北），並清掉已進銀豹、已印卡、已上架的進度，
// 這樣才會跟一般「當日收購」一樣出現在當天清單、定價、送到銀豹、印卡。
// 定價頁的「當日收購」就是交易日期等於今天（public/index.html 的 pricingRows）。

export const COPY_FIELDS = [
  '客戶姓名', '聯絡電話', '電子信箱', '身分證字號',
  '付款方式', '得知管道', '經手人員', '進貨管道', '供貨商',
  '器材二', '器材三',
  '配件清單', '缺失配件', '配件備註', '保留報價',
  '快門數', '功能備註', '新舊程度', '貨品來源',
  '原廠保固', '店保', '盒裝', '盒單',
  'CCD／Y2K', '記憶卡類型', '選單語言',
  '維修費用',
];

// 這幾欄不抄到第二筆，也不從第一筆清掉：抄過去會把折抵金算兩次。
// 檢測報告是整份套組的報告檔，留在原本那筆。
export const LEFT_ON_ORIGINAL = ['評論購物金', '折抵金核銷日期', '檢測報告', '建立時間'];

// 商品介紹和品類是套組的，拆開後清掉，印卡時才會跟缺介紹的新品一樣各自重寫。
// 銀豹、印卡、飛鼠進度清掉，兩筆才會重走定價 → 送到銀豹 → 印卡。
export const CLEARED_ON_SPLIT = ['商品介紹', '品類', '銀豹建檔', '印卡日期', '飛鼠狀態'];

const LABELS = ['第一件', '第二件'];

export function taipeiDate(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function parseMoney(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0 || !Number.isInteger(value)) return null;
    return value;
  }
  const s = String(value ?? '').trim().replace(/[,，\s]/g, '').replace(/^NT\$/i, '').replace(/元$/, '');
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : null;
}

export function normSerial(value) {
  return String(value ?? '').trim().replace(/^0+/, '').toUpperCase();
}

function readItem(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { name: '', serial: '', cost: null, sale: null };
  }
  return {
    name: String(raw.name ?? '').trim(),
    serial: String(raw.serial ?? '').trim(),
    cost: parseMoney(raw.cost),
    sale: parseMoney(raw.sale),
  };
}

// originalFields 沒給時只檢查兩筆自己的欄位（名稱、序號、金額格式）。
// 有原本的收購總金額（大於 0）時，兩筆進價加總必須等於它，當日金額才不會多算或少算。
// 賣價是各自的新售價，不必加總回原本的售價。
export function validateSplit(items, originalFields) {
  if (!Array.isArray(items) || items.length !== 2) {
    return { ok: false, errors: ['請填兩筆品項'] };
  }
  const parsed = items.map(readItem);
  const errors = [];
  parsed.forEach((it, i) => {
    if (!it.name) errors.push(`${LABELS[i]}要填品項名稱`);
    if (!it.serial) errors.push(`${LABELS[i]}要填序號`);
    if (it.cost === null) errors.push(`${LABELS[i]}的進價要填 0 以上的整數`);
    if (it.sale === null) errors.push(`${LABELS[i]}的賣價要填 0 以上的整數`);
  });
  const a = normSerial(parsed[0].serial);
  const b = normSerial(parsed[1].serial);
  if (a && b && a === b) errors.push('兩筆的序號不能一樣');
  if (!errors.length && originalFields) {
    const orig = Number(originalFields['收購總金額']);
    if (Number.isFinite(orig) && orig > 0) {
      const sum = parsed[0].cost + parsed[1].cost;
      const target = Math.round(orig);
      if (sum !== target) {
        errors.push(`兩筆進價加總要等於原本的收購金額（現在是 ${sum}，原本是 ${target}）`);
      }
    }
  }
  return errors.length ? { ok: false, errors } : { ok: true, errors: [], items: parsed };
}

function sharedFields(originalFields) {
  const shared = {};
  for (const key of COPY_FIELDS) {
    const v = originalFields[key];
    if (v === undefined || v === null || v === '') continue;
    shared[key] = v;
  }
  return shared;
}

function blankFor(key, value) {
  if (key === '上架飛鼠') return value === true;
  if (value === undefined || value === null || value === '') return null;
  return value;
}

// 第一筆改原本那筆（客人歷史還在同一筆），第二筆新增。
// 收購日都是今天；上架標記拿掉，跟一般當天新收購一樣，不會被當成已經上架。
export function buildSplitWrites(originalFields, items, today) {
  const shared = sharedFields(originalFields || {});
  const row = (it) => ({
    ...shared,
    '器材一': it.name,
    '序號': it.serial,
    '收購總金額': it.cost,
    '售價': it.sale,
    '交易日期': today,
    '上架飛鼠': false,
  });
  const patchFields = { ...row(items[0]) };
  for (const key of CLEARED_ON_SPLIT) patchFields[key] = null;
  const postFields = row(items[1]);
  const restoreFields = {};
  for (const key of ['器材一', '序號', '收購總金額', '售價', '交易日期', '上架飛鼠', ...CLEARED_ON_SPLIT]) {
    restoreFields[key] = blankFor(key, (originalFields || {})[key]);
  }
  return { patchFields, postFields, restoreFields };
}

function airtableMessage(data) {
  const err = data && data.error;
  if (!err) return '';
  if (typeof err === 'string') return err;
  if (typeof err.message === 'string') return err.message;
  return '';
}

// 先改原本那筆，再新增第二筆。第二筆失敗就把第一筆改回去，避免只剩半筆、金額對不上。
export async function executeSplit({ id, items, now, fetchImpl, airtableUrl, token }) {
  const shape = validateSplit(items, null);
  if (!shape.ok) return { status: 400, body: { errors: shape.errors } };

  const headers = { Authorization: `Bearer ${token}` };
  const getRes = await fetchImpl(`${airtableUrl}/${id}`, { headers });
  const got = await getRes.json().catch(() => ({}));
  if (!getRes.ok || !got || !got.fields) {
    return { status: getRes.status || 502, body: { error: '找不到原本那筆紀錄' } };
  }

  const checked = validateSplit(items, got.fields);
  if (!checked.ok) return { status: 400, body: { errors: checked.errors } };

  const today = taipeiDate(now || new Date());
  const { patchFields, postFields, restoreFields } = buildSplitWrites(got.fields, checked.items, today);
  const jsonHeaders = { ...headers, 'Content-Type': 'application/json' };

  const patchRes = await fetchImpl(`${airtableUrl}/${id}`, {
    method: 'PATCH',
    headers: jsonHeaders,
    body: JSON.stringify({ fields: patchFields, typecast: true }),
  });
  const patched = await patchRes.json().catch(() => ({}));
  if (!patchRes.ok) {
    return { status: patchRes.status, body: { error: airtableMessage(patched) || '第一筆沒改成功，原本的紀錄沒有變' } };
  }

  const postRes = await fetchImpl(airtableUrl, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ fields: postFields, typecast: true }),
  });
  const created = await postRes.json().catch(() => ({}));
  if (!postRes.ok) {
    const undo = await fetchImpl(`${airtableUrl}/${id}`, {
      method: 'PATCH',
      headers: jsonHeaders,
      body: JSON.stringify({ fields: restoreFields, typecast: true }),
    });
    if (!undo.ok) {
      return {
        status: 500,
        body: { error: '第二筆沒有新增，而且第一筆改回去也失敗。請重新整理後檢查第一筆的名稱和金額，不要再按一次拆開。' },
      };
    }
    const detail = airtableMessage(created).replace(/\s+/g, ' ').slice(0, 80);
    const undone = '第二筆沒有新增，第一筆已改回原本的內容';
    return { status: postRes.status, body: { error: detail ? `${undone}（${detail}）` : undone } };
  }

  return { status: 200, body: { kept: patched, created } };
}
