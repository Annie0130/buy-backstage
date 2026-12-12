import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { _testAuthLimits } from '../netlify/lib/auth.js';
import {
  CLEARED_ON_SPLIT,
  COPY_FIELDS,
  LEFT_ON_ORIGINAL,
  buildSplitWrites,
  buyInDay,
  countsTowardBuyInDate,
  executeSplit,
  parseMoney,
  showsInSameDayPricing,
  taipeiDate,
  validateSplit,
} from '../netlify/lib/split-record.js';

process.env.ADMIN_PASSWORD = 'shop-test-password';
process.env.AIRTABLE_TOKEN = 'test-airtable-token';
_testAuthLimits({ failDelayMs: 0, maxFails: 5, windowMs: 10 * 60 * 1000, lockMs: 10 * 60 * 1000 });

const TODAY_LATE_UTC = new Date('2026-12-12T16:30:00Z'); // 台北已經是 12/13
const AIRTABLE = 'https://example.test/airtable';

function items(overrides = [{}, {}]) {
  const base = [
    { name: 'Canon R10', serial: 'TESTBODY001', cost: 18000, sale: 24800 },
    { name: 'Canon 18-150mm', serial: 'TESTLENS001', cost: 10000, sale: 12800 },
  ];
  return base.map((it, i) => ({ ...it, ...overrides[i] }));
}

function originalFields(extra = {}) {
  return {
    '客戶姓名': '<img src=x onerror=alert(1)>',
    '聯絡電話': '0900000000',
    '電子信箱': 'guest@example.com',
    '身分證字號': 'A000000000',
    '付款方式': '現金',
    '得知管道': 'Google',
    '經手人員': '測試人員',
    '進貨管道': '現場客人',
    '器材一': 'Canon R10+18-150',
    '器材二': '相機包',
    '序號': 'TESTBODY001',
    '收購總金額': 28000,
    '售價': 36000,
    '交易日期': '2026-12-08',
    '配件清單': '原廠電池、充電器、背帶',
    '缺失配件': '無',
    '功能備註': '機身：快門正常\n鏡頭：對焦正常',
    '新舊程度': '近無使用痕跡',
    '貨品來源': '公司貨',
    '盒單': '有盒有單',
    '原廠保固': '已過保',
    '店保': '半年保固(180天)',
    '快門數': '快門：5000次',
    '維修費用': 500,
    '商品介紹': '套組介紹',
    '品類': '相機',
    '銀豹建檔': '2026-12-08',
    '印卡日期': '2026-12-08',
    '飛鼠狀態': '飛鼠已上架 2026/12/8',
    '上架飛鼠': true,
    '評論購物金': 100,
    '折抵金核銷日期': '2026-12-09',
    '檢測報告': '<html>套組報告</html>',
    '建立時間': '2026-12-08',
    ...extra,
  };
}

