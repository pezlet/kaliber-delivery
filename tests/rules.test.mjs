import assert from 'node:assert/strict';
// Firestore 安全规则测试（在本地模拟器里跑，不碰正式数据）：npm run test:rules
// 覆盖：未登录、停用、未改密码、四类角色的允许 / 拒绝
import { test, before, after, beforeEach } from 'node:test';
import fs from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, setDoc, updateDoc, collection, deleteDoc, query, where } from 'firebase/firestore';

let env;
const U = {
  admin: { role: 'admin', active: true, name: 'A' },
  admNew: { role: 'admin', active: true, name: 'A2', mustChangePw: true },
  mgr: { role: 'manager', active: true, name: 'M', mustChangePw: false },
  mgrNew: { role: 'manager', active: true, name: 'M2', mustChangePw: true },
  hr: { role: 'manager', active: true, name: 'HR', mustChangePw: false },
  hrOnly: { role: 'hr', active: true, name: 'HR2', mustChangePw: false },
  hrNew: { role: 'hr', active: true, name: 'HR3', mustChangePw: true },
  drv: { role: 'driver', active: true, name: 'D', vehTypes: [] },
  drv2: { role: 'driver', active: true, name: 'D2' },
  dual: { role: 'driver', active: true, name: 'DM', mgr: true },
  dualNew: { role: 'driver', active: true, name: 'DM2', mgr: true, mustChangePw: true },
  dualOff: { role: 'driver', active: false, name: 'DM3', mgr: true },
  drvOff: { role: 'driver', active: false, name: 'D3' },
  empNew: { role: 'employee', active: true, name: 'E2', mustChangePw: true },
  drvNew: { role: 'driver', active: true, name: 'D4', mustChangePw: true },
  emp: { role: 'employee', active: true, name: 'E', mustChangePw: false },
  empM: { role: 'employee', active: true, name: 'E3', mapView: true, mustChangePw: false },
  empJ: { role: 'employee', active: true, name: 'E5', jobView: true, mustChangePw: false },
  empJoff: { role: 'employee', active: false, name: 'E6', jobView: true, mustChangePw: false },
  empA: { role: 'employee', active: true, name: 'E7', ordAdd: true, mustChangePw: false },
  empAoff: { role: 'employee', active: false, name: 'E8', ordAdd: true, mustChangePw: false },
  empMoff: { role: 'employee', active: false, name: 'E4', mapView: true, mustChangePw: false },
  empX: { role: 'employee', active: true, name: 'E2', ordExp: true, mustChangePw: false },
  shop: { role: 'employee', active: true, name: 'S1', dept: 'store', mustChangePw: false },
  shop2: { role: 'employee', active: true, name: 'S2', dept: 'store', mustChangePw: false },
  shopNew: { role: 'employee', active: true, name: 'S3', dept: 'store', mustChangePw: true },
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
    await setDoc(doc(db, 'priv/empNew'), { hireDate: '2024-04-01' });
    await setDoc(doc(db, 'settings/account'), { initPw: 'x' });
    await setDoc(doc(db, 'customers/c1'), { code: '0001', name: 'X' });
    await setDoc(doc(db, 'orders/o1'), { date: '2026-12-19', code: '0001', status: 'open', driver: '', driverUid: '' });
    await setDoc(doc(db, 'orders/o2'), { date: '2026-12-19', code: '0002', status: 'assigned', driver: 'D2', driverUid: 'drv2' });
    await setDoc(doc(db, 'vehicleLogs/v1'), { date: '2026-12-19', vehicle: 'car1', driverUid: 'drv', startKm: 1000, endKm: null, endAt: 0, startAt: Date.now() });
    await setDoc(doc(db, 'audit/a1'), { action: 'x' });
    await setDoc(doc(db, 'settings/hr'), { approvers: ['admin', 'hr'] });
    await setDoc(doc(db, 'att/2026-12-19_emp'), { uid: 'emp', date: '2026-12-19', in: 1 });
    await setDoc(doc(db, 'leaveReq/r1'), { uid: 'emp', type: 'paid', status: 'pending', from: '2026-12-24', reason: 'x' });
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
  await assertSucceeds(updateDoc(doc(as('drv'), 'vehicleLogs/v1'), { noEnd: '其他' }));
  await assertFails(updateDoc(doc(as('drv'), 'vehicleLogs/v1'), { noEnd: 'x'.repeat(41) }));
  await assertFails(updateDoc(doc(as('drv'), 'vehicleLogs/v1'), { endAsked: true }));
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
test('v0.52 客户：总管理员能新增、修改，但谁都不能从页面直接删除', async () => {
  await assertSucceeds(updateDoc(doc(as('admin'), 'customers/c1'), { name: 'Y' }));
  for (const u of ['admin', 'mgr', 'drv', 'emp']) await assertFails(deleteDoc(doc(as(u), 'customers/c1')));
});

test('v0.52 同一客户第 2 趟：管理人员能加；两趟各自接单和送达；司机不能自己加，也不能改第几趟', async () => {
  const t2 = { date: '2026-12-19', code: '0001', addrIdx: 0, trip: 2, status: 'open', driver: '', driverUid: '' };
  await assertFails(setDoc(doc(as('drv'), 'orders/2026-12-19_0001_t2'), t2));
  await assertSucceeds(setDoc(doc(as('mgr'), 'orders/2026-12-19_0001_t2'), t2));
  await assertFails(updateDoc(doc(as('drv'), 'orders/2026-12-19_0001_t2'), { trip: 3 }));
  await assertSucceeds(updateDoc(doc(as('drv'), 'orders/2026-12-19_0001_t2'), { driver: 'D', driverUid: 'drv', status: 'assigned', assignedBy: 'self' }));
  await assertSucceeds(updateDoc(doc(as('drv'), 'orders/2026-12-19_0001_t2'), { status: 'done', doneAt: 1, payMethod: 'cash', cashAmount: 3000 }));
  assert.equal((await getDoc(doc(as('mgr'), 'orders/o1'))).data().status, 'open'); // 第 1 趟不受影响
});

test('v0.37 可以下载订单表的员工：订单还是只读，自己不能打开这个权限', async () => {
  const x = as('empX');
  await assertSucceeds(getDocs(collection(x, 'orders')));
  await assertFails(setDoc(doc(x, 'orders/new'), { date: '2026-12-19', code: '0001', status: 'open', driver: '', driverUid: '' }));
  await assertFails(updateDoc(doc(x, 'orders/o1'), { driver: 'E', driverUid: 'empX', status: 'assigned' }));
  await assertFails(deleteDoc(doc(x, 'orders/o1')));
  for (const c of ['vehicles', 'driverLocs', 'jobs', 'users', 'priv']) await assertFails(getDocs(collection(x, c)));
  await assertFails(updateDoc(doc(as('emp'), 'users/emp'), { ordExp: true }));
});
test('v0.46 可以看配送地图的员工：能读司机位置和地点，其他还是只读；停用后不能看', async () => {
  const m = as('empM');
  await assertSucceeds(getDocs(collection(m, 'driverLocs')));
  await assertSucceeds(getDocs(collection(m, 'places')));
  await assertFails(setDoc(doc(m, 'driverLocs/empM'), { name: 'E3', vehicle: '', lat: 35, lng: 139, acc: 1, at: 1 }));
  await assertFails(updateDoc(doc(m, 'orders/o1'), { driver: 'E3', driverUid: 'empM', status: 'assigned' }));
  for (const c of ['vehicles', 'jobs', 'users', 'priv']) await assertFails(getDocs(collection(m, c)));
  await assertFails(updateDoc(doc(as('emp'), 'users/emp'), { mapView: true }));
  await assertFails(getDocs(collection(as('emp'), 'driverLocs')));
  await assertFails(getDocs(collection(as('empMoff'), 'driverLocs')));
});
test('v0.32 员工：能看订单和客户，但不能新增、修改、删除；看不到车辆、司机位置、转货任务', async () => {
  await assertSucceeds(getDoc(doc(as('emp'), 'orders/o1')));
  await assertSucceeds(getDocs(collection(as('emp'), 'orders')));
  await assertSucceeds(getDocs(collection(as('emp'), 'customers')));
  await assertFails(setDoc(doc(as('emp'), 'orders/new'), { date: '2026-12-19', code: '0001', status: 'open', driver: '', driverUid: '' }));
  await assertFails(updateDoc(doc(as('emp'), 'orders/o1'), { driver: 'E', driverUid: 'emp', status: 'assigned' }));
  await assertFails(deleteDoc(doc(as('emp'), 'orders/o1')));
  await assertFails(updateDoc(doc(as('emp'), 'customers/c1'), { name: 'Y' }));
  for (const c of ['vehicles', 'driverLocs', 'jobs', 'users', 'priv']) await assertFails(getDocs(collection(as('emp'), c)));
  await assertFails(getDoc(doc(as('empNew'), 'orders/o1'))); // 没改初始密码
  await assertFails(getDoc(doc(as('empNew'), 'customers/c1')));
});
test('v0.32 HR 账号：能看人事资料；看不到订单、客户、车辆、审计日志；没改初始密码什么都看不到', async () => {
  for (const c of ['users', 'priv', 'leaveReq', 'att', 'docReq', 'shifts', 'payslips', 'presence', 'offDays']) await assertSucceeds(getDocs(collection(as('hrOnly'), c)));
  await assertSucceeds(getDoc(doc(as('hrOnly'), 'settings/hr')));
  for (const c of ['orders', 'customers', 'vehicles', 'places', 'templates', 'driverLocs', 'vehicleLogs', 'jobs', 'transfers', 'fuelLogs', 'reports', 'audit']) await assertFails(getDocs(collection(as('hrOnly'), c)));
  await assertFails(setDoc(doc(as('hrOnly'), 'orders/new'), { date: '2026-12-19', code: '0001', status: 'open' }));
  await assertFails(updateDoc(doc(as('hrOnly'), 'orders/o1'), { driver: 'D', driverUid: 'drv' }));
  await assertFails(setDoc(doc(as('hrOnly'), 'priv/emp'), { hireDate: '2020-01-01' }));
  await assertFails(updateDoc(doc(as('hrOnly'), 'users/hrOnly'), { role: 'admin' }));
  await assertFails(getDoc(doc(as('hrNew'), 'priv/emp')));
  await assertFails(getDocs(collection(as('hrNew'), 'users')));
});
test('审批设置 settings/：只有总管理员能读，谁都不能直接写', async () => {
  await assertSucceeds(getDoc(doc(as('admin'), 'settings/hr')));
  await assertFails(getDoc(doc(as('mgr'), 'settings/hr')));
  await assertFails(setDoc(doc(as('admin'), 'settings/hr'), { approvers: ['drv'] }));
});

test('v0.15 审批人（HR，管理人员）：能看全部申请、考勤和审批设置；不是审批人的管理人员不能', async () => {
  await assertSucceeds(getDocs(collection(as('hr'), 'leaveReq')));
  await assertSucceeds(getDoc(doc(as('hr'), 'att/2026-12-19_emp')));
  await assertSucceeds(getDoc(doc(as('hr'), 'settings/hr')));
  await assertSucceeds(getDoc(doc(as('hr'), 'priv/emp')));
  await assertFails(getDocs(collection(as('mgr'), 'leaveReq')));
  await assertFails(getDoc(doc(as('mgr'), 'att/2026-12-19_emp')));
  await assertFails(getDoc(doc(as('mgr'), 'settings/hr')));
  await assertFails(getDoc(doc(as('hr'), 'audit/a1')));          // 审批人看不到审计日志
  await assertFails(updateDoc(doc(as('hr'), 'leaveReq/r1'), { status: 'ok' })); // 审批只能通过服务器 decideReq
  await assertSucceeds(getDoc(doc(as('emp'), 'leaveReq/r1')));            // 本人能看自己的申请
});

test('v0.20 转货：司机记自己的、能改公里和删当天的；不能记别人的；管理人员能看全部，员工看不到', async () => {
  const x = { date: '2026-12-22', at: Date.now(), vehicle: 'car1', driver: 'D', driverUid: 'drv', dir: 'a2s', km: 18.5, memo: '' };
  await assertSucceeds(setDoc(doc(as('drv'), 'transfers/t1'), x));
  await assertFails(setDoc(doc(as('drv'), 'transfers/t2'), { ...x, driverUid: 'drv2' }));
  await assertFails(setDoc(doc(as('drv'), 'transfers/t3'), { ...x, km: -1 }));
  await assertFails(setDoc(doc(as('drv'), 'transfers/t4'), { ...x, dir: 'zz' }));
  await assertSucceeds(updateDoc(doc(as('drv'), 'transfers/t1'), { km: 20 }));
  await assertFails(updateDoc(doc(as('drv'), 'transfers/t1'), { driverUid: 'drv2' }));
  await assertFails(updateDoc(doc(as('drv2'), 'transfers/t1'), { km: 1 }));
  await assertSucceeds(getDoc(doc(as('mgr'), 'transfers/t1')));
  await assertFails(getDoc(doc(as('emp'), 'transfers/t1')));
  await assertFails(getDoc(doc(as('drv2'), 'transfers/t1')));
  await assertSucceeds(deleteDoc(doc(as('drv'), 'transfers/t1')));
});

test('v0.35 司机兼管理人员：两边的权限都有；不能自己加权限；看不到人事和审计日志', async () => {
  const o = { date: '2026-12-19', code: '0009', status: 'open', driver: '', driverUid: '' };
  await assertSucceeds(setDoc(doc(as('dual'), 'orders/n1'), o));
  await assertSucceeds(updateDoc(doc(as('dual'), 'orders/n1'), { driver: 'D2', driverUid: 'drv2', status: 'assigned' }));
  await assertSucceeds(getDocs(collection(as('dual'), 'users')));
  await assertSucceeds(updateDoc(doc(as('dual'), 'orders/o1'), { driver: 'DM', driverUid: 'dual', status: 'assigned' }));
  await assertSucceeds(setDoc(doc(as('dual'), 'driverLocs/dual'), { name: 'DM', vehicle: 'car1', lat: 1, lng: 1, acc: 1, at: 1 }));
  await assertFails(getDoc(doc(as('dual'), 'priv/drv')));
  await assertFails(getDoc(doc(as('dual'), 'audit/a1')));
  await assertFails(getDoc(doc(as('dual'), 'settings/hr')));
  await assertFails(getDoc(doc(as('dual'), 'att/2026-12-19_emp')));
  await assertFails(setDoc(doc(as('dual'), 'customers/c1'), { code: 'x' }));
  await assertFails(setDoc(doc(as('drv'), 'orders/n2'), o));
  await assertFails(updateDoc(doc(as('drv'), 'users/drv'), { mgr: true }));
  for (const u of ['dualNew', 'dualOff']) { await assertFails(getDoc(doc(as(u), 'orders/o1'))); await assertFails(setDoc(doc(as(u), 'orders/n3'), o)); }
});

test('v0.20 settings/ops：大家能读转货距离，只有总管理员能改', async () => {
  await assertSucceeds(setDoc(doc(as('admin'), 'settings/ops'), { transferKm: 18.5 }));
  await assertFails(setDoc(doc(as('mgr'), 'settings/ops'), { transferKm: 1 }));
  await assertFails(setDoc(doc(as('admin'), 'settings/ops'), { transferKm: -5 }));
  await assertFails(setDoc(doc(as('admin'), 'settings/hr'), { approvers: ['drv'] }));
  await assertSucceeds(getDoc(doc(as('drv'), 'settings/ops')));
  await assertSucceeds(getDoc(doc(as('emp'), 'settings/ops')));
  await assertFails(getDoc(doc(as('drv'), 'settings/hr')));
});

test('v0.21 取货·转货：管理人员加转货任务；司机领取、完成自己的；不能抢别人的；员工看不到；日历任务不能删', async () => {
  await env.withSecurityRulesDisabled(async c => { await setDoc(doc(c.firestore(), 'jobs/cal_1'), { src: 'cal', kind: 'pickup', date: '2026-12-22', title: '朝霞【X】TTL 10cs', status: 'open', driverUid: '' }); });
  const x = { src: 'manual', kind: 'xfer', date: '2026-12-22', title: '朝霞 → 店', trips: 2, memo: '', createdBy: 'mgr', createdAt: 1, driverUid: '', driver: '', status: 'open' };
  await assertSucceeds(setDoc(doc(as('mgr'), 'jobs/x1'), x));
  await assertFails(setDoc(doc(as('drv'), 'jobs/x2'), x));                        // 司机不能加任务
  await assertFails(setDoc(doc(as('mgr'), 'jobs/x3'), { ...x, src: 'cal' }));     // 不能伪造日历任务
  await assertFails(setDoc(doc(as('mgr'), 'jobs/x4'), { ...x, trips: 0 }));
  await assertSucceeds(getDoc(doc(as('drv'), 'jobs/x1')));
  await assertFails(getDoc(doc(as('emp'), 'jobs/x1')));
  await assertSucceeds(updateDoc(doc(as('drv'), 'jobs/cal_1'), { driverUid: 'drv', driver: 'D', status: 'taken' }));   // 领取
  await assertFails(updateDoc(doc(as('drv2'), 'jobs/cal_1'), { driverUid: 'drv2', driver: 'D2', status: 'taken' })); // 抢别人的
  await assertFails(updateDoc(doc(as('drv'), 'jobs/cal_1'), { title: 'x' }));                                        // 不能改内容
  await assertSucceeds(updateDoc(doc(as('drv'), 'jobs/cal_1'), { status: 'done', doneAt: 5 }));                      // 完成
  await assertSucceeds(updateDoc(doc(as('drv'), 'jobs/x1'), { driverUid: 'drv', driver: 'D', status: 'taken' }));
  await assertFails(updateDoc(doc(as('drv'), 'jobs/x1'), { status: 'done', tripsDone: 2, km: -3 }));
  await assertSucceeds(updateDoc(doc(as('drv'), 'jobs/x1'), { status: 'done', tripsDone: 2, km: 36 }));
  await assertSucceeds(updateDoc(doc(as('mgr'), 'jobs/cal_1'), { driverUid: 'drv2', driver: 'D2', status: 'taken' })); // 管理人员改派
  await assertSucceeds(updateDoc(doc(as('mgr'), 'jobs/cal_1'), { status: 'skip', driverUid: '', driver: '' }));       // v0.22 不需要派车
  await assertFails(updateDoc(doc(as('mgr'), 'jobs/cal_1'), { status: 'zzz' }));
  await assertFails(deleteDoc(doc(as('mgr'), 'jobs/cal_1')));
  await assertFails(deleteDoc(doc(as('drv'), 'jobs/x1')));
  await assertSucceeds(deleteDoc(doc(as('mgr'), 'jobs/x1')));
});

test('v0.23 在留卡更新申请 docReq：本人和审批人能看，别人看不到，谁都不能直接写', async () => {
  await env.withSecurityRulesDisabled(async c => { await setDoc(doc(c.firestore(), 'docReq/d1'), { uid: 'emp', kind: 'zr', status: 'pending', exp: '2027-01-01' }); });
  await assertSucceeds(getDoc(doc(as('emp'), 'docReq/d1')));
  await assertSucceeds(getDoc(doc(as('hr'), 'docReq/d1')));
  await assertSucceeds(getDoc(doc(as('admin'), 'docReq/d1')));
  await assertFails(getDoc(doc(as('drv'), 'docReq/d1')));
  await assertFails(getDoc(doc(as('mgr'), 'docReq/d1')));
  await assertFails(setDoc(doc(as('emp'), 'docReq/d2'), { uid: 'emp', kind: 'zr', status: 'ok' }));
  await assertFails(updateDoc(doc(as('hr'), 'docReq/d1'), { status: 'ok' }));
});

test('v0.24 工资明细：本人只能看已发布的自己的；HR 看全部；谁都不能直接写', async () => {
  await env.withSecurityRulesDisabled(async c => { const d = c.firestore();
    await setDoc(doc(d, 'payslips/2026-12_emp'), { uid: 'emp', status: 'published', net: 1 });
    await setDoc(doc(d, 'payslips/2026-11_emp'), { uid: 'emp', status: 'draft', net: 1 }); });
  await assertSucceeds(getDoc(doc(as('emp'), 'payslips/2026-12_emp')));
  await assertFails(getDoc(doc(as('emp'), 'payslips/2026-11_emp')));      // 草稿本人看不到
  await assertFails(getDoc(doc(as('drv'), 'payslips/2026-12_emp')));      // 别人的看不到
  await assertFails(getDoc(doc(as('mgr'), 'payslips/2026-12_emp')));      // 不是审批人的管理人员看不到
  await assertSucceeds(getDoc(doc(as('hr'), 'payslips/2026-11_emp')));
  await assertFails(setDoc(doc(as('hr'), 'payslips/2026-12_emp'), { uid: 'emp', status: 'published', net: 999 }));
});

test('v0.26 休息日调整：本人和 HR 能看；别人看不到；谁都不能直接写', async () => {
  await env.withSecurityRulesDisabled(async c => { await setDoc(doc(c.firestore(), 'shifts/emp_2026-12'), { uid: 'emp', month: '2026-12', days: { '2026-12-24': 'off' } }); });
  await assertSucceeds(getDoc(doc(as('emp'), 'shifts/emp_2026-12')));
  await assertSucceeds(getDoc(doc(as('hr'), 'shifts/emp_2026-12')));
  await assertFails(getDoc(doc(as('drv'), 'shifts/emp_2026-12')));
  await assertFails(getDoc(doc(as('mgr'), 'shifts/emp_2026-12')));
  await assertFails(setDoc(doc(as('emp'), 'shifts/emp_2026-12'), { uid: 'emp', month: '2026-12', days: {} }));
  await assertFails(setDoc(doc(as('hr'), 'shifts/emp_2026-12'), { uid: 'emp', month: '2026-12', days: {} }));
});

test('v0.29 没改初始密码的员工和司机：看不到自己的资料和订单；统一初始密码只有总管理员能读，谁都不能直接写', async () => {
  await assertFails(getDoc(doc(as('empNew'), 'priv/empNew')));
  await assertSucceeds(getDoc(doc(as('empNew'), 'users/empNew')));
  await assertSucceeds(getDoc(doc(as('emp'), 'priv/emp')));
  await assertFails(getDoc(doc(as('drvNew'), 'orders/o1')));
  await assertSucceeds(getDoc(doc(as('drv'), 'orders/o1')));
  await assertSucceeds(getDoc(doc(as('admin'), 'settings/account')));
  for (const u of ['mgr', 'hr', 'emp', 'drv', 'admNew']) await assertFails(getDoc(doc(as(u), 'settings/account')));
  await assertFails(setDoc(doc(as('admin'), 'settings/account'), { initPw: 'y' }));
});

test('v0.36 转货申请：店铺员工新增和撤回自己的；司机接单；别的员工和 HR 不行', async () => {
  const r = { src: 'req', kind: 'xfer', date: '2026-12-23', title: '朝霞 → 店', trips: 1, memo: 'x 10', time: '15:00', createdBy: 'shop', reqName: 'S1', createdAt: 1, driverUid: '', driver: '', status: 'open' };
  const put = (u, id, d) => setDoc(doc(as(u), 'jobs/' + id), d);
  const q = (u, ...w) => getDocs(query(collection(as(u), 'jobs'), ...w.map(x => where(...x))));
  await env.withSecurityRulesDisabled(async c => { await setDoc(doc(c.firestore(), 'jobs/cal_1'), { src: 'cal', kind: 'pickup', date: '2026-12-23', status: 'open', driverUid: '' }); });
  await assertSucceeds(put('shop', 'r1', r));
  for (const bad of [{ createdBy: 'shop2' }, { reqName: 'X' }, { driverUid: 'drv' }, { status: 'taken' }, { src: 'manual' }, { memo: '' }, { memo: 'x'.repeat(101) }, { trips: 0 }, { title: 'x' }, { date: 'x' }, { extra: 1 }])
    await assertFails(put('shop', 'bad', { ...r, ...bad }));
  await assertFails(put('emp', 'r2', { ...r, createdBy: 'emp', reqName: 'E' }));          // 不是店铺的员工
  await assertFails(put('shopNew', 'r2', { ...r, createdBy: 'shopNew', reqName: 'S3' })); // 没改初始密码
  await assertFails(put('drv', 'r2', { ...r, createdBy: 'drv', reqName: 'D' }));
  await assertSucceeds(q('shop2', ['src', '==', 'req'], ['status', '==', 'open']));
  await assertSucceeds(q('shop', ['src', '==', 'req'], ['date', '==', '2026-12-23']));
  await assertFails(q('shop', ['date', '==', '2026-12-23']));                              // 看不到日历取货任务
  await assertFails(getDoc(doc(as('shop'), 'jobs/cal_1')));
  await assertFails(q('emp', ['src', '==', 'req']));
  await assertFails(q('hrOnly', ['src', '==', 'req']));
  await assertSucceeds(q('drv', ['src', '==', 'req'], ['status', '==', 'open']));
  await assertFails(updateDoc(doc(as('shop'), 'jobs/r1'), { memo: 'y' }));
  await assertFails(deleteDoc(doc(as('shop2'), 'jobs/r1')));                               // 不能撤回别人的
  await assertSucceeds(updateDoc(doc(as('drv'), 'jobs/r1'), { driverUid: 'drv', driver: 'D', status: 'taken', vehicle: '' }));
  await assertFails(updateDoc(doc(as('drv2'), 'jobs/r1'), { driverUid: 'drv2', driver: 'D2', status: 'taken' }));
  await assertFails(deleteDoc(doc(as('shop'), 'jobs/r1')));                                // 有人接了就不能撤回
  await assertSucceeds(updateDoc(doc(as('drv'), 'jobs/r1'), { driverUid: '', driver: '', status: 'open', vehicle: '' }));
  await assertSucceeds(updateDoc(doc(as('mgr'), 'jobs/r1'), { driverUid: 'drv2', driver: 'D2', status: 'taken' }));
  await assertSucceeds(updateDoc(doc(as('drv2'), 'jobs/r1'), { status: 'done', doneAt: 5, tripsDone: 1 }));
  // v0.38 总管理员和管理人员也能申请，只能用自己的名义
  const nm = {}; await env.withSecurityRulesDisabled(async c => { for (const u of ['mgr', 'admin']) nm[u] = (await getDoc(doc(c.firestore(), 'users/' + u))).data().name || ''; });
  for (const u of ['mgr', 'admin']) {
    await assertSucceeds(put(u, 'o_' + u, { ...r, createdBy: u, reqName: nm[u] }));
    await assertFails(put(u, 'bad', { ...r, createdBy: 'shop', reqName: 'S1' }));
    await assertFails(put(u, 'bad', { ...r, createdBy: u, reqName: nm[u], status: 'taken', driverUid: 'drv' }));
    await assertFails(deleteDoc(doc(as('shop'), 'jobs/o_' + u)));
    await assertSucceeds(deleteDoc(doc(as(u), 'jobs/o_' + u)));
  }
  await assertFails(put('hrOnly', 'bad', { ...r, createdBy: 'hrOnly', reqName: 'H' }));
  await assertSucceeds(put('shop', 'r3', r));
  await assertSucceeds(deleteDoc(doc(as('shop'), 'jobs/r3')));
});

test('v0.47 车辆记录：总管理员可以补录、修改、删除；管理人员和司机不行', async () => {
  const f = { date: '2026-12-10', at: 1, vehicle: 'car1', vehId: 'car1', driver: 'A', driverUid: '', liters: 50, amount: 8000, km: 1234, pay: 'card', by: 'A' };
  const v = { date: '2026-12-10', vehicle: 'car1', driver: 'D', driverUid: 'drv', startKm: 1, startAt: 1, endKm: 2, endAt: 1, by: 'A' };
  const m = { date: '2026-12-10', vehicle: 'car1', vehId: 'car1', item: 'x', km: null, cost: 100, shop: '', at: 1, by: 'A' };
  const r = { date: '2026-12-10', at: 1, vehicle: 'car1', vehId: 'car1', driver: 'A', driverUid: 'admin', kind: 'other', temp: null, text: 'x', status: 'open' };
  for (const [c, d, ch] of [['fuelLogs', f, { liters: 60 }], ['vehicleLogs', v, { startKm: 0 }], ['maintLogs', { ...m, add: true, qty: 10, unit: 'L' }, { qty: 12 }], ['reports', r, { status: 'done' }]]) {
    const at = u => doc(as(u), c + '/z1');
    await assertSucceeds(setDoc(at('admin'), d));
    await assertSucceeds(updateDoc(at('admin'), ch));
    for (const u of ['mgr', 'drv2', 'emp', 'hrOnly']) await assertFails(deleteDoc(at(u)));
    for (const u of ['drv2', 'emp', 'hrOnly']) await assertFails(updateDoc(at(u), ch));
    await assertSucceeds(deleteDoc(at('admin')));
  }
  for (const u of ['mgr', 'emp', 'hrOnly', 'admNew']) for (const [c, d] of [['fuelLogs', f], ['maintLogs', m], ['reports', { ...r, driverUid: u, driver: U[u].name }]]) await assertFails(setDoc(doc(as(u), c + '/z2'), d));
  await assertFails(setDoc(doc(as('drv'), 'fuelLogs/z3'), { ...f, driverUid: 'drv', driver: 'D' })); // 司机不能带「登记人」字段
  await assertFails(setDoc(doc(as('admin'), 'reports/z4'), { ...r, driverUid: 'drv', driver: 'D' })); // 不能用别人的名义
});

test('v0.54 查看取货日程：开启的员工只能看仓库取货，不能改；没开启的看不到', async () => {
  await env.withSecurityRulesDisabled(async c => { const f = c.firestore();
    await setDoc(doc(f, 'jobs/jp'), { src: 'cal', kind: 'pickup', date: '2026-12-25', title: 't', status: 'open', driverUid: '' });
    await setDoc(doc(f, 'jobs/jx'), { src: 'manual', kind: 'xfer', date: '2026-12-25', title: 't', status: 'open', driverUid: '' }); });
  const q = u => getDocs(query(collection(as(u), 'jobs'), where('kind', '==', 'pickup'), where('date', '==', '2026-12-25')));
  await assertSucceeds(q('empJ')); await assertSucceeds(getDoc(doc(as('empJ'), 'jobs/jp')));
  await assertFails(getDoc(doc(as('empJ'), 'jobs/jx')));
  await assertFails(getDocs(query(collection(as('empJ'), 'jobs'), where('date', '==', '2026-12-25'))));
  await assertFails(updateDoc(doc(as('empJ'), 'jobs/jp'), { status: 'done', doneAt: 1 }));
  await assertFails(updateDoc(doc(as('empJ'), 'jobs/jp'), { driverUid: 'empJ', driver: 'E5', status: 'taken' }));
  await assertFails(deleteDoc(doc(as('empJ'), 'jobs/jp')));
  await assertFails(q('emp')); await assertFails(q('empM')); await assertFails(q('empJoff'));
  await assertFails(updateDoc(doc(as('emp'), 'users/emp'), { jobView: true }));
});

test('v0.55 录单：开启的员工只能新增没分配的订单，不能分配、修改、删除；没开启的不能加', async () => {
  await env.withSecurityRulesDisabled(async c => { await setDoc(doc(c.firestore(), 'customers/7001'), { code: '7001', name: 'C' }); });
  const o = (u, x = {}) => ({ date: '2026-12-25', code: '7001', addrIdx: 0, driver: '', driverUid: '', vehicle: '', assignedBy: '', status: 'open', priority: false, createdAt: 1, createdBy: u, src: '手动', extId: '', note: '', ...x });
  const add = (u, id, x) => setDoc(doc(as(u), 'orders/' + id), o(u, x));
  await assertSucceeds(add('empA', '2026-12-25_7001')); await assertSucceeds(add('empA', '2026-12-25_7001_1', { addrIdx: 1 }));
  await assertSucceeds(add('empA', '2026-12-25_7001_t2', { trip: 2, note: 'n' }));
  for (const x of [{ driver: 'D', driverUid: 'drv' }, { status: 'assigned' }, { status: 'done' }, { priority: true }, { createdBy: 'mgr' }, { note: 'x'.repeat(201) }, { payMethod: 'cash' }, { date: '2026-12-26' }, { code: '7002' }, { src: 'x' }]) await assertFails(add('empA', '2026-12-25_7001_t3', x));
  await assertFails(add('empA', '2026-12-25_7999', { code: '7999' })); // 没有这个客户
  await assertFails(add('empA', 'abc'));
  await assertFails(updateDoc(doc(as('empA'), 'orders/2026-12-25_7001'), { note: 'z' }));
  await assertFails(updateDoc(doc(as('empA'), 'orders/2026-12-25_7001'), { driver: 'D', driverUid: 'drv', status: 'assigned' }));
  await assertFails(add('empA', '2026-12-25_7001')); // 不能覆盖已有的订单
  await assertFails(deleteDoc(doc(as('empA'), 'orders/2026-12-25_7001')));
  for (const u of ['emp', 'empM', 'empJ', 'empX', 'shop', 'empAoff']) await assertFails(add(u, '2026-12-25_7001_t4', { trip: 4 }));
  await assertFails(setDoc(doc(as('empA'), 'customers/7003'), { code: '7003', name: 'C' }));
  await assertFails(updateDoc(doc(as('emp'), 'users/emp'), { ordAdd: true }));
});
