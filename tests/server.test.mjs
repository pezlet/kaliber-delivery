// v0.43 服务器函数测试（本地模拟器）：审批、操作记录、撤回、打卡、日历同步
import { test, beforeEach } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('只能在本地模拟器里跑');
process.env.GCLOUD_PROJECT = 'demo-server';
const require = createRequire(new URL('../functions/index.js', import.meta.url));
const F = require('./index.js'), admin = require('firebase-admin'), db = admin.firestore();
const call = (fn, uid, data) => F[fn].run({ auth: uid ? { uid } : null, data });
const deny = async (p, re) => assert.rejects(p, e => re.test(e.message) || assert.fail(e.message));
const day = (n = 0) => new Date(Date.now() + 9 * 3600e3 + n * 864e5).toISOString().slice(0, 10);
const U = { adm: { role: 'admin', name: 'A' }, admNew: { role: 'admin', name: 'A2', mustChangePw: true }, mgr: { role: 'manager', name: 'M' }, hr: { role: 'hr', name: 'H' },
  drv: { role: 'driver', name: 'D' }, drv2: { role: 'driver', name: 'D2' }, emp: { role: 'employee', name: 'E' }, off: { role: 'employee', name: 'X', active: false } };
beforeEach(async () => {
  for (const c of await db.listCollections()) await db.recursiveDelete(c);
  await db.doc('settings/hr').set({ approvers: ['adm'] });
  for (const [k, v] of Object.entries(U)) await db.doc('users/' + k).set({ active: true, ...v });
});
// 模拟页面直接写数据库：写入后跑一次操作记录触发器
async function write(uid, trigger, path, fn) {
  const ref = db.doc(path), before = await ref.get(); await fn(ref); const after = await ref.get();
  await F[trigger].run({ data: { before, after }, params: { id: ref.id }, authType: 'user', authId: uid });
}
const logOf = async uid => (await call('myLog', uid)).log;
const order = { date: day(), code: '0001', status: 'open', driver: '', driverUid: '', vehicle: '', note: '' };

