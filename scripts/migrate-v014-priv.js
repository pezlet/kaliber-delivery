// v0.14 数据迁移：把驾照、入职日期、带薪 / 调休调整天数从 users/ 复制到 priv/（只有总管理员和本人能读）
// 用法（在 functions 目录里运行，Cloud Shell 已登录）：
//   node ../scripts/migrate-v014-priv.js            → 只列出会改什么（dry-run，不写入）
//   node ../scripts/migrate-v014-priv.js --apply    → 复制到 priv/，并给还没改临时密码的账号补 pwSetAt（从现在起 7 天有效）
//   node ../scripts/migrate-v014-priv.js --delete   → 确认新版本正常后，再删除 users/ 里的旧字段
// 运行前必须先导出备份（见 docs/DEVELOPMENT.md「发布」）。
const path = require('path');
const admin = require(path.join(process.cwd(), 'node_modules/firebase-admin'));
admin.initializeApp({ projectId: process.env.GCLOUD_PROJECT || 'kaliber-delivery' });
const db = admin.firestore(), F = ['lic', 'hireDate', 'leaveAdj', 'compAdj'];
const S = v => JSON.stringify(v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort()) : v); // 忽略键的顺序
const mode = process.argv.includes('--apply') ? 'apply' : process.argv.includes('--delete') ? 'delete' : 'dry';
(async () => {
  const us = await db.collection('users').get(); let n = 0, pw = 0, del = 0;
  for (const d of us.docs) {
    const u = d.data(), priv = {};
    for (const k of F) if (u[k] !== undefined) priv[k] = u[k];
    if (Object.keys(priv).length) {
      n++; console.log(mode, d.id, u.role, u.loginId || u.email, Object.keys(priv).join(','));
      if (mode === 'apply') await db.doc('priv/' + d.id).set(priv, { merge: true });
      if (mode === 'delete') { const p = await db.doc('priv/' + d.id).get();
        if (!p.exists || F.some(k => u[k] !== undefined && S(p.get(k)) !== S(u[k]))) { console.log('  SKIP: priv 和 users 不一致，先运行 --apply'); continue; }
        await d.ref.update(Object.fromEntries(Object.keys(priv).map(k => [k, admin.firestore.FieldValue.delete()]))); del++; }
    }
    if (u.mustChangePw === true && !u.pwSetAt) { pw++; console.log(mode, d.id, u.loginId, 'pwSetAt'); if (mode === 'apply') await d.ref.update({ pwSetAt: Date.now() }); }
  }
  console.log(`done mode=${mode} users=${us.size} privCopy=${n} pwSetAt=${pw} deleted=${del}`); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
