const test = require('node:test'), assert = require('node:assert'), { undoPlan } = require('./undo');
const N = 1e12, dr = { uid: 'd', office: false, driver: true }, of = { uid: 'm', office: true, driver: false }, em = { uid: 'e', office: false, driver: false };
const E = (uid, target, detail, o = {}) => ({ uid, action: target.startsWith('orders') ? 'order' : 'data', target, detail, at: N - 1000, ...o });
const take = E('d', 'orders/o1', { op: 'update', ch: { driver: ['', 'D'], driverUid: [null, 'd'], status: ['open', 'assigned'] } });
test('司机接单可以撤回，原来没有的项目恢复为空', () => assert.deepEqual(undoPlan(take, { driver: 'D', driverUid: 'd', status: 'assigned' }, dr, N).patch, { driver: '', driverUid: null, status: 'open' }));
test('之后有人改过不能撤回', () => assert.match(undoPlan(take, { driver: 'X', driverUid: 'x', status: 'assigned' }, dr, N).reason, /改过/));
test('不能撤回别人的', () => assert.ok(undoPlan(take, { driver: 'D', driverUid: 'd', status: 'assigned' }, of, N).reason));
test('超过 24 小时不能撤回', () => assert.match(undoPlan({ ...take, at: N - 864e5 - 1 }, { driver: 'D', driverUid: 'd', status: 'assigned' }, dr, N).reason, /24/));
test('退回订单后被别人接走不能撤回', () => assert.ok(undoPlan(E('d', 'orders/o1', { op: 'update', ch: { driverUid: ['d', ''] } }), { driverUid: 'x' }, dr, N).reason));
test('录单：没分配可以撤回，司机和员工不行，已分配不行', () => {
  const x = E('m', 'orders/o1', { op: 'create', data: { code: '1', status: 'open' } });
  assert.equal(undoPlan(x, { code: '1', status: 'open' }, of, N).del, true); assert.ok(undoPlan(x, { code: '1', status: 'assigned' }, of, N).reason);
  assert.ok(undoPlan({ ...x, uid: 'e' }, { code: '1', status: 'open' }, em, N).reason); assert.ok(undoPlan({ ...x, uid: 'd' }, { code: '1', status: 'open' }, dr, N).reason);
});
test('删除订单可以恢复，已存在就不行', () => { const x = E('m', 'orders/o1', { op: 'delete', data: { code: '1' } }); assert.deepEqual(undoPlan(x, null, of, N).set, { code: '1' }); assert.ok(undoPlan(x, {}, of, N).reason); assert.equal(undoPlan({ ...x, uid: 'd' }, null, dr, N).path, undefined); });
test('申请和证件只能撤回等待处理的', () => {
  const x = E('e', 'leaveReq/r', { op: 'create', data: {} }), y = { uid: 'e', action: 'submitDoc', target: 'q1', detail: {}, at: N };
  assert.equal(undoPlan(x, { uid: 'e', status: 'pending' }, em, N).patch.status, 'cancelled'); assert.ok(undoPlan(x, { uid: 'e', status: 'ok' }, em, N).reason);
  assert.equal(undoPlan(y, { uid: 'e', status: 'pending' }, em, N).patch.status, 'cancelled'); assert.ok(undoPlan(y, { uid: 'e', status: 'ok' }, em, N).reason);
});
test('店铺员工的转货申请：没人接可以撤回，有人接不行', () => { const x = E('e', 'jobs/j', { op: 'create', data: { src: 'req', driverUid: '', status: 'open' } }); assert.equal(undoPlan(x, { src: 'req', driverUid: '', status: 'open' }, em, N).del, true); assert.match(undoPlan(x, { src: 'req', driverUid: 'd', status: 'taken' }, em, N).reason, /接单/); });
test('人事、账号、客户和撤回本身没有撤回', () => { for (const x of [E('m', 'customers/1', { op: 'update', ch: { name: ['a', 'b'] } }), { uid: 'm', action: 'setStaffHr', target: 'u', detail: {}, at: N }, { ...take, uid: 'm', detail: { ...take.detail, undo: true } }]) { const p = undoPlan(x, { name: 'b' }, of, N); assert.equal(p.path, undefined); assert.equal(p.reason, ''); } });
