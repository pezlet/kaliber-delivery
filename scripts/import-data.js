// 初始数据导入（只在 Cloud Shell 里运行一次）：
//   cd ~/delivery-system && node scripts/import-data.js
// 写入：客户 938 件（含第二地址）、自社据点 2 件、车辆 car1〜car10。已存在的文档会被覆盖为文件里的内容。
const path = require('path');
const admin = require(path.join(__dirname, '../functions/node_modules/firebase-admin'));
admin.initializeApp({ projectId: 'kaliber-delivery' });
const db = admin.firestore();

(async () => {
  const customers = require('../data/customers.json');
  let n = 0, batch = db.batch();
  for (const c of customers) {
    batch.set(db.doc('customers/' + c.code), { ...c, updatedAt: Date.now(), src: 'import-2026-12' });
    if (++n % 400 === 0) { await batch.commit(); batch = db.batch(); console.log('customers', n); }
  }
  await batch.commit();
  console.log('customers total', n);

  await db.doc('places/W').set({ name: '朝霞仓库', addr: '埼玉県朝霞市田島1-3-3', lat: 35.8123, lng: 139.6062, order: 1 });
  await db.doc('places/H').set({ name: 'HALAL★TOKYO', addr: '東京都文京区目白台3-25-13', lat: 35.7189, lng: 139.7239, order: 2 });
  console.log('places 2');

  for (let i = 1; i <= 10; i++) {
    const ref = db.doc('vehicles/car' + i);
    if (!(await ref.get()).exists) await ref.set({ name: 'car' + i, plate: '', active: true, order: i });
  }
  console.log('vehicles car1-10');
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