describe('split record', () => {
  test('taipei date, not UTC, is what 當日收購 compares', () => {
    assert.equal(taipeiDate(new Date('2026-12-12T15:30:00Z')), '2026-12-12');
    assert.equal(taipeiDate(TODAY_LATE_UTC), '2026-12-13');
  });

  test('prices must be whole numbers, blank and decimals are rejected', () => {
    assert.equal(parseMoney('18,000'), 18000);
    assert.equal(parseMoney('NT$12800'), 12800);
    assert.equal(parseMoney(0), 0);
    assert.equal(parseMoney(''), null);
    assert.equal(parseMoney('12.5'), null);
    assert.equal(parseMoney(-1), null);
    assert.equal(parseMoney('不是數字'), null);
  });

  test('both items need a name and a serial, and the two serials cannot match', () => {
    const missing = validateSplit([
      { name: '  ', serial: '', cost: '', sale: '' },
      { name: '鏡頭', serial: '00123', cost: 1, sale: 1 },
    ], null);
    assert.equal(missing.ok, false);
    assert.ok(missing.errors.includes('第一件要填品項名稱'));
    assert.ok(missing.errors.includes('第一件要填序號'));
    assert.ok(missing.errors.includes('第一件的進價要填 0 以上的整數'));
    assert.ok(missing.errors.includes('第一件的賣價要填 0 以上的整數'));

    const sameSn = validateSplit(items([{ serial: '00123' }, { serial: '123' }]), null);
    assert.equal(sameSn.ok, false);
    assert.deepEqual(sameSn.errors, ['兩筆的序號不能一樣']);
  });

  test('the two 進價 values must add up to the original buy-in total', () => {
    const bad = validateSplit(items([{ cost: 18000 }, { cost: 9000 }]), originalFields());
    assert.equal(bad.ok, false);
    assert.equal(bad.errors[0], '兩筆進價加總要等於原本的收購金額（現在是 27000，原本是 28000）');

    const good = validateSplit(items(), originalFields());
    assert.equal(good.ok, true);
    assert.equal(good.items[1].sale, 12800);

    const noTotal = validateSplit(items([{ cost: 1 }, { cost: 2 }]), originalFields({ '收購總金額': 0 }));
    assert.equal(noTotal.ok, true);
  });

  test('relist day does not count as a buy-in, but it does show in same-day pricing', () => {
    const split = { '交易日期': '2026-12-08', '重新上架日': '2026-12-12', '收購總金額': 18000 };
    assert.equal(countsTowardBuyInDate(split, '2026-12-12', '2026-12-12T04:00:00.000Z'), false);
    assert.equal(countsTowardBuyInDate(split, '2026-12-08'), true);
    assert.equal(showsInSameDayPricing(split, '2026-12-12'), true);
    assert.equal(showsInSameDayPricing({ '交易日期': '2026-12-08' }, '2026-12-12'), false);
    assert.equal(showsInSameDayPricing({ '交易日期': '2026-12-12' }, '2026-12-12'), true);
    assert.equal(buyInDay({ '交易日期': 'not-a-date' }, 'nope'), '');
  });

  test('shared fields are copied, the buy-in date stays, and both are flagged to relist today', () => {
    const checked = validateSplit(items(), originalFields());
    const { patchFields, postFields, restoreFields } = buildSplitWrites(originalFields(), checked.items, '2026-12-13', '2026-12-08T02:00:00.000Z');

    for (const fields of [patchFields, postFields]) {
      assert.equal(fields['交易日期'], '2026-12-08');
      assert.equal(fields['重新上架日'], '2026-12-13');
      assert.equal(fields['上架飛鼠'], false);
      assert.equal(fields['付款方式'], '現金');
      assert.equal(fields['配件清單'], '原廠電池、充電器、背帶');
      assert.equal(fields['功能備註'], '機身：快門正常\n鏡頭：對焦正常');
      assert.equal(fields['客戶姓名'], '<img src=x onerror=alert(1)>');
      assert.equal(fields['身分證字號'], 'A000000000');
      assert.equal(fields['器材二'], '相機包');
      assert.equal(fields['維修費用'], 500);
      assert.equal(fields['快門數'], '快門：5000次');
      for (const key of CLEARED_ON_SPLIT) {
        if (fields === postFields) assert.equal(fields[key], undefined);
      }
      for (const key of LEFT_ON_ORIGINAL) assert.equal(fields[key], undefined);
      for (const key of COPY_FIELDS) {
        if (originalFields()[key]) assert.equal(fields[key], originalFields()[key]);
      }
    }
    for (const key of CLEARED_ON_SPLIT) assert.equal(patchFields[key], null);

    assert.equal(patchFields['器材一'], 'Canon R10');
    assert.equal(patchFields['序號'], 'TESTBODY001');
    assert.equal(patchFields['收購總金額'], 18000);
    assert.equal(patchFields['售價'], 24800);
    assert.equal(postFields['器材一'], 'Canon 18-150mm');
    assert.equal(postFields['序號'], 'TESTLENS001');
    assert.equal(postFields['收購總金額'], 10000);
    assert.equal(postFields['售價'], 12800);
    assert.equal(restoreFields['器材一'], 'Canon R10+18-150');
    assert.equal(restoreFields['收購總金額'], 28000);
    assert.equal(restoreFields['銀豹建檔'], '2026-12-08');
    assert.equal(restoreFields['上架飛鼠'], true);
    assert.equal(restoreFields['商品介紹'], '套組介紹');
    assert.equal(restoreFields['交易日期'], '2026-12-08');
    assert.equal(restoreFields['重新上架日'], null);

    const before = [
      { '交易日期': '2026-12-08', '收購總金額': 28000 },
      { '交易日期': '2026-12-12', '收購總金額': 9000 },
    ];
    const after = [patchFields, postFields, before[1]];
    const total = (rows, date) => rows.filter((row) => countsTowardBuyInDate(row, date)).reduce((sum, row) => sum + row['收購總金額'], 0);
    assert.equal(total(after, '2026-12-08'), total(before, '2026-12-08'));
    assert.equal(total(after, '2026-12-12'), total(before, '2026-12-12'));
    assert.equal(showsInSameDayPricing(patchFields, '2026-12-13'), true);
    assert.equal(showsInSameDayPricing(postFields, '2026-12-13'), true);
  });

  test('a bad form does not call Airtable', async () => {
    let called = false;
    const result = await executeSplit({
      id: 'recKITFIXTURE0001',
      items: items([{ name: '' }]),
      fetchImpl: async () => { called = true; throw new Error('should not fetch'); },
      airtableUrl: AIRTABLE,
      token: process.env.AIRTABLE_TOKEN,
    });
    assert.equal(called, false);
    assert.equal(result.status, 400);
    assert.ok(result.body.errors.includes('第一件要填品項名稱'));
  });

  test('cost mismatch reads the original row and does not write', async () => {
    const calls = [];
    const result = await executeSplit({
      id: 'recKITFIXTURE0001',
      items: items([{ cost: 1 }, { cost: 2 }]),
      fetchImpl: async (url, opts = {}) => {
        calls.push(opts.method || 'GET');
        return Response.json({ id: 'recKITFIXTURE0001', fields: originalFields() });
      },
      airtableUrl: AIRTABLE,
      token: process.env.AIRTABLE_TOKEN,
    });
    assert.deepEqual(calls, ['GET']);
    assert.equal(result.status, 400);
    assert.match(result.body.errors[0], /加總要等於原本的收購金額/);
    assert.equal(JSON.stringify(result.body).includes('0900000000'), false);
  });

  test('writes the kept row first and rolls it back if the new row fails', async () => {
    const calls = [];
    const result = await executeSplit({
      id: 'recKITFIXTURE0001',
      items: items(),
      now: TODAY_LATE_UTC,
      fetchImpl: async (url, opts = {}) => {
        const method = opts.method || 'GET';
        const body = opts.body ? JSON.parse(opts.body) : null;
        calls.push({ method, url: String(url), body });
        if (method === 'GET') return Response.json({ id: 'recKITFIXTURE0001', fields: originalFields() });
        if (method === 'PATCH' && calls.filter((c) => c.method === 'PATCH').length === 1) {
          return Response.json({ id: 'recKITFIXTURE0001', fields: body.fields });
        }
        if (method === 'POST') return Response.json({ error: { message: '欄位寫不進去' } }, { status: 422 });
        return Response.json({ id: 'recKITFIXTURE0001', fields: originalFields() });
      },
      airtableUrl: AIRTABLE,
      token: process.env.AIRTABLE_TOKEN,
    });
    assert.equal(result.status, 422);
    assert.match(result.body.error, /第一筆已改回原本的內容/);
    assert.deepEqual(calls.map((c) => c.method), ['GET', 'PATCH', 'POST', 'PATCH']);
    assert.equal(calls[3].body.fields['器材一'], 'Canon R10+18-150');
    assert.equal(calls[3].body.fields['收購總金額'], 28000);
    assert.equal(calls[3].body.fields['交易日期'], '2026-12-08');
    assert.equal(calls[3].body.fields['重新上架日'], null);
    assert.equal(calls[1].body.fields['交易日期'], '2026-12-08');
    assert.equal(calls[1].body.fields['重新上架日'], '2026-12-13');
  });

  test('a successful split returns both rows and copies the shared detail', async () => {
    const calls = [];
    const result = await executeSplit({
      id: 'recKITFIXTURE0001',
      items: [
        { name: 'Canon R10', serial: 'TESTBODY001', cost: '18,000', sale: '24800' },
        { name: 'Canon 18-150mm', serial: 'TESTLENS001', cost: 10000, sale: '12800', 客戶姓名: '不該覆蓋' },
      ],
      now: new Date('2026-12-12T03:00:00Z'),
      fetchImpl: async (url, opts = {}) => {
        const method = opts.method || 'GET';
        const body = opts.body ? JSON.parse(opts.body) : null;
        calls.push({ method, body, authOk: opts.headers?.Authorization === `Bearer ${process.env.AIRTABLE_TOKEN}` });
        if (method === 'GET') return Response.json({ id: 'recKITFIXTURE0001', fields: originalFields() });
        if (method === 'PATCH') return Response.json({ id: 'recKITFIXTURE0001', createdTime: '2026-12-08T02:00:00.000Z', fields: { ...body.fields } });
        return Response.json({ id: 'recNEWSPLITITEM01', createdTime: '2026-12-12T03:00:00.000Z', fields: body.fields });
      },
      airtableUrl: AIRTABLE,
      token: process.env.AIRTABLE_TOKEN,
    });
    assert.equal(result.status, 200);
    assert.equal(calls.length, 3);
    assert.ok(calls.every((c) => c.authOk));
    const posted = calls[2].body.fields;
    assert.equal(posted['客戶姓名'], '<img src=x onerror=alert(1)>');
    assert.equal(posted['付款方式'], '現金');
    assert.equal(posted['配件清單'], '原廠電池、充電器、背帶');
    assert.equal(posted['功能備註'], '機身：快門正常\n鏡頭：對焦正常');
    assert.equal(posted['交易日期'], '2026-12-08');
    assert.equal(posted['重新上架日'], '2026-12-12');
    assert.equal(posted['收購總金額'], 10000);
    assert.equal(posted['售價'], 12800);
    assert.equal(posted['銀豹建檔'], undefined);
    assert.equal(posted['上架飛鼠'], false);
    assert.equal(posted['評論購物金'], undefined);
    assert.equal(result.body.created.id, 'recNEWSPLITITEM01');
    assert.equal(result.body.kept.fields['器材一'], 'Canon R10');
    assert.equal(result.body.kept.fields['交易日期'], '2026-12-08');
    assert.equal(result.body.kept.fields['重新上架日'], '2026-12-12');
    assert.equal(result.body.relistField, 'saved');
    assert.equal(result.body.kept.fields['銀豹建檔'], null);
  });

  test('a missing relist field is omitted and the split still keeps the original date', async () => {
    const calls = [];
    const result = await executeSplit({
      id: 'recKITFIXTURE0001',
      items: items(),
      now: new Date('2026-12-12T03:00:00Z'),
      fetchImpl: async (url, opts = {}) => {
        const method = opts.method || 'GET';
        const body = opts.body ? JSON.parse(opts.body) : null;
        calls.push({ method, fields: body && body.fields });
        if (method === 'GET') return Response.json({ id: 'recKITFIXTURE0001', createdTime: '2026-12-08T02:00:00.000Z', fields: originalFields() });
        if (body.fields && Object.prototype.hasOwnProperty.call(body.fields, '重新上架日')) {
          return Response.json({ error: { type: 'UNKNOWN_FIELD_NAME', message: 'Unknown field name: "重新上架日"' } }, { status: 422 });
        }
        if (method === 'PATCH') return Response.json({ id: 'recKITFIXTURE0001', fields: body.fields });
        return Response.json({ id: 'recNEWSPLITITEM01', fields: body.fields });
      },
      airtableUrl: AIRTABLE,
      token: process.env.AIRTABLE_TOKEN,
    });
    assert.equal(result.status, 200);
    assert.equal(result.body.relistField, 'missing');
    const writes = calls.filter((call) => call.method !== 'GET');
    assert.equal(writes[0].fields['重新上架日'], '2026-12-12');
    assert.equal(writes[1].fields['重新上架日'], undefined);
    assert.equal(writes[1].fields['交易日期'], '2026-12-08');
    assert.equal(writes[2].method, 'POST');
    assert.equal(writes[2].fields['重新上架日'], undefined);
    assert.equal(writes[2].fields['交易日期'], '2026-12-08');
    assert.equal(writes[2].fields['客戶姓名'], '<img src=x onerror=alert(1)>');
  });
});

