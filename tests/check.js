// 三合一票据整理 · 本地自测
//
// 用法：在 App 目录里执行 `node tests/check.js`（也可以在后面跟一个 index.html 路径）
// 它用假的 DOM / Canvas 把 index.html 里的脚本跑起来，验证：
//   1. 脚本能完整加载，没有语法或初始化异常
//   2. OCR 文本、文件名拼进 innerHTML 时做了转义（不会打乱行结构、不会截断属性）
//   3. 重命名时过滤掉文件名非法字符
//   4. 导出长图始终不超过 iOS 的画布面积上限，放不下会自动分页
//   5. 存储写满时 saveState 返回 false 并提示，而不是静默丢掉
//
// 不需要装任何依赖，Node 18+ 直接跑。这个目录不参与线上运行，可以不上传。
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const file = process.argv[2] || path.join(__dirname, '..', 'index.html');
const html = fs.readFileSync(file, 'utf8');
const matched = html.match(/<script>([\s\S]*?)<\/script>/);
if (!matched) {
  console.error('没找到 <script> 块，确认传的是完整的 index.html');
  process.exit(1);
}

let fails = 0;
function check(name, ok, detail) {
  console.log((ok ? '  ✓ ' : '  ✗ ') + name + (detail ? '  ' + detail : ''));
  if (!ok) fails++;
}

/* ---------- 假环境：够 index.html 跑起来就行 ---------- */
const canvases = [];
function makeCtx2d() {
  const ctx = {};
  ['fillRect', 'strokeRect', 'fillText', 'beginPath', 'moveTo', 'lineTo', 'stroke', 'arcTo',
    'closePath', 'fill', 'save', 'restore', 'scale', 'setTransform', 'drawImage', 'clearRect',
    'translate', 'rotate'].forEach(k => { ctx[k] = () => {}; });
  ctx.measureText = s => ({ width: String(s == null ? '' : s).length * 12 });
  return ctx;
}
function makeEl(tag) {
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    style: {}, dataset: {}, children: [],
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {}, removeEventListener() {},
    appendChild(c) { this.children.push(c); return c; },
    prepend() {}, remove() {}, click() {}, focus() {}, blur() {}, closest() { return null; },
    querySelector() { return makeEl('div'); }, querySelectorAll() { return []; },
    getContext() { return makeCtx2d(); },
    setAttribute() {}, getAttribute() { return null; },
    textContent: '', innerHTML: '', value: '', checked: true,
    files: [], width: 0, height: 0, style_display: ''
  };
  if (el.tagName === 'CANVAS') canvases.push(el);
  return el;
}
const elCache = new Map();
function el(sel) {
  if (!elCache.has(sel)) elCache.set(sel, makeEl('div'));
  return elCache.get(sel);
}
const doc = {
  querySelector: el,
  querySelectorAll: () => [],
  createElement: makeEl,
  addEventListener() {}, readyState: 'complete',
  body: makeEl('body'), head: makeEl('head'),
  documentElement: makeEl('html')
};

const store = {};
let failWrites = false;
const sandbox = {
  document: doc,
  navigator: { canShare: null, standalone: false, userAgent: 'node' },
  localStorage: {
    getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => {
      if (failWrites) { const e = new Error('QuotaExceededError'); e.name = 'QuotaExceededError'; throw e; }
      store[k] = String(v);
    },
    removeItem: k => { delete store[k]; }
  },
  location: { protocol: 'https:', href: 'https://0923kk.github.io/SHY/', search: '' },
  console, setTimeout, clearTimeout, setInterval, clearInterval,
  Date, Math, JSON, String, Number, Boolean, Array, Object, RegExp, Promise, Map, Set, WeakMap,
  isNaN, parseFloat, parseInt, encodeURIComponent, decodeURIComponent,
  TextEncoder, TextDecoder, Blob: class Blob {}, File: class File {},
  URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  Tesseract: null, fetch: () => Promise.reject(new Error('offline'))
};
sandbox.window = sandbox;
sandbox.self = sandbox;
sandbox.window.scrollTo = () => {};
sandbox.window.addEventListener = () => {};
sandbox.window.removeEventListener = () => {};
vm.createContext(sandbox);

