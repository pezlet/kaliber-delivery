// 本人撤回自己的操作（v0.42）：判断一条操作记录能不能撤回、撤回要写什么。只有纯计算，不读写数据库，方便测试。
const UNDO_MS = 24 * 3600e3;
const canon = v => v === undefined || v === null ? 'null' : Array.isArray(v) ? '[' + v.map(canon).join() + ']'
  : typeof v === 'object' ? '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join() + '}' : JSON.stringify(v);
const NO = reason => ({ reason });
const CHANGED = '之后又有人改过，不能撤回', GONE = '这条资料已经不在了，不能撤回';

// x：audit 记录；cur：现在的资料（没有就是 null）；me：{ uid, office, driver, adder }（adder：可以录单的员工，只能撤回自己加的、还没分配的订单）
// 返回 { path, set | patch | del }（可以撤回）或 { reason }（不能撤回；reason 为空表示这类操作本来就没有撤回）
function undoPlan(x, cur, me, now) {
  if (!x || x.uid !== me.uid) return NO('只能撤回自己的操作');
  const d = x.detail || {}, path = undoPath(x);
  if (!path || d.undo) return NO('');
  if (now - x.at > UNDO_MS) return NO('超过 24 小时，不能撤回');
  const col = path.split('/')[0];
  if (['orders', 'jobs', 'fuelLogs', 'reports', 'vehicleLogs'].includes(col) && !me.office && !me.driver && !(col === 'jobs' && d.op === 'create') && !(col === 'orders' && d.op === 'create' && me.adder)) return NO('没有权限');
  if (x.action === 'submitDoc') return !cur ? NO(GONE) : cur.uid !== me.uid || cur.status !== 'pending' ? NO('已经处理过了，不能撤回') : { path, patch: { status: 'cancelled', decidedAt: now } };
  if (d.op === 'update') {
    const ch = d.ch || {}, keys = Object.keys(ch);
    if (!keys.length || !['orders', 'jobs', 'vehicleLogs'].includes(col)) return NO('');
    if (keys.some(k => !Array.isArray(ch[k]) || ch[k].length !== 2)) return NO('');
    if (!cur) return NO(GONE);
    if (keys.some(k => canon(cur[k]) !== canon(ch[k][1]))) return NO(CHANGED);
    if (!me.office && ![cur.driverUid || '', (ch.driverUid || [cur.driverUid])[0] || ''].includes(me.uid)) return NO('没有权限');
    return { path, patch: Object.fromEntries(keys.map(k => [k, ch[k][0]])) }; // null 表示原来没有这一项，写入时删除
  }
  if (d.op === 'create') {
    const data = d.data || {};
    if (!['orders', 'jobs', 'fuelLogs', 'reports', 'leaveReq'].includes(col)) return NO('');
    if (!cur) return NO(col === 'leaveReq' ? GONE : '已经删除或撤回了');
    if (col === 'leaveReq') return cur.uid !== me.uid || cur.status !== 'pending' ? NO('已经处理过了，不能撤回') : { path, patch: { status: 'cancelled' } };
    if (col === 'orders' && !me.office) { if (!me.adder) return NO('没有权限'); if (cur.driverUid || cur.driver || cur.status !== 'open') return NO('已经分配给司机，不能撤回'); }
    if (col === 'jobs' && cur.src === 'cal') return NO('');
    if (Object.keys(data).some(k => canon(cur[k]) !== canon(data[k]))) return NO(col === 'jobs' && cur.driverUid ? '已经有司机接单，不能撤回' : CHANGED);
    return { path, del: true };
  }
  if (d.op === 'delete') {
    if (col !== 'orders' || !me.office || !d.data) return NO('');
    return cur ? NO('已经恢复了') : { path, set: d.data };
  }
  return NO('');
}
// 只有这些资料可以撤回；人事、账号、工资、客户、车辆的修改要请负责人处理
function undoPath(x) {
  const t = String(x.target || '');
  if (x.action === 'submitDoc') return t && !t.includes('/') ? 'docReq/' + t : '';
  return ['order', 'data'].includes(x.action) && /^(orders|jobs|fuelLogs|reports|vehicleLogs|leaveReq)\/[^/]+$/.test(t) ? t : '';
}
module.exports = { undoPlan, undoPath, UNDO_MS };