describe('split http handler', () => {
  test('split and single-add stay behind the password, and single-add still drops customer fields', async () => {
    const calls = [];
    const original = globalThis.fetch;
    globalThis.fetch = async (url, opts = {}) => {
      const body = opts.body ? JSON.parse(opts.body) : null;
      calls.push({ url: String(url), method: opts.method || 'GET', body });
      if ((opts.method || 'GET') === 'GET') {
        return Response.json({ id: 'recKITFIXTURE0001', fields: originalFields() });
      }
      return Response.json({ id: 'recNEWSPLITITEM01', fields: body.fields });
    };
    try {
      const { default: handler } = await import('../netlify/functions/admin-records.js');
      const headers = {
        'content-type': 'application/json',
        'x-admin-password': process.env.ADMIN_PASSWORD,
        'x-nf-client-connection-ip': '203.0.113.77',
      };
      const denied = await handler(new Request('https://example.test/admin-records', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-nf-client-connection-ip': '203.0.113.78' },
        body: JSON.stringify({ action: 'split', id: 'recKITFIXTURE0001', items: items() }),
      }));
      assert.equal(denied.status, 401);
      assert.equal(calls.length, 0);

      const badId = await handler(new Request('https://example.test/admin-records', {
        method: 'POST',
        headers,
        body: JSON.stringify({ action: 'split', id: 'not-a-record', items: items() }),
      }));
      assert.equal(badId.status, 400);
      assert.equal(calls.length, 0);

      const split = await handler(new Request('https://example.test/admin-records', {
        method: 'POST',
        headers,
        body: JSON.stringify({ action: 'split', id: 'recKITFIXTURE0001', items: items() }),
      }));
      assert.equal(split.status, 200);
      assert.equal(calls[2].method, 'POST');
      assert.equal(calls[2].body.fields['功能備註'], '機身：快門正常\n鏡頭：對焦正常');
      assert.equal(calls[2].body.fields['客戶姓名'], '<img src=x onerror=alert(1)>');
      assert.ok(calls.every((c) => c.url.startsWith('https://api.airtable.com/v0/appAuc0SgpUMOFLsv/')));
      assert.equal(calls.some((c) => c.url.includes('pospal')), false);

      calls.length = 0;
      const added = await handler(new Request('https://example.test/admin-records', {
        method: 'POST',
        headers: { ...headers, 'x-nf-client-connection-ip': '203.0.113.79' },
        body: JSON.stringify({ fields: { '器材一': 'Sony A7C', '序號': 'SN1', '售價': 100, '客戶姓名': '不該寫入', '付款方式': '現金' } }),
      }));
      assert.equal(added.status, 200);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].body.fields['器材一'], 'Sony A7C');
      assert.equal(calls[0].body.fields['客戶姓名'], undefined);
      assert.equal(calls[0].body.fields['付款方式'], undefined);
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe('split page', () => {
  test('the dialog asks for both items and still escapes record text', () => {
    const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
    assert.match(html, /id="split-a-name"/);
    assert.match(html, /id="split-b-cost"/);
    assert.match(html, /action: 'split'/);
    assert.doesNotMatch(html, /不抄客人資料/);
    assert.doesNotMatch(html, /id="split-lens-sn"/);
    const start = html.indexOf('function openSplit');
    const end = html.indexOf('function splitSerialClash');
    const open = html.slice(start, end);
    assert.match(open, /textContent/);
    assert.doesNotMatch(open, /innerHTML/);
    const saveStart = html.indexOf('async function saveSplit');
    const saveEnd = html.indexOf('async function posUnmarkOne');
    const save = html.slice(saveStart, saveEnd);
    assert.doesNotMatch(save, /innerHTML/);
    assert.match(save, /price-filter/);
    assert.match(save, /value = 'today'/);
    assert.match(html, /重新上架日/);
    assert.match(html, /拆單重上架/);
    assert.match(html, /收購日維持原本那天/);
    assert.match(html, /mode === 'today'\) return day === today \|\| relistToday/);
    const stats = html.slice(html.indexOf('function updateStats'), html.indexOf('function onDateChange'));
    const report = html.slice(html.indexOf('function generateDailyReport'), html.indexOf('function copyDailyReport'));
    const charts = html.slice(html.indexOf('function renderStats'), html.indexOf('function copyDailyReport') > html.indexOf('function renderStats') ? html.indexOf('</script>', html.indexOf('function renderStats')) : html.length);
    assert.doesNotMatch(stats, /重新上架日/);
    assert.doesNotMatch(report, /重新上架日/);
    assert.doesNotMatch(charts, /重新上架日/);
    assert.match(html, /function esc\(t\)/);
  });
});