console.log('\n[1] 加载脚本');
try {
  vm.runInContext(
    matched[1] + '\n;globalThis.__t={state,esc,safeName,newName,renderFuel,renderInvoice,saveState,buildSumImages,parseFuelText,parseChargeText,checkRow,markRow,badStation,dropCounts:()=>({fuel:fuelDrop,charge:chargeDrop})};',
    sandbox, { filename: 'index.html <script>' });
  check('脚本执行无异常', true);
} catch (e) {
  check('脚本执行无异常', false, e.message);
  process.exit(1);
}
const T = sandbox.__t;

/* ---------- 2. 转义 ---------- */
console.log('\n[2] 文本转义');
check('esc() 转义五个特殊字符', T.esc('a"b<c>d&e\'f') === 'a&quot;b&lt;c&gt;d&amp;e&#39;f', T.esc('a"b<c>d&e\'f'));
T.state.fuel.records = [{ date: '2026-12-01', station: '中石油" onload="alert(1)', liters: 30, amount: 200, check: '' }];
T.state.invoice.records = [{ date: '2026-12-01', entry: 'A<script>', exit: 'B', amount: 12, file: 'x.pdf', pages: 1 }];
try {
  T.renderFuel(); T.renderInvoice();
  const fuelHtml = el('#fuelList').innerHTML;
  const invHtml = el('#invList').innerHTML;
  check('加油列表不产生可执行属性', fuelHtml.indexOf('&quot;') >= 0 && fuelHtml.indexOf('" onload=') < 0);
  check('发票列表不产生裸标签', invHtml.indexOf('&lt;script&gt;') >= 0 && invHtml.indexOf('<script>') < 0);
} catch (e) {
  check('加油/发票列表渲染', false, e.message);
}

/* ---------- 3. 文件名过滤 ---------- */
console.log('\n[3] 导出文件名');
const name = T.newName({ date: '2026-12-01', entry: '兰州/东:站', exit: 'A*B' });
check('非法字符被去掉', name === '2026-12-01·兰州东站-AB.pdf', name);
check('超长站名被截断', T.safeName('一二三四五六七八九十一二三四五六七八九十多余').length <= 20);

/* ---------- 4. 导出分页与画布上限 ---------- */
console.log('\n[4] 导出长图');
const AREA = 16000000, MAXH = 3100, W = 1240;
function rows(n) {
  return Array.from({ length: n }, (_, i) => ({
    date: '2026-12-' + String((i % 28) + 1).padStart(2, '0'),
    station: '测试加油站' + i, entry: '入口' + i, exit: '出口' + i,
    platform: '海红e充', liters: 30, kwh: 20, amount: 200, file: 'f' + i + '.pdf', pages: 1
  }));
}
function run(label, inv, fuel, charge, expectMulti) {
  canvases.length = 0;
  T.state.invoice.records = rows(inv);
  T.state.fuel.records = rows(fuel);
  T.state.charge.records = rows(charge);
  let pages;
  try { pages = T.buildSumImages(); } catch (e) { check(label, false, e.message); return; }
  if (!pages || !pages.length) { check(label, false, '没有生成任何图片'); return; }
  const info = pages.map(c => {
    const scale = c.width / W;
    return { w: c.width, h: c.height, scale: scale, area: c.width * c.height, cssH: c.height / scale };
  });
  const overArea = info.filter(x => x.area > AREA);
  // 单图的限制是总面积（一张长图可以很高）；分页后每页还要受单页高度上限约束
  const tooTall = pages.length > 1 ? info.filter(x => x.cssH > MAXH + 0.5) : [];
  const badScale = info.filter(x => x.scale < 1 || x.scale > 2 || Math.abs(x.scale * 4 - Math.round(x.scale * 4)) > 1e-6);
  check(label, !overArea.length && !tooTall.length && !badScale.length,
    pages.length + ' 页 ' + info.map(x => x.w + 'x' + x.h + '@' + x.scale + 'x').join(' '));
  if (expectMulti !== undefined) check(label + ' → 页数符合预期', expectMulti ? pages.length > 1 : pages.length === 1, pages.length + ' 页');
}
run('常规量 20/30/15', 20, 30, 15, false);
run('中等量 60/80/60', 60, 80, 60);
run('超大量 300/300/300', 300, 300, 300, true);
run('只有加油 500 条', 0, 500, 0, true);
run('只有发票 10 条', 10, 0, 0, false);