test('没登录、停用、没改初始密码的总管理员：都不能用', async () => {
  await deny(call('myLog', null), /登录/); await deny(call('myLog', 'off'), /不能使用/);
  await deny(call('updateUser', 'admNew', { uid: 'emp', name: 'Z' }), /只有管理员/);
  await deny(call('updateUser', 'emp', { uid: 'emp', ordExp: true }), /只有管理员/);
  await deny(call('updateUser', 'emp', { uid: 'emp', mapView: true }), /只有管理员/);
  await deny(call('updateUser', 'emp', { uid: 'emp', jobView: true }), /只有管理员/);
  await deny(call('updateUser', 'adm', { uid: 'emp', jobView: 'yes' }), /取货日程/);
  await deny(call('updateUser', 'emp', { uid: 'emp', ordAdd: true }), /只有管理员/);
  await deny(call('updateUser', 'adm', { uid: 'emp', ordAdd: 'yes' }), /录单/); await deny(call('updateUser', 'adm', { uid: 'drv', ordAdd: true }), /录单/);
  await deny(call('updateUser', 'adm', { uid: 'emp/x/y', name: 'Z' }), /uid/);
});
test('请假审批：天数由服务器重算，重复审批只算一次，编号不合理会拒绝', async () => {
  const r = { uid: 'emp', name: 'E', type: 'paid', from: '2026-12-25', to: '2026-12-28', days: 0.5, reason: 'x', status: 'pending', at: Date.now() };
  await db.doc('leaveReq/a').set(r);
  await deny(call('decideReq', 'emp', { id: 'a', ok: true }), /审批人/); await deny(call('decideReq', 'mgr', { id: 'a', ok: true }), /审批人/);
  await deny(call('decideReq', 'hr', { id: 'a/b/c', ok: true }), /参数/);
  const res = await Promise.allSettled([call('decideReq', 'hr', { id: 'a', ok: false }), call('decideReq', 'adm', { id: 'a', ok: false })]);
  assert.equal(res.filter(x => x.status === 'fulfilled').length, 1);
  await db.doc('leaveReq/b').set(r); await call('decideReq', 'hr', { id: 'b', ok: true });
  const b = (await db.doc('leaveReq/b').get()).data(); assert.equal(b.days, 3); assert.equal(b.status, 'ok'); // 星期日不算
  for (const [k, type, ok] of [['d1', 'paid', 0], ['d2', 'paidAm', 0], ['d3', 'holidayWork', 1]]) { await db.doc('leaveReq/' + k).set({ ...r, type, to: r.from, days: 1 });
    ok ? await call('decideReq', 'hr', { id: k, ok: true }) : await deny(call('decideReq', 'hr', { id: k, ok: true }), /重复/); }
  for (const type of ['paidAm', 'paidPm']) { await db.doc('leaveReq/' + type).set({ ...r, type, from: '2027-01-08', to: '2027-01-08' }); await call('decideReq', 'hr', { id: type, ok: true }); }
  await db.doc('leaveReq/c').set({ ...r, from: 'abc', to: 'abc' }); await deny(call('decideReq', 'hr', { id: 'c', ok: true }), /日期/);
});
test('打卡更正：批准后按申请的时间，跨夜算到第二天', async () => {
  await db.doc('leaveReq/f').set({ uid: 'emp', name: 'E', type: 'fix', from: '2026-12-22', to: '2026-12-22', days: 1, reason: 'x', fixIn: '22:00', fixOut: '06:00', fixBreak: 60, status: 'pending', at: 1 });
  await call('decideReq', 'hr', { id: 'f', ok: true });
  const a = (await db.doc('att/2026-12-22_emp').get()).data(); assert.equal(a.out - a.in, 8 * 3600e3); assert.equal(a.edited, true);
});
test('打卡：没有位置、太远不行；不能打两次；跨夜下班记到昨天', async () => {
  const loc = { lat: 35.7189, lng: 139.7239, acc: 10 };
  await deny(call('punch', 'emp', { type: 'in' }), /位置/); await deny(call('punch', 'emp', { type: 'in', loc: { lat: 34, lng: 135, acc: 5 } }), /范围/);
  await deny(call('punch', 'emp', { type: 'out', loc }), /还没有打上班卡/);
  const two = await Promise.allSettled([call('punch', 'emp', { type: 'in', loc }), call('punch', 'emp', { type: 'in', loc })]);
  assert.equal(two.filter(x => x.status === 'fulfilled').length, 1);
  await call('punch', 'emp', { type: 'out', loc }); await deny(call('punch', 'emp', { type: 'out', loc }), /已经打过/);
  await db.doc(`att/${day(-1)}_drv`).set({ uid: 'drv', date: day(-1), in: Date.now() - 9 * 3600e3, out: null, breaks: [] });
  assert.equal((await call('punch', 'drv', { type: 'out', loc })).date, day(-1));
});
test('操作记录：只看到自己的；接单可以撤回；别人不能撤回我的', async () => {
  await db.doc('orders/o1').set(order);
  await write('drv', 'auditOrders', 'orders/o1', r => r.update({ driver: 'D', driverUid: 'drv', status: 'assigned', vehicle: 'c' }));
  const [x] = await logOf('drv'); assert.equal(x.can, true); assert.equal((await logOf('drv2')).length, 0);
  await deny(call('undoMine', 'drv2', { id: x.id }), /自己/); await deny(call('undoMine', 'drv', { id: '../a' }), /参数/);
  await call('undoMine', 'drv', { id: x.id });
  const o = (await db.doc('orders/o1').get()).data(); assert.equal(o.status, 'open'); assert.equal(o.driverUid, '');
  await deny(call('undoMine', 'drv', { id: x.id }), /改过/);
});
test('操作记录：之后有人改过就不能撤回；管理人员能恢复删错的订单', async () => {
  await db.doc('orders/o2').set(order);
  await write('drv', 'auditOrders', 'orders/o2', r => r.update({ driver: 'D', driverUid: 'drv', status: 'assigned' }));
  await write('mgr', 'auditOrders', 'orders/o2', r => r.update({ driver: 'D2', driverUid: 'drv2' }));
  assert.equal((await logOf('drv'))[0].can, false);
  await write('mgr', 'auditOrders', 'orders/o2', async r => { await r.update({ deletedBy: 'mgr', deletedAt: 1 }); await r.delete(); });
  const del = (await logOf('mgr')).find(x => x.detail.op === 'delete'); await call('undoMine', 'mgr', { id: del.id });
  assert.equal((await db.doc('orders/o2').get()).get('driver'), 'D2');
});
test('操作记录：已批准的请假不能撤回，未批准的可以', async () => {
  const r = { uid: 'emp', name: 'E', type: 'paid', from: day(3), to: day(3), days: 1, reason: '', status: 'pending', at: Date.now() };
  await write('emp', 'auditLeaveReq', 'leaveReq/p', x => x.set(r)); await write('emp', 'auditLeaveReq', 'leaveReq/q', x => x.set(r));
  await call('decideReq', 'hr', { id: 'q', ok: true });
  const L = await logOf('emp'), f = k => L.find(x => x.target === 'leaveReq/' + k); assert.equal(f('q').can, false);
  await call('undoMine', 'emp', { id: f('p').id }); assert.equal((await db.doc('leaveReq/p').get()).get('status'), 'cancelled');
});
test('删除订单：只有管理人员；编号带 / 会拒绝', async () => {
  await db.doc('orders/o3').set(order);
  await deny(call('deleteOrder', 'emp', { id: 'o3' }), /管理人员/); await deny(call('deleteOrder', 'drv', { id: 'o3' }), /管理人员/); await deny(call('deleteOrder', 'mgr', { id: 'a/b' }), /缺少/);
  await call('deleteOrder', 'mgr', { id: 'o3' }); assert.equal((await db.doc('orders/o3').get()).exists, false);
});
test('v0.52 删除客户：只有总管理员；有订单的不能删；模板里一起去掉；记入操作记录', async () => {
  const put = c => db.doc('customers/' + c).set({ code: c, name: 'N' + c }); await put('0701'); await put('0702');
  await db.doc('orders/x0702').set({ ...order, code: '0702', date: '2020-01-01' }); await db.doc('templates/t7').set({ name: 't', codes: ['0701', '0701-1', '0702'] });
  for (const u of ['mgr', 'hr', 'emp', 'drv']) await deny(call('deleteCustomer', u, { code: '0701' }), /管理员/); await deny(call('deleteCustomer', null, { code: '0701' }), /登录/);
  await deny(call('deleteCustomer', 'adm', { code: '../x' }), /缺少/); await deny(call('deleteCustomer', 'adm', { code: '0702' }), /有订单/);
  await call('deleteCustomer', 'adm', { code: '0701' });
  assert.equal((await db.doc('customers/0701').get()).exists, false); assert.equal((await db.doc('customers/0702').get()).exists, true);
  assert.deepEqual((await db.doc('templates/t7').get()).get('codes'), ['0702']);
  const l = (await db.collection('audit').where('target', '==', 'customers/0701').get()).docs.map(d => d.data()); assert.equal(l.length, 1); assert.equal(l[0].uid, 'adm'); assert.equal(l[0].detail.data.name, 'N0701');
});
test('日历同步：红色取货、改到范围外的日期要收起、已完成的不动、超过 500 条也能写', async () => {
  require('google-auth-library'); // 用假的登录和假的日历，不连 Google
  const lib = require.cache[require.resolve('google-auth-library')], real = { exports: lib.exports, fetch: globalThis.fetch };
  lib.exports = { GoogleAuth: class { async getClient() { return {}; } }, Impersonated: class { async getAccessToken() { return { token: 't' }; } } };
  let items = [];
  globalThis.fetch = async u => ({ ok: true, json: async () => String(u).includes('/events') ? { items } : { labelProperties: { eventLabels: [{ id: 'r', backgroundColor: '#d50000' }, { id: 'b', backgroundColor: '#039be5' }] } } });
  try {
    const ev = (id, l, start) => ({ id, summary: '朝霞【倉庫】TTL 10cs', eventLabelId: l, start: start || { date: day(1) } });
    items = [ev('red', 'r'), ev('blue', 'b'), ev('timed', 'r', { dateTime: day(1) + 'T10:00:00+09:00' }), ev('gone', 'r'), ev('done', 'r'), ...Array.from({ length: 520 }, (_, i) => ev('m' + i, 'r'))];
    assert.equal((await call('calendarSyncNow', 'mgr')).n, 525);
    const j = async id => (await db.doc('jobs/cal_' + id).get()).data();
    assert.equal((await j('red')).kind, 'pickup'); assert.equal((await j('red')).status, 'open'); assert.equal((await j('blue')).kind, 'other'); assert.equal((await j('timed')).why, 'cust');
    await db.doc('jobs/cal_red').update({ status: 'taken', driverUid: 'drv', driver: 'D' }); await db.doc('jobs/cal_done').update({ status: 'done' });
    items = items.filter(x => !['gone', 'done'].includes(x.id)); await call('calendarSyncNow', 'mgr');
    assert.equal((await j('gone')).cancelled, true); assert.equal((await j('done')).cancelled, false); assert.equal((await j('red')).driverUid, 'drv');
    items.push(ev('gone', 'r')); await call('calendarSyncNow', 'mgr'); assert.equal((await j('gone')).cancelled, false);
    await deny(call('calendarSyncNow', 'emp'), /管理人员/);
  } finally { lib.exports = real.exports; globalThis.fetch = real.fetch; }
});

