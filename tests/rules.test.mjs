// Firestore 安全规则测试（在本地模拟器里跑，不碰正式数据）：npm run test:rules
// 覆盖：未登录、停用、未改密码、四类角色的允许 / 拒绝
import { test, before, after, beforeEach } from 'node:test';
import fs from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, setDoc, updateDoc, collection, deleteDoc } from 'firebase/firestore';

let env;
const U = {
  admin: { role: 'admin', active: true, name: 'A' },
  admNew: { role: 'admin', active: true, name: 'A2', mustChangePw: true },
  mgr: { role: 'manager', active: true, name: 'M', mustChangePw: false },
  mgrNew: { role: 'manager', active: true, name: 'M2', mustChangePw: true },
  drv: { role: 'driver', active: true, name: 'D', vehTypes: [] },
  drv2: { role: 'driver', active: true, name: 'D2' },
  drvOff: { role: 'driver', active: false, name: 'D3' },
  emp: { role: 'employee', active: true, name: 'E', mustChangePw: false },
};
const as = uid => env.authenticatedContext(uid).firestore();
const anon = () => env.unauthenticatedContext().firestore();

before(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-kaliber', firestore: { rules: fs.readFileSync('firestore.rules', 'utf8') } });
});
after(async () => { await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async c => {
    const db = c.firestore();
    for (const [id, u] of Object.entries(U)) await setDoc(doc(db, 'users/' + id), u);
    await setDoc(doc(db, 'priv/drv'), { lic: { cls: 'futsu', at: true, exp: '2030-01-01' } });
    await setDoc(doc(db, 'priv/emp'), { hireDate: '2024-04-01' });
    await setDoc(doc(db, 'customers/c1'), { code: '0001', name: 'X' });
    await setDoc(doc(db, 'orders/o1'), { date: '2026-12-19', code: '0001', status: 'open', driver: '', driverUid: '' });
    await setDoc(doc(db, 'orders/o2'), { date: '2026-12-19', code: '0002', status: 'assigned', driver: 'D2', driverUid: 'drv2' });
    await setDoc(doc(db, 'vehicleLogs/v1'), { date: '2026-12-19', vehicle: 'car1', driverUid: 'drv', startKm: 1000, endKm: null, endAt: 0 });
    await setDoc(doc(db, 'audit/a1'), { action: 'x' });
    await setDoc(doc(db, 'settings/hr'), { approvers: ['admin'] });
  });
});