/* ---------- 5. 加油卡片解析（真实 OCR 文本，含日期噪点） ---------- */
console.log('\n[5] 加油卡片解析');
// 这段是 iPhone 上一张多卡片截图的真实识别结果：第二张卡片的日期被认成
// 「2026-06-~27」，旧版因为日期匹配失败把整张卡片丢掉了。
const FUEL_OCR = [
  '订单',
  '加油订单                加气订单',
  '甘肃兰州安宁费家营站 (气) >      已完成',
  '囚  92号 车用汽油(VIB)                 #7.94/L',
  'X 46.6L',
  '实付总额: yx370.00',
  '支付方式                   e享加油',
  '车牌信息',
  '订单时间                           2026-06-30 14:59:55',
  '甘肃武威G30安门服务区A站 >      已完成',
  '囚  92号 车用汽油(VIB)                 y7.94/L',
  'x 68.14L',
  '实付总额: y541.00',
  '支付方式                   e享加油',
  '车牌信息',
  '订单时间                          2026-06-~27 22:05:29'
].join('\n');
let fuelRecs = [];
try { fuelRecs = T.parseFuelText(FUEL_OCR); } catch (e) { check('解析不抛异常', false, e.message); }
check('一张截图里的两笔都认出来', fuelRecs.length === 2, '识别 ' + fuelRecs.length + ' 笔');
const anmen = fuelRecs.find(r => r.station.indexOf('安门') >= 0);
check('日期带噪点的那笔没被丢掉', !!anmen, anmen ? anmen.date + ' ' + anmen.station : '缺失');
if (anmen) {
  check('金额/升数/日期都对', anmen.amount === 541 && Math.abs(anmen.liters - 68.14) < 0.01 && anmen.date === '2026-06-27',
    anmen.date + ' ¥' + anmen.amount + ' ' + anmen.liters + 'L');
}

/* ---------- 6. 截图被裁掉的残卡 ---------- */
console.log('\n[6] 截图被裁掉的残卡');
// 一屏多张卡片时，最下面那张常被 tab 栏挡住、没有「订单时间」。这种残卡不该入库，
// 也别拦着完整那一笔（同一笔在另一张截图里会正常认出来，去重键保证不重复）。
const CUT_OCR = [
  '甘肃兰州安宁费家营站 (气) >      已完成',
  '92号 车用汽油(VIB)                 #7.94/L',
  'X 46.6L',
  '实付总额: yx370.00',
  '支付方式                   e享加油',
  '车牌信息',
  '订单时间                           2026-06-30 14:59:55',
  '甘肃武威民勤虹桥站 >          已完成'
].join('\n');
const cutRecs = T.parseFuelText(CUT_OCR);
check('只有站点、没金额没升数的残卡不入库', cutRecs.length === 1, '识别 ' + cutRecs.length + ' 笔');

// 反向情况：顶部被裁掉但订单时间还在、金额没了 → 保留但标「缺金额」，不当作 0 元计入合计
const NO_AMOUNT_OCR = [
  '92号 车用汽油(VIB)                 y7.94/L',
  'x 48.12L',
  '支付方式                   e享加油',
  '车牌信息',
  '订单时间                           2026-06-24 09:12:00'
].join('\n');
const noAmt = T.parseFuelText(NO_AMOUNT_OCR);
const flagged = noAmt.length ? T.checkRow(noAmt[0], 'L') : null;
check('缺金额的那笔被标出来', !!(flagged && flagged.check === '缺金额'), flagged ? flagged.check || '(未标记)' : '没有识别到记录');