test('按路况排路线：只有司机、优先的先送、次数上限、失败不泄露内容', async () => {
  const L = { '0001': [35.73, 139.71], '0002': [35.69, 139.70], '0003': [35.71, 139.77], '0004': [35.80, 139.72] };
  for (const [c, [lat, lng]] of Object.entries(L)) await db.doc('customers/' + c).set({ code: c, lat, lng });
  await db.doc('customers/0005').set({ code: '0005' }); // 没有坐标
  const put = (c, x) => db.doc('orders/' + day() + '_' + c).set({ ...order, code: c, driverUid: 'drv', driver: 'D', status: 'assigned', ...x });
  for (const c of ['0001', '0002', '0003', '0004', '0005']) await put(c); await put('0002', { priority: true });
  await db.doc('orders/' + day() + '_0003_t2').set({ ...order, code: '0003', trip: 2, driverUid: 'drv', driver: 'D', status: 'assigned' }); // v0.52 第 2 趟：同一地点只算一站
  await db.doc('orders/other').set({ ...order, code: '0004', driverUid: 'drv2', status: 'assigned' });
  const seen = []; F._setRouteFetch(async b => { seen.push(b); const n = b.intermediates.length; return { routes: [{ duration: '600s', distanceMeters: 5000, ...(n > 1 ? { optimizedIntermediateWaypointIndex: [...Array(n).keys()].reverse() } : {}) }] }; });
  const W = { lat: 35.8123, lng: 139.6062 }, go = (u, x) => call('planRoute', u, { date: day(), origin: W, end: W, ...x });
  for (const u of ['mgr', 'emp', 'hr', 'adm']) await deny(go(u), /只有司机/); await deny(go(null), /登录/);
  await deny(go('drv', { origin: { lat: 1, lng: 2 } }), /位置/); await deny(go('drv', { date: day(-1) }), /日期/); assert.equal(seen.length, 0);
  const r = await go('drv'); assert.equal(r.order[0], '0002'); assert.deepEqual([...r.order].sort(), ['0001', '0002', '0003', '0004']);
  assert.equal(r.min, 20); assert.equal(r.km, 10); assert.equal(r.noLoc, 1); assert.equal(seen.length, 2);
  assert.ok(seen.every(b => b.routingPreference === 'TRAFFIC_AWARE')); assert.equal(seen[1].origin.location.latLng.latitude, 35.69);
  await deny(go('drv'), /10 秒/);
  const u = db.doc('usage/routes_' + day()); assert.equal((await u.get()).get('n'), 2);
  await u.update({ by: {} }); const e = await go('drv', { end: null }); assert.equal(e.order.length, 4); // 不返回：最后一站是终点
  await u.set({ n: 149, by: {} }); await deny(go('drv'), /用完/); assert.equal(seen.length, 4);
  await u.set({ n: 0 }); F._setRouteFetch(async () => { throw new Error('secret detail'); }); await assert.rejects(go('drv'), x => /取不到路况/.test(x.message) && !/secret/.test(x.message));
  await deny(go('drv2', { date: day(1) }), /没有可以/);
});

