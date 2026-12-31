import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import vm from 'node:vm';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

function extractDecl(src, kind, name) {
  const needle = kind === 'function' ? `function ${name}(` : `const ${name}`;
  const start = src.indexOf(needle);
  assert.notEqual(start, -1, `missing ${kind} ${name}`);
  if (kind === 'const') {
    const eq = src.indexOf('=', start);
    let i = eq + 1;
    while (src[i] === ' ' || src[i] === '\n') i++;
    if (src[i] === '[') {
      let depth = 0;
      for (; i < src.length; i++) {
        if (src[i] === '[') depth++;
        else if (src[i] === ']') {
          depth--;
          if (depth === 0) {
            const end = src[i + 1] === ';' ? i + 2 : i + 1;
            return src.slice(start, end);
          }
        }
      }
    }
    const end = src.indexOf(';', start);
    return src.slice(start, end + 1);
  }
  const brace = src.indexOf('{', start);
  let depth = 0;
  let inStr = null;
  let escape = false;
  for (let i = brace; i < src.length; i++) {
    const c = src[i];
    if (inStr) {
      if (escape) { escape = false; continue; }
      if (c === '\\') { escape = true; continue; }
      if (c === inStr) inStr = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`unclosed function ${name}`);
}

function loadHoodFns() {
  const parts = [
    extractDecl(html, 'const', 'LENS_NO_FACTORY_HOOD'),
    extractDecl(html, 'const', 'NO_FACTORY_HOOD_MARK'),
    extractDecl(html, 'function', 'normalizeLensModel'),
    extractDecl(html, 'function', 'isListedNoFactoryHood'),
    extractDecl(html, 'function', 'hasNoFactoryHoodMark'),
    extractDecl(html, 'function', 'stripNoFactoryHoodMark'),
    extractDecl(html, 'function', 'withNoFactoryHoodMark'),
    extractDecl(html, 'function', 'lensMissingHoodWarns'),
    extractDecl(html, 'function', 'sheetShortAcc'),
    extractDecl(html, 'function', 'sheetLensAcc'),
    extractDecl(html, 'function', 'adjustCond'),
    extractDecl(html, 'const', 'ALWAYS_ACC'),
    extractDecl(html, 'function', 'recordToCardData'),
    extractDecl(html, 'function', 'cardFnWithHood'),
  ];
  const context = { console };
  vm.createContext(context);
  vm.runInContext(parts.join('\n'), context);
  return context;
}

function inlineScripts(src) {
  const scripts = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(src))) {
    if (/\bsrc\s*=/.test(m[1])) continue;
    scripts.push(m[2]);
  }
  return scripts;
}

const LISTED_RFS = 'Canon RF-S 18-150mm F3.5-5.6 IS STM';
const LISTED_RF = 'Canon RF 24-105mm F4-7.1 IS STM';
const UNLISTED = 'Canon RF 50mm F1.8 STM';
const ACC_NO_HOOD = '原廠電池';

function lensRecord(name, extra = {}) {
  return {
    id: 'recTESTHOOD00001',
    fields: {
      '器材一': name,
      '品類': 'APS-C 變焦鏡頭',
      '配件清單': ACC_NO_HOOD,
      '功能備註': '全數正常',
      '新舊程度': '近無使用痕跡',
      '貨品來源': '公司貨',
      '售價': 8000,
      ...extra,
    },
  };
}