/* ---------- 7. 充电卡片解析 ---------- */
console.log('\n[7] 充电卡片解析');
const HAIHONG = [
  '海红e充超级充电站（彭家坪充电站）',
  '直流快充 · 已支付',
  '32.592度  0.72元/度',
  '2026-11-01 15:20   y23.47',
  '海红e充超级充电站（彭家坪充电站）',
  '直流快充 · 已支付',
  '21.292度  0.66元/度',
  '2026-11-~01 15:20   y14.05'
].join('\n');
const hh = T.parseChargeText(HAIHONG, '海红截图.png');
check('两张卡片都认出来（日期带噪点也不丢）', hh.length === 2, '识别 ' + hh.length + ' 笔');
check('噪点日期被还原', hh.length > 1 && hh[1].date === '2026-11-01', hh[1] ? hh[1].date : '-');
const hh2 = T.parseChargeText([
  '海红e充汽车充电站（龚家坪充电站）',
  '12.333度',
  '2026-11-05 16:20'
].join('\n'), '');
check('日期行没有金额时，不把时间里的 20 当金额', (hh2[0] || {}).amount === 0, '金额 ' + ((hh2[0] || {}).amount));
check('缺金额的充电记录被标出来', !!(hh2[0] && T.checkRow(hh2[0], '度').check === '缺金额'), (hh2[0] || {}).check || '-');
const hhT = T.parseChargeText([
  '海红e充超级充电站（彭家坪充电站）',
  '31.692度',
  '2026-12-05 16:2O   y19.01'
].join('\n'), '');
check('时间里的 0 被认成字母 O 也不丢', hhT.length === 1 && hhT[0].amount === 19.01, hhT.length ? hhT[0].date + ' ¥' + hhT[0].amount : '没认出来');
// 顶部只剩一行「订单时间」的碎片（上半截被裁掉）不该算漏单
const frag = T.parseFuelText([
  '订单时间                           2026-06-15 18:07:53',
  '甘肃定西北川站',
  '92号 车用汽油(VIB)                 #8.36/L',
  'x 40.00L',
  '实付总额: yx330.00',
  '订单时间                           2026-06-16 09:00:00'
].join('\n'));
check('被裁剩一行的碎片不算漏单', frag.length === 1 && T.dropCounts().fuel === 0, '认出 ' + frag.length + ' 笔，丢 ' + T.dropCounts().fuel);
// 日期彻底认不出来、但卡片内容完整 → 这才是真漏单，必须报
const badDate = T.parseFuelText([
  '甘肃定西北川站',
  '92号 车用汽油(VIB)                 #8.36/L',
  'x 41.00L',
  '实付总额: yx340.00',
  '订单时间                           2O26-06-12 11:00:00'
].join('\n'));
check('日期认不出来的真卡片算漏单', badDate.length === 0 && T.dropCounts().fuel === 1, '认出 ' + badDate.length + ' 笔，丢 ' + T.dropCounts().fuel);
const hh3 = T.parseChargeText('海红e充超级充电站（彭家坪充电站）\n2026-11-07 09:10', '');
check('只剩站点和日期的残卡不入库', hh3.length === 0, '识别 ' + hh3.length + ' 笔');

// 会师详情页：标签和数字被表格拉到很远（实机 OCR 原文），钱包符号还被认成「羊」
const HUISHI = [
  '充电详情',
  '站点名称    会宁县南十里铺生态异地搬迁点充电站',
  '充电时长                                       23分26秒',
  '充电量                                          13.3140度',
  '充电开始时间                     2026-11-10 17:07:33',
  '费用详情',
  '充电费                                                    # 5.8582',
  '服务费                                                    羊 2.6628',
  '订单总额                                                  # 8.5210'
].join('\n');
const hs = T.parseChargeText(HUISHI, 'IMG_4808.jpg')[0] || {};
check('会师详情页能读出订单总额', hs.amount === 8.52, '读到 ' + hs.amount);
check('会师详情页的度数也准', hs.kwh === 13.314, '读到 ' + hs.kwh);
const HS2 = HUISHI.split('\n').filter(l => !/订单总额/.test(l)).join('\n');
const hs2 = T.parseChargeText(HS2, 'IMG_4808.jpg')[0] || {};
check('没有订单总额时用充电费+服务费', Math.abs((hs2.amount || 0) - 8.52) < 0.01, '读到 ' + hs2.amount);
// 站名三种版面都救不回来 → 至少标出来
const junk = T.parseChargeText('会个八新能源翟能综仕朋夺中卜 兴站点名称 伟伟县新能源圈能痛合服务丨心西元\n充电量 12.78度\n订单总额 9.46', 'x.jpg')[0] || {};
check('乱码站名被标成站名可疑', T.markRow(junk, '度').check === '站名可疑', junk.check || '-');

/* ---------- 8. 存储写满 ---------- */
console.log('\n[8] 存储写满');
failWrites = true;
let ret, threw = null;
try { ret = T.saveState(); } catch (e) { threw = e; }
check('saveState 不抛异常', !threw, threw && threw.message);
check('saveState 返回 false', ret === false, String(ret));
check('提示里说明没存进去', String(el('#toast').textContent).indexOf('没能存进本机') >= 0, String(el('#toast').textContent));
failWrites = false;
check('恢复后能正常保存', T.saveState() === true);

console.log(fails ? '\n有 ' + fails + ' 项没过\n' : '\n全部通过\n');
process.exit(fails ? 1 : 0);