test('重设司机 PIN：初始 PIN 过期的重新算 7 天；已改过的不受影响', async () => {
  const A = admin.auth(), keep = [A.updateUser, A.revokeRefreshTokens]; A.updateUser = async () => ({}); A.revokeRefreshTokens = async () => {};
  try {
    await db.doc('users/drv').update({ mustChangePw: true, pwSetAt: Date.now() - 8 * 864e5 });
    await deny(call('changeMyPassword', 'drv', { password: '482913' }), /过期/);
    await call('updateUser', 'adm', { uid: 'drv', pin: '739205' }); await call('changeMyPassword', 'drv', { password: '482913' });
    await call('updateUser', 'adm', { uid: 'drv2', pin: '739205' }); assert.equal((await db.doc('users/drv2').get()).get('pwSetAt'), undefined);
  } finally { [A.updateUser, A.revokeRefreshTokens] = keep; }
});
test('v0.53 选车：上次没填回程里程先补填，跳过要有原因，每条只问一次；旧页面照旧', async () => {
  await db.doc('vehicles/c1').set({ name: 'c1', active: true, type: '', licReq: '' });
  const log = (id, n, uid, x = {}) => db.doc('vehicleLogs/' + id).set({ date: day(n), vehicle: 'c1', driver: uid, driverUid: uid, startKm: 1000, startAt: Date.now() + n * 864e5, endKm: null, endAt: 0, ...x });
  await log('a', -3, 'drv'); await log('b', -1, 'drv', { startKm: 1050 }); await log('o', -2, 'drv2'); await log('old', -40, 'drv');
  const go = x => call('startVehicle', 'drv', { vehicle: 'c1', km: 1200, askPrev: true, ...x });
  let r = await go(); assert.equal(r.prev.id, 'a'); assert.equal(r.prev.startKm, 1000);
  await deny(go({ prev: { id: 'a', km: 999 } }), /小/); await deny(go({ prev: { id: 'a', km: 1201 } }), /大/); await deny(go({ prev: { id: 'a' } }), /原因/);
  await deny(go({ prev: { id: 'o', km: 1100 } }), /已经填过/); await deny(go({ prev: { id: 'old', km: 1100 } }), /已经填过/);
  r = await go({ prev: { id: 'a', km: 1050 } }); assert.equal(r.prev.id, 'b'); assert.equal((await db.doc('vehicleLogs/a').get()).get('endKm'), 1050);
  r = await go({ prev: { id: 'b', why: '其他' } }); assert.equal(r.ok, true);
  const b = (await db.doc('vehicleLogs/b').get()).data(); assert.equal(b.endKm, null); assert.equal(b.noEnd, '其他');
  assert.equal((await go()).ok, true); assert.equal((await db.doc('vehicleLogs/o').get()).get('endKm'), null);
  await log('z', -1, 'drv'); assert.equal((await call('startVehicle', 'drv', { vehicle: 'c1', km: 1200 })).ok, true);
});
test('v0.55 录单的员工：只能撤回自己加的、还没分配的订单；取消许可后不能撤回', async () => {
  await call('updateUser', 'adm', { uid: 'emp', ordAdd: true }); assert.equal((await db.doc('users/emp').get()).get('ordAdd'), true);
  const o = { ...order, createdBy: 'emp' };
  for (const k of ['e1', 'e2', 'e3']) await write('emp', 'auditOrders', 'orders/' + k, r => r.set(o));
  await write('mgr', 'auditOrders', 'orders/m1', r => r.set(order));
  await write('mgr', 'auditOrders', 'orders/e2', r => r.update({ driver: 'D', driverUid: 'drv', status: 'assigned' }));
  const L = await logOf('emp'), f = k => L.find(x => x.target === 'orders/' + k); assert.equal(f('m1'), undefined);
  assert.equal(f('e1').can, true); assert.equal(f('e2').can, false); assert.match(f('e2').why, /分配/);
  await deny(call('undoMine', 'emp', { id: f('e2').id }), /分配/);
  await deny(call('undoMine', 'emp', { id: (await logOf('mgr')).find(x => x.target === 'orders/m1').id }), /自己/);
  await call('undoMine', 'emp', { id: f('e1').id }); assert.equal((await db.doc('orders/e1').get()).exists, false);
  await deny(call('deleteOrder', 'emp', { id: 'e3' }), /管理人员/);
  await call('updateUser', 'adm', { uid: 'emp', ordAdd: false }); await deny(call('undoMine', 'emp', { id: f('e3').id }), /权限/);
});
