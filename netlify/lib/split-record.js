// 收購紀錄「拆成兩筆」。
// 每一筆各自有品項名稱、序號、進價（收購總金額）、賣價（售價）。
// 其餘店裡會改的欄位從原本那筆抄過來。
// 收購日（交易日期）維持原本那天：每晚收購報表、上方當日筆數／當日金額都只加總這個日期。
// 另外寫「重新上架日」＝今天（台北）。定價頁「當日收購」會把這天要重新上架的也列出來，
// 才能接著定價、送到銀豹、印卡。這個日期欄位若還沒建，拆開仍會成功，只是沒標上。
//
// Airtable 要加的欄位（不要用程式去建）：
//   名稱：重新上架日
//   型別：日期（Date），跟「交易日期」一樣，不含時間。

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

// 日期欄位。沒有這一欄時，寫入會拿掉它再試一次，不讓整次拆開失敗。
export const RELIST_FIELD = '重新上架日';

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

function dateOnly(value) {
  const day = String(value ?? '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : '';
}

// 收購日。報表和當日金額只看這個，不看重新上架日。
export function buyInDay(fields, createdTime) {
  const fromField = dateOnly(fields && fields['交易日期']);
  if (fromField) return fromField;
  const parsed = createdTime ? new Date(createdTime) : null;
  if (!parsed || Number.isNaN(parsed.getTime())) return '';
  return taipeiDate(parsed);
}

export function countsTowardBuyInDate(fields, date, createdTime) {
  const day = buyInDay(fields, createdTime);
  return Boolean(day) && day === date;
}

// 定價「當日收購」：當天收購的，或重新上架日是今天的。沒有這個欄位就只看收購日。
export function showsInSameDayPricing(fields, today) {
  if (buyInDay(fields) === today) return true;
  return dateOnly(fields && fields[RELIST_FIELD]) === today;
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
// 交易日期沿用原本的收購日。重新上架日寫今天，讓定價的「當日收購」看得到。
// 上架標記拿掉，已進銀豹、已印卡的進度清掉，才會重走定價 → 送到銀豹 → 印卡。
export function buildSplitWrites(originalFields, items, today, createdTime) {
  const source = originalFields || {};
  const shared = sharedFields(source);
  const buyDate = buyInDay(source, createdTime);
  const row = (it) => {
    const fields = {
      ...shared,
      '器材一': it.name,
      '序號': it.serial,
      '收購總金額': it.cost,
      '售價': it.sale,
      '上架飛鼠': false,
      [RELIST_FIELD]: today,
    };
    if (buyDate) fields['交易日期'] = buyDate;
    return fields;
  };
  const patchFields = { ...row(items[0]) };
  for (const key of CLEARED_ON_SPLIT) patchFields[key] = null;
  const postFields = row(items[1]);
  const restoreFields = {};
  for (const key of ['器材一', '序號', '收購總金額', '售價', '交易日期', '上架飛鼠', RELIST_FIELD, ...CLEARED_ON_SPLIT]) {
    restoreFields[key] = blankFor(key, source[key]);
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

function isUnknownRelist(data) {
  const err = data && data.error;
  const type = err && typeof err === 'object' ? err.type : '';
  return type === 'UNKNOWN_FIELD_NAME' || airtableMessage(data).includes(RELIST_FIELD);
}

function withoutRelist(fields) {
  const next = { ...fields };
  delete next[RELIST_FIELD];
  return next;
}

// 先改原本那筆，再新增第二筆。第二筆失敗就把第一筆改回去，避免只剩半筆、金額對不上。
// 「重新上架日」還沒建時，拿掉該欄再寫一次，拆開本身仍然完成。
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
  const { patchFields, postFields, restoreFields } = buildSplitWrites(got.fields, checked.items, today, got.createdTime);
  const jsonHeaders = { ...headers, 'Content-Type': 'application/json' };
  let relistMissing = false;

  const write = async (url, method, fields) => {
    const send = async (payload) => {
      const res = await fetchImpl(url, {
        method,
        headers: jsonHeaders,
        body: JSON.stringify({ fields: payload, typecast: true }),
      });
      const data = await res.json().catch(() => ({}));
      return { res, data };
    };
    const payload = relistMissing ? withoutRelist(fields) : fields;
    let attempt = await send(payload);
    if (!attempt.res.ok && !relistMissing && isUnknownRelist(attempt.data) && Object.prototype.hasOwnProperty.call(payload, RELIST_FIELD)) {
      relistMissing = true;
      attempt = await send(withoutRelist(fields));
    }
    return attempt;
  };

  const patched = await write(`${airtableUrl}/${id}`, 'PATCH', patchFields);
  if (!patched.res.ok) {
    return { status: patched.res.status, body: { error: airtableMessage(patched.data) || '第一筆沒改成功，原本的紀錄沒有變' } };
  }

  const created = await write(airtableUrl, 'POST', postFields);
  if (!created.res.ok) {
    const undo = await write(`${airtableUrl}/${id}`, 'PATCH', restoreFields);
    if (!undo.res.ok) {
      return {
        status: 500,
        body: { error: '第二筆沒有新增，而且第一筆改回去也失敗。請重新整理後檢查第一筆的名稱和金額，不要再按一次拆開。' },
      };
    }
    const detail = airtableMessage(created.data).replace(/\s+/g, ' ').slice(0, 80);
    const undone = '第二筆沒有新增，第一筆已改回原本的內容';
    return { status: created.res.status, body: { error: detail ? `${undone}（${detail}）` : undone } };
  }

  return {
    status: 200,
    body: { kept: patched.data, created: created.data, relistField: relistMissing ? 'missing' : 'saved' },
  };
}
