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