describe('lens no-factory-hood matching', () => {
  const fns = loadHoodFns();

  test('listed models do not print 無遮光罩, including RF-S / RFS / spacing variants', () => {
    for (const name of [
      LISTED_RFS,
      'canon rfs 18-150mm f3.5-5.6 is stm',
      'Canon RF S 18-150mm F3.5-5.6 IS STM',
      'RF-S 18-150mm F3.5-5.6 IS STM',
      LISTED_RF,
      'canon rf 24-105mm f4-7.1 is stm',
    ]) {
      assert.equal(fns.isListedNoFactoryHood(name), true, name);
      const { data } = fns.recordToCardData(lensRecord(name));
      assert.equal(data.noHood, false, name);
      assert.equal(fns.cardFnWithHood(data).includes('無遮光罩'), false, name);
      assert.equal(fns.sheetLensAcc(ACC_NO_HOOD, true, name, ''), '原電', name);
    }
  });

  test('an unlisted lens without a hood still prints 無遮光罩', () => {
    assert.equal(fns.isListedNoFactoryHood(UNLISTED), false);
    assert.equal(fns.isListedNoFactoryHood('Canon RF 24-105mm F4L IS USM'), false);
    const { data } = fns.recordToCardData(lensRecord(UNLISTED));
    assert.equal(data.noHood, true);
    assert.match(fns.cardFnWithHood(data), /無遮光罩/);
    assert.equal(fns.sheetLensAcc(ACC_NO_HOOD, true, UNLISTED, ''), '原電、無遮光罩');
  });

  test('the per-record marker suppresses 無遮光罩 on an unlisted lens', () => {
    const rec = lensRecord(UNLISTED, { '配件備註': '盒內有說明書\n原廠未附遮光罩' });
    const { data } = fns.recordToCardData(rec);
    assert.equal(data.noHood, false);
    assert.equal(data.noHoodOverride, true);
    assert.equal(fns.cardFnWithHood(data).includes('無遮光罩'), false);
    assert.equal(fns.sheetLensAcc(ACC_NO_HOOD, true, UNLISTED, rec.fields['配件備註']), '原電');
  });

  test('the marker is stripped from printed notes and can be toggled without losing other notes', () => {
    assert.equal(fns.stripNoFactoryHoodMark('盒內有說明書\n原廠未附遮光罩'), '盒內有說明書');
    assert.equal(fns.stripNoFactoryHoodMark('原廠未附遮光罩'), '');
    assert.equal(fns.stripNoFactoryHoodMark('前玉小傷'), '前玉小傷');
    const checked = fns.withNoFactoryHoodMark('前玉小傷', true);
    assert.equal(checked, '前玉小傷\n原廠未附遮光罩');
    assert.equal(fns.withNoFactoryHoodMark(checked, true), checked);
    assert.equal(fns.withNoFactoryHoodMark(checked, false), '前玉小傷');
    const { data } = fns.recordToCardData(lensRecord(UNLISTED, {
      '配件備註': '前玉小傷\n原廠未附遮光罩',
      '配件清單': ACC_NO_HOOD + '、原廠未附遮光罩',
    }));
    assert.equal(data.accNote, '前玉小傷');
    assert.equal(data.acc.includes('原廠未附遮光罩'), false);
    assert.equal(fns.cardFnWithHood(data).includes('原廠未附遮光罩'), false);
    assert.equal(fns.sheetLensAcc(ACC_NO_HOOD + '、原廠未附遮光罩', true, UNLISTED, '原廠未附遮光罩').includes('原廠未附遮光罩'), false);
  });

  test('a lens that actually includes a hood still does not print 無遮光罩', () => {
    const { data } = fns.recordToCardData(lensRecord(UNLISTED, { '配件清單': ACC_NO_HOOD + '、遮光罩' }));
    assert.equal(data.noHood, false);
    assert.equal(fns.sheetLensAcc(ACC_NO_HOOD + '、遮光罩', true, UNLISTED, ''), '原電、遮光罩');
  });
});

describe('inline script syntax', () => {
  test('every inline script in public/index.html parses', () => {
    const scripts = inlineScripts(html);
    assert.ok(scripts.length >= 6, `expected several inline scripts, got ${scripts.length}`);
    scripts.forEach((code, i) => {
      assert.doesNotThrow(() => new vm.Script(code, { filename: `index.html#script${i + 1}` }), `script ${i + 1} failed to parse`);
    });
  });
});