test('未登录：什么都读不到', async () => {
  await assertFails(getDoc(doc(anon(), 'customers/c1')));
  await assertFails(getDoc(doc(anon(), 'users/drv')));
  await assertFails(getDoc(doc(anon(), 'orders/o1')));
});
test('停用的司机：读不到客户和订单', async () => {
  await assertFails(getDoc(doc(as('drvOff'), 'customers/c1')));
  await assertFails(getDoc(doc(as('drvOff'), 'orders/o1')));
});
test('还没改初始密码的管理人员 / 总管理员：读不到业务数据', async () => {
  await assertFails(getDoc(doc(as('mgrNew'), 'orders/o1')));
  await assertFails(getDoc(doc(as('admNew'), 'customers/c1')));
  await assertSucceeds(getDoc(doc(as('mgrNew'), 'users/mgrNew'))); // 本人账号可读（改密码画面需要）
});
test('S03 用户资料：司机和员工只能读自己的；管理人员、总管理员可读全部', async () => {
  await assertSucceeds(getDoc(doc(as('drv'), 'users/drv')));
  await assertFails(getDoc(doc(as('drv'), 'users/drv2')));
  await assertFails(getDocs(collection(as('drv'), 'users')));
  await assertFails(getDoc(doc(as('emp'), 'users/drv')));
  await assertSucceeds(getDocs(collection(as('mgr'), 'users')));
  await assertSucceeds(getDocs(collection(as('admin'), 'users')));
});
test('S03 敏感资料 priv/：只有总管理员和本人', async () => {
  await assertSucceeds(getDoc(doc(as('drv'), 'priv/drv')));
  await assertSucceeds(getDoc(doc(as('emp'), 'priv/emp')));
  await assertFails(getDoc(doc(as('drv2'), 'priv/drv')));
  await assertFails(getDoc(doc(as('mgr'), 'priv/drv')));
  await assertFails(getDoc(doc(as('emp'), 'priv/drv')));
  await assertSucceeds(getDocs(collection(as('admin'), 'priv')));
  await assertFails(setDoc(doc(as('admin'), 'priv/drv'), { lic: {} })); // 只能由服务器写
  await assertFails(updateDoc(doc(as('drv'), 'priv/drv'), { lic: { cls: 'oogata', at: false, exp: '2099-01-01' } }));
});
test('用户本人只能改语言和最近车辆，不能改角色', async () => {
  await assertSucceeds(updateDoc(doc(as('drv'), 'users/drv'), { lang: 'ja', lastVehicle: 'car1' }));
  await assertFails(updateDoc(doc(as('drv'), 'users/drv'), { role: 'admin' }));
  await assertFails(updateDoc(doc(as('drv'), 'users/drv'), { vehTypes: ['any'] }));
  await assertFails(updateDoc(doc(as('mgr'), 'users/mgr'), { mustChangePw: false, role: 'admin' }));
});
test('S05 审计日志：只有总管理员能看，谁都不能写', async () => {
  await assertSucceeds(getDoc(doc(as('admin'), 'audit/a1')));
  await assertFails(getDoc(doc(as('mgr'), 'audit/a1')));
  await assertFails(getDoc(doc(as('drv'), 'audit/a1')));
  await assertFails(setDoc(doc(as('admin'), 'audit/a2'), { action: 'fake' }));
  await assertFails(deleteDoc(doc(as('admin'), 'audit/a1')));
});
test('S04 选车：司机不能直接新建出车记录（必须走服务器检查）', async () => {
  await assertFails(setDoc(doc(as('drv'), 'vehicleLogs/new'), { date: '2026-12-19', vehicle: 'car9', driverUid: 'drv', startKm: 1, endKm: null, endAt: 0 }));
});
test('S04 出车记录：司机只能填自己的回程里程，且不能小于出发里程', async () => {
  await assertSucceeds(updateDoc(doc(as('drv'), 'vehicleLogs/v1'), { endKm: 1100, endAt: 1 }));
  await assertFails(updateDoc(doc(as('drv'), 'vehicleLogs/v1'), { endKm: 900, endAt: 1 }));
  await assertFails(updateDoc(doc(as('drv'), 'vehicleLogs/v1'), { vehicle: 'car2' }));
  await assertFails(updateDoc(doc(as('drv'), 'vehicleLogs/v1'), { startKm: 1 }));
  await assertFails(updateDoc(doc(as('drv2'), 'vehicleLogs/v1'), { endKm: 1100, endAt: 1 }));
});
test('S04 订单：司机接单、送达；现金不能是负数；不能动别人的单', async () => {
  const d = as('drv');
  await assertSucceeds(updateDoc(doc(d, 'orders/o1'), { driver: 'D', driverUid: 'drv', status: 'assigned', assignedBy: 'self' }));
  await assertFails(updateDoc(doc(d, 'orders/o1'), { status: 'done', payMethod: 'cash', cashAmount: -500 }));
  await assertFails(updateDoc(doc(d, 'orders/o1'), { status: 'paid' }));
  await assertSucceeds(updateDoc(doc(d, 'orders/o1'), { status: 'done', doneAt: 1, payMethod: 'cash', cashAmount: 12000 }));
  await assertFails(updateDoc(doc(d, 'orders/o2'), { status: 'done' }));
  await assertFails(updateDoc(doc(d, 'orders/o1'), { code: '9999' }));
});
test('员工：看不到订单和客户', async () => {
  await assertFails(getDoc(doc(as('emp'), 'orders/o1')));
  await assertFails(getDoc(doc(as('emp'), 'customers/c1')));
});
test('审批设置 settings/：只有总管理员能读，谁都不能直接写', async () => {
  await assertSucceeds(getDoc(doc(as('admin'), 'settings/hr')));
  await assertFails(getDoc(doc(as('mgr'), 'settings/hr')));
  await assertFails(setDoc(doc(as('admin'), 'settings/hr'), { approvers: ['drv'] }));
});
