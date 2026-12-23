// 工时计算测试（v0.43）：直接取 public/index.html 里的 attCalc 来算。
// 以前有一行代码被接在注释后面，语法检查查不出来，有下班记录时才会出错，所以要实际算一遍。
const fs = require('fs'), path = require('path'), assert = require('assert');
const s = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
const i = s.indexOf('function attCalc('), j = s.indexOf('const GRANT=', i);
if (i < 0 || j < 0) { console.error('找不到 attCalc'); process.exit(1); }
const attCalc = new Function('"use strict";' + s.slice(i, j) + 'return attCalc')();
const at = (d, t) => Date.parse(`${d}T${t}:00+09:00`);
const run = (d, a, d2, b) => { const r = attCalc({ date: d, in: at(d, a), out: at(d2, b), breaks: [] }); return [r.brk, r.work, r.ot, r.night, r.sun]; };
//                                                             休息 工时 加班 深夜 周日（分钟）
assert.deepEqual(run('2026-12-21', '09:00', '2026-12-21', '18:00'), [60, 480, 0, 0, 0]);
assert.deepEqual(run('2026-12-21', '09:00', '2026-12-21', '15:00'), [0, 360, 0, 0, 0]);    // 刚好 6 小时不扣
assert.deepEqual(run('2026-12-21', '08:00', '2026-12-21', '23:00'), [60, 840, 360, 60, 0]);
assert.deepEqual(run('2026-12-21', '22:00', '2026-12-22', '06:00'), [60, 420, 0, 420, 0]); // 跨夜
assert.deepEqual(run('2026-12-20', '03:00', '2026-12-20', '08:00'), [0, 300, 0, 120, 300]); // 星期日、清晨
assert.equal(attCalc({ date: '2026-12-21', in: 1, out: null }).open, true);
console.log('attCalc: OK');
