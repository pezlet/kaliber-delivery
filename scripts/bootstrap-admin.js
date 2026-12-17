// 创建第一个管理员（只在 Cloud Shell 里运行一次）：
//   node scripts/bootstrap-admin.js 邮箱 姓名
// 会打印一条「设置密码」链接：由本人打开链接自己设密码。脚本不接触任何密码。
const path = require('path');
const admin = require(path.join(__dirname, '../functions/node_modules/firebase-admin'));
admin.initializeApp({ projectId: 'kaliber-delivery' });
const [email, name] = process.argv.slice(2);
if (!email || !name) { console.error('用法: node scripts/bootstrap-admin.js 邮箱 姓名'); process.exit(1); }
(async () => {
  let user;
  try { user = await admin.auth().getUserByEmail(email); }
  catch { user = await admin.auth().createUser({ email, displayName: name }); }
  await admin.firestore().doc('users/' + user.uid).set({
    role: 'admin', name, email, loginId: '', lang: 'zh', active: true, createdAt: Date.now(), createdBy: 'bootstrap'
  }, { merge: true });
  const link = await admin.auth().generatePasswordResetLink(email);
  console.log('\n管理员已建立：', email, '\n请打开下面的链接设置密码（只给本人）：\n\n' + link + '\n');
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
