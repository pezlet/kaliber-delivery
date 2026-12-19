// 检查 public/index.html 里的 <script type="module"> 有没有语法错误（发布前必跑）
const fs = require('fs'), os = require('os'), path = require('path'), { execFileSync } = require('child_process');
const s = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
const i = s.indexOf('<script type="module">'), j = s.indexOf('</script>', i);
if (i < 0 || j < 0) { console.error('找不到 module script'); process.exit(1); }
const f = path.join(os.tmpdir(), 'kd-module-check.mjs');
fs.writeFileSync(f, s.slice(i + 22, j));
execFileSync(process.execPath, ['--check', f], { stdio: 'inherit' });
console.log('public/index.html module: syntax OK');
