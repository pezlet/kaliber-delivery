// 配送管理系统 Cloud Functions（v0.14：服务端选车检查、敏感资料分离 priv/、审计日志 audit/、临时密码、备份检查）
// 管理员在页面上新增 / 修改司机和管理员账号（自行注册已关闭，账号只能从这里创建）。
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { setGlobalOptions } = require('firebase-functions/v2');
const admin = require('firebase-admin');

admin.initializeApp();
setGlobalOptions({ region: 'asia-northeast1', maxInstances: 2 });
const db = admin.firestore();
const DRIVER_DOMAIN = 'drivers.kaliber-delivery.app'; // 司机登录 ID 转成的内部邮箱后缀，不是真实邮箱
const STAFF_DOMAIN = 'staff.kaliber-delivery.app';    // 管理人员登录 ID 转成的内部邮箱后缀，不是真实邮箱

const okId = s => typeof s === 'string' && s.length > 0 && s.length <= 200 && !s.includes('/'); // 文件编号不能带 /
async function requireAdmin(req) {
  if (!req.auth) throw new HttpsError('unauthenticated', '请先登录');
  const me = await db.doc('users/' + req.auth.uid).get();
  if (!me.exists || me.get('role') !== 'admin' || me.get('active') !== true || me.get('mustChangePw') === true)
    throw new HttpsError('permission-denied', '只有管理员可以操作');
  return me;
}
const okLoginId = s => typeof s === 'string' && /^[a-z0-9][a-z0-9._-]{1,30}$/.test(s);
const okPin = s => typeof s === 'string' && /^\d{6}$/.test(s);
const okPw = s => typeof s === 'string' && s.length >= 6 && s.length <= 64;      // 本人设定的密码（6 位以上，可以是 6 位数字）
// 临时密码（v0.14）：至少 8 位，不能是重复字符或连续数字；留空则由服务器生成随机临时密码，7 天内必须本人改掉
const weakPw = s => /^(.)\1*$/.test(s) || '0123456789012345678'.includes(s) || '9876543210987654321'.includes(s) || /^(password|kaliber|halal)/i.test(s);
const okInitPw = s => typeof s === 'string' && s.length >= 8 && s.length <= 64 && !weakPw(s);
const TEMP_PW_DAYS = 7;
function randomPw() { const c = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789', b = require('crypto').randomBytes(10); let o = ''; for (const x of b) o += c[x % c.length]; return o; }
// v0.29 统一初始密码：由总管理员在页面上设定，存在 settings/account（只有总管理员能读），不写在代码里。没有设定时仍然生成随机临时密码。
async function unifiedPw() { const s = await db.doc('settings/account').get(); return (s.exists && s.get('initPw')) || ''; }
// 审计日志（v0.14）：关键操作写入 audit/，只有总管理员能看，谁都不能改
// detail 里的 undefined 要先去掉，否则 Firestore 会拒绝写入，这条日志就丢了
async function audit(uid, action, target, detail) {
  try { await db.collection('audit').add({ at: Date.now(), uid: uid || '', action, target: target || '', detail: JSON.parse(JSON.stringify(detail || {})) }); } catch (e) { console.error('audit failed', action, e.message); }
}
// 驾照等级（和页面上的 LIC 一样）
const LIC_LV = { futsu: 1, jun5: 2, jun: 3, chu8: 4, chu: 5, oogata: 6 };
// v0.35 兼任：司机账号可以同时有管理人员的权限（users.mgr，只有总管理员能设定）
const isOfficeUser = me => ['admin', 'manager'].includes(me.get('role')) || (me.get('role') === 'driver' && me.get('mgr') === true);
const okLang = s => ['ja', 'en', 'tr', 'uz', 'zh'].includes(s);

// 新建账号：司机用登录 ID + 6 位 PIN；管理人员用登录 ID + 初始密码（由总管理员设定，第一次登录后本人改成 6 位以上的新密码）；
// 总管理员用邮箱（创建后发重设密码链接，由本人设密码）
const isPwRole = r => ['manager', 'hr', 'employee'].includes(r);
exports.createUser = onCall(async req => {
  const me = await requireAdmin(req);
  const { role, name, loginId, pin, password, email, lang, dept, hireDate } = req.data || {};
  if (!['driver', 'manager', 'hr', 'admin', 'employee'].includes(role)) throw new HttpsError('invalid-argument', 'role 错误');
  if (!name || String(name).length > 40) throw new HttpsError('invalid-argument', '请填写姓名');
  let user, initial = '', out = {};
  try {
    if (role === 'driver') {
      if (!okLoginId(loginId)) throw new HttpsError('invalid-argument', '登录 ID 只能用小写英文、数字、. _ -（2〜31 位）');
      if (pin === '' || pin == null) { // 留空＝统一初始密码，第一次登录必须改
        initial = await unifiedPw(); if (!okPin(initial)) throw new HttpsError('failed-precondition', '请填写 6 位数字 PIN，或先把统一初始密码设成 6 位数字');
        out.unified = true;
      } else if (!okPin(pin)) throw new HttpsError('invalid-argument', 'PIN 必须是 6 位数字');
      user = await admin.auth().createUser({ email: `${loginId}@${DRIVER_DOMAIN}`, password: initial || pin, displayName: name });
    } else if (isPwRole(role)) { // 管理人员、HR、员工（店铺・仓库・办公室）用登录 ID + 密码
      if (!okLoginId(loginId)) throw new HttpsError('invalid-argument', '登录 ID 只能用小写英文、数字、. _ -（2〜31 位）');
      if (password === '' || password == null) { initial = await unifiedPw(); if (initial) out.unified = true; else out.tempPw = initial = randomPw(); }
      else if (!okInitPw(password)) throw new HttpsError('invalid-argument', '临时密码至少 8 位，不能用 00000000、12345678 这类简单密码；留空会自动生成');
      user = await admin.auth().createUser({ email: `${loginId}@${STAFF_DOMAIN}`, password: initial || password, displayName: name });
    } else {
      if (!email) throw new HttpsError('invalid-argument', '请填写邮箱');
      user = await admin.auth().createUser({ email, displayName: name });
      out.resetLink = await admin.auth().generatePasswordResetLink(email);
    }
  } catch (e) {
    if (e instanceof HttpsError) throw e;
    if (e.code === 'auth/email-already-exists') throw new HttpsError('already-exists', '这个登录 ID / 邮箱已经存在');
    throw new HttpsError('internal', e.message);
  }
  await db.doc('users/' + user.uid).set({
    role, name: String(name), loginId: role !== 'admin' ? loginId : '', email: role === 'admin' ? email : '',
    lang: okLang(lang) ? lang : (role === 'driver' ? 'ja' : 'zh'), active: true,
    ...(isPwRole(role) || out.unified ? { mustChangePw: true, pwSetAt: Date.now() } : {}),
    ...(role === 'employee' ? { dept: ['store', 'asaka', 'office', 'driver'].includes(dept) ? dept : '' } : {}),
    createdAt: Date.now(), createdBy: me.id
  });
  if (role === 'employee' && /^\d{4}-\d{2}-\d{2}$/.test(hireDate || '')) await db.doc('priv/' + user.uid).set({ hireDate }, { merge: true });
  await audit(me.id, 'createUser', user.uid, { role, name: String(name), loginId: loginId || '', tempPw: !!out.tempPw, unified: !!out.unified });
  return { uid: user.uid, ...out };
});

// v0.27 记录每次带薪调整的日期和增减，旧的付与到期时才能算对剩余天数
async function logLeaveAdj(uid, priv) {
  const p = await db.doc('priv/' + uid).get(), delta = priv.leaveAdj - ((p.exists && Number(p.get('leaveAdj'))) || 0);
  if (!delta) return;
  const date = jstDate(Date.now()), log = ((p.exists && p.get('leaveAdjLog')) || []).map(x => ({ ...x })), last = log[log.length - 1];
  if (last && last.date === date) last.days += delta; else log.push({ date, days: delta });
  priv.leaveAdjLog = log.filter(x => x.days);
}
// 修改账号：改名、语言、停用 / 启用、重设司机 PIN
exports.updateUser = onCall(async req => {
  const me = await requireAdmin(req);
  const { uid, name, lang, active, pin, password, unified, vehTypes, lic, hr, role, mgr, ordExp, mapView, jobView, ordAdd } = req.data || {};
  if (!okId(uid)) throw new HttpsError('invalid-argument', '缺少 uid');
  if (uid === me.id && active === false) throw new HttpsError('failed-precondition', '不能停用自己的账号');
  const ref = db.doc('users/' + uid), snap = await ref.get();
  if (!snap.exists) throw new HttpsError('not-found', '账号不存在');
  const patch = {}, authPatch = {}, priv = {}, out = { ok: true };
  if (name) { patch.name = String(name); authPatch.displayName = String(name); }
  if (lang && okLang(lang)) patch.lang = lang;
  if (typeof active === 'boolean') { patch.active = active; authPatch.disabled = !active; }
  if (role !== undefined && role !== snap.get('role')) { // v0.32 管理人员 ↔ HR（其他角色的登录方式不同，不能直接换）
    if (!['manager', 'hr'].includes(role) || !['manager', 'hr'].includes(snap.get('role'))) throw new HttpsError('invalid-argument', '只能在管理人员和 HR 之间切换');
    patch.role = role;
    // 以前加在账号上的审批人设定一起取消：HR 本来就能审批，改回管理人员后不应该还留着人事权限
    const h = await db.doc('settings/hr').get(), ap = (h.exists && h.get('approvers')) || [];
    if (ap.includes(uid)) await db.doc('settings/hr').set({ approvers: ap.filter(x => x !== uid), updatedAt: Date.now(), updatedBy: me.id }, { merge: true });
  }
  if (mgr !== undefined) { // v0.35 司机兼管理人员
    if (snap.get('role') !== 'driver' || typeof mgr !== 'boolean') throw new HttpsError('invalid-argument', '只能给司机账号加管理人员权限');
    patch.mgr = mgr;
  }
  if (ordExp !== undefined) { // v0.37 普通员工可以下载订单表（其他功能不变，还是只读）
    if (snap.get('role') !== 'employee' || typeof ordExp !== 'boolean') throw new HttpsError('invalid-argument', '只能给普通员工设定下载订单表');
    patch.ordExp = ordExp;
  }
  if (mapView !== undefined) { // v0.46 普通员工可以看配送地图和司机位置（只读）
    if (snap.get('role') !== 'employee' || typeof mapView !== 'boolean') throw new HttpsError('invalid-argument', '只能给普通员工设定查看配送地图');
    patch.mapView = mapView;
  }
  if (jobView !== undefined) { // v0.54 普通员工可以看仓库取货日程和是否完成（只读）
    if (snap.get('role') !== 'employee' || typeof jobView !== 'boolean') throw new HttpsError('invalid-argument', '只能给普通员工设定查看取货日程');
    patch.jobView = jobView;
  }
  if (ordAdd !== undefined) { // v0.55 普通员工可以加入订单（不能分配、修改）
    if (snap.get('role') !== 'employee' || typeof ordAdd !== 'boolean') throw new HttpsError('invalid-argument', '只能给普通员工设定录单');
    patch.ordAdd = ordAdd;
  }
  if (pin !== undefined) {
    if (snap.get('role') !== 'driver') throw new HttpsError('invalid-argument', '只能重设司机的 PIN');
    if (!okPin(pin)) throw new HttpsError('invalid-argument', 'PIN 必须是 6 位数字');
    authPatch.password = pin;
    if (snap.get('mustChangePw') === true) patch.pwSetAt = Date.now(); // 还没改初始 PIN 的司机：重设后重新算 7 天，否则过期后重设也改不了
  }
  if (password !== undefined) {
    if (!isPwRole(snap.get('role'))) throw new HttpsError('invalid-argument', '只能在这里重设管理人员和员工的密码');
    if (password === '') out.tempPw = randomPw();
    else if (!okInitPw(password)) throw new HttpsError('invalid-argument', '临时密码至少 8 位，不能用 00000000、12345678 这类简单密码；留空会自动生成');
    authPatch.password = out.tempPw || password;
    patch.mustChangePw = true; patch.pwSetAt = Date.now(); // 重设后本人 7 天内登录并改密码
  }
  if (unified === true) { // v0.29 改成统一初始密码：只限本人还没有登录改过密码的账号
    if (!isPwRole(snap.get('role')) || snap.get('mustChangePw') !== true || snap.get('pwChangedAt'))
      throw new HttpsError('failed-precondition', '本人已经改过密码的账号，不能改回统一初始密码');
    const p = await unifiedPw(); if (!p) throw new HttpsError('failed-precondition', '还没有设定统一初始密码');
    authPatch.password = p; patch.mustChangePw = true; patch.pwSetAt = Date.now(); out.unified = true;
  }
  if (vehTypes !== undefined) { // 司机可以开的车型（空数组＝全部都能开）
    if (snap.get('role') !== 'driver') throw new HttpsError('invalid-argument', '只能给司机设置车型');
    if (!Array.isArray(vehTypes) || vehTypes.length > 10 || !vehTypes.every(t => typeof t === 'string' && t.length > 0 && t.length <= 20))
      throw new HttpsError('invalid-argument', '车型格式不对');
    patch.vehTypes = vehTypes;
  }
  if (lic !== undefined) { // 司机驾照：种类、只限 AT、到期日
    if (snap.get('role') !== 'driver') throw new HttpsError('invalid-argument', '只能给司机登记驾照');
    if (!lic || typeof lic !== 'object' || !['', 'futsu', 'jun5', 'jun', 'chu8', 'chu', 'oogata'].includes(lic.cls) || typeof lic.at !== 'boolean'
      || !(lic.exp === '' || /^\d{4}-\d{2}-\d{2}$/.test(lic.exp))) throw new HttpsError('invalid-argument', '驾照资料格式不对');
    priv.lic = { cls: lic.cls, at: lic.at, exp: lic.exp };
  }
  if (hr !== undefined) { // 考勤用：所属、入职日期、带薪 / 调休调整天数
    if (!hr || typeof hr !== 'object') throw new HttpsError('invalid-argument', '格式不对');
    if (hr.dept !== undefined) { if (!['', 'store', 'asaka', 'office', 'driver'].includes(hr.dept)) throw new HttpsError('invalid-argument', '所属不对'); patch.dept = hr.dept; }
    if (hr.hireDate !== undefined) { if (!(hr.hireDate === '' || /^\d{4}-\d{2}-\d{2}$/.test(hr.hireDate))) throw new HttpsError('invalid-argument', '入职日期格式不对'); priv.hireDate = hr.hireDate; }
    for (const k of ['leaveAdj', 'compAdj']) if (hr[k] !== undefined) { const n = Number(hr[k]); if (!isFinite(n) || Math.abs(n) > 60) throw new HttpsError('invalid-argument', '调整天数不对'); priv[k] = Math.round(n * 2) / 2; }
    if (priv.leaveAdj !== undefined) await logLeaveAdj(uid, priv);
  }
  if (Object.keys(authPatch).length) await admin.auth().updateUser(uid, authPatch);
  if (authPatch.disabled || authPatch.password) await admin.auth().revokeRefreshTokens(uid);
  if (Object.keys(patch).length || Object.keys(priv).length) await ref.update({ ...patch, updatedAt: Date.now(), updatedBy: me.id });
  if (Object.keys(priv).length) await db.doc('priv/' + uid).set({ ...priv, updatedAt: Date.now(), updatedBy: me.id }, { merge: true });
  const d = { ...patch, ...priv }; if (d.lic) d.lic = 'changed'; if (authPatch.password) d.password = out.unified ? 'unified' : out.tempPw ? 'random-temp' : 'temp';
  await audit(me.id, 'updateUser', uid, d);
  return out;
});

// 设定统一初始密码（v0.29，只有总管理员）。只影响以后新建的账号；日志里不记密码
exports.setInitPw = onCall(async req => {
  const me = await requireAdmin(req);
  if (me.get('mustChangePw') === true) throw new HttpsError('permission-denied', '账号不能使用');
  const { password } = req.data || {};
  if (!okPw(password)) throw new HttpsError('invalid-argument', '初始密码至少 6 位');
  await db.doc('settings/account').set({ initPw: password, updatedAt: Date.now(), updatedBy: me.id }, { merge: true });
  await audit(me.id, 'setInitPw', 'settings/account', {});
  return { ok: true };
});

// 审批人设置（v0.14，v0.15 起管理人员也可以，例如 HR）：主审批人＋代理人，只有总管理员能设置
exports.setApprovers = onCall(async req => {
  const me = await requireAdmin(req);
  const { approvers } = req.data || {};
  if (!Array.isArray(approvers) || approvers.length < 1 || approvers.length > 5) throw new HttpsError('invalid-argument', '至少要有 1 个审批人');
  for (const id of approvers) { const u = await db.doc('users/' + id).get();
    if (!u.exists || !['admin', 'manager'].includes(u.get('role')) || u.get('active') !== true) throw new HttpsError('invalid-argument', '审批人只能是在职的总管理员或管理人员'); }
  await db.doc('settings/hr').set({ approvers, updatedAt: Date.now(), updatedBy: me.id }, { merge: true });
  await audit(me.id, 'setApprovers', 'settings/hr', { approvers });
  return { ok: true };
});

// 司机出发选车（v0.14）：在服务器检查车辆是否启用、车型限制、驾照（到期、种类、只限 AT），以及同一辆车今天是否有别人还没结束配送
exports.startVehicle = onCall(async req => {
  const me = await activeMe(req), uid = req.auth.uid;
  if (me.get('role') !== 'driver') throw new HttpsError('permission-denied', '只有司机可以选车');
  const { vehicle, km, force, askPrev, prev } = req.data || {};
  if (typeof vehicle !== 'string' || !vehicle || vehicle.length > 40) throw new HttpsError('invalid-argument', '请选择车辆');
  if (!Number.isInteger(km) || km < 0 || km > 9999999) throw new HttpsError('invalid-argument', '请填写出发时里程表上的数字（km）');
  const vs = await db.collection('vehicles').where('name', '==', vehicle).limit(1).get();
  if (vs.empty) throw new HttpsError('not-found', '找不到这辆车');
  const v = vs.docs[0].data();
  if (v.active === false) throw new HttpsError('failed-precondition', '这辆车已停用，不能选择');
  if (v.licReq === 'forklift') throw new HttpsError('failed-precondition', '叉车不能作为配送车选择');
  const types = me.get('vehTypes') || [];
  if (types.length && !types.includes(v.type)) throw new HttpsError('permission-denied', '你不能开这类车（车型限制），请联系管理员');
  const p = await db.doc('priv/' + uid).get(), lic = (p.exists && p.get('lic')) || me.get('lic') || null;
  const today = jstDate(Date.now());
  if (lic && lic.cls) {
    if (lic.exp && lic.exp < today) throw new HttpsError('failed-precondition', '驾照已过期，不能开车。请把新驾照交给管理员。');
    if (v.licReq && (LIC_LV[lic.cls] || 0) < (LIC_LV[v.licReq] || 0)) throw new HttpsError('permission-denied', '你的驾照不能开这辆车');
    if (lic.at && v.trans === 'MT') throw new HttpsError('permission-denied', '你的驾照只限 AT，不能开手动挡车');
  }
  // v0.53 本人上次开这辆车没填回程里程（最近 30 天）：先请本人补填，确实不知道时可以选原因跳过，每条只问一次。旧页面没有 askPrev，照旧
  if (askPrev === true || prev) {
    const from = jstDate(Date.now() - 30 * 864e5);
    const open = (await db.collection('vehicleLogs').where('vehicle', '==', vehicle).where('endKm', '==', null).get()).docs
      .filter(d => d.get('driverUid') === uid && d.get('date') < today && d.get('date') >= from && !d.get('endAsked')).sort((a, b) => a.get('date') < b.get('date') ? -1 : 1);
    if (prev) {
      const d = open.find(x => x.id === prev.id); if (!d) throw new HttpsError('failed-precondition', '这条记录已经填过了，请再选一次车');
      const s = d.get('startKm');
      if (prev.km !== undefined) {
        if (!Number.isInteger(prev.km) || prev.km > 9999999 || prev.km < s) throw new HttpsError('invalid-argument', '回程里程不能比出发里程小');
        if (km >= s && prev.km > km) throw new HttpsError('invalid-argument', '上次的回程里程不能比今天的出发里程大');
        await d.ref.update({ endKm: prev.km, endAt: Date.now() });
      } else {
        if (typeof prev.why !== 'string' || !prev.why || prev.why.length > 40) throw new HttpsError('invalid-argument', '请选择原因');
        await d.ref.update({ noEnd: prev.why, endAsked: true });
      }
      await audit(uid, 'endKmLate', d.id, prev.km !== undefined ? { km: prev.km } : { why: prev.why });
      open.splice(open.indexOf(d), 1);
    }
    if (open.length) return { ok: false, prev: { id: open[0].id, date: open[0].get('date'), startKm: open[0].get('startKm') } };
  }
  const busy = (await db.collection('vehicleLogs').where('date', '==', today).where('vehicle', '==', vehicle).get()).docs
    .map(d => d.data()).filter(l => l.driverUid !== uid && (l.endKm === null || l.endKm === undefined));
  if (busy.length && force !== true) return { ok: false, confirm: `这辆车今天已由 ${busy.map(b => b.driver).join('、')} 使用，还没有结束配送。确定也要选这辆车吗？` };
  const id = `${today}_${uid}_${vehicle}`, ref = db.doc('vehicleLogs/' + id), now = Date.now();
  const res = await db.runTransaction(async tx => {
    const s = await tx.get(ref);
    if (!s.exists) { tx.set(ref, { date: today, vehicle, driver: me.get('name'), driverUid: uid, startKm: km, startAt: now, endKm: null, endAt: 0, ...(busy.length ? { conflict: busy.map(b => b.driverUid) } : {}) }); return 'new'; }
    if (s.get('endKm') === null || s.get('endKm') === undefined) { tx.update(ref, { startKm: km }); return 'update'; }
    return 'done';
  });
  await audit(uid, 'startVehicle', id, { km, res, ...(busy.length ? { conflictWith: busy.map(b => b.driver) } : {}) });
  return { ok: true, id };
});


// ---------- v0.49 按路况排路线（Google Routes API） ----------
// 只有司机本人点按钮时才向 Google 查询。每天全公司最多 150 次：31 天 × 150 = 4,650，不超过每月 5,000 次的免费额度。
const ROUTE_DAY_MAX = 150, ROUTE_WAY_MAX = 25;
const okPt = p => p && typeof p.lat === 'number' && typeof p.lng === 'number' && p.lat > 20 && p.lat < 46 && p.lng > 122 && p.lng < 154; // 日本范围内
let routeFetch = async body => {
  const { GoogleAuth } = require('google-auth-library');
  const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] });
  const token = await auth.getAccessToken(), project = await auth.getProjectId();
  const r = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', { method: 'POST', signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, 'X-Goog-User-Project': project,
      'X-Goog-FieldMask': 'routes.duration,routes.distanceMeters,routes.optimizedIntermediateWaypointIndex' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error('routes ' + r.status + ' ' + (await r.text()).slice(0, 300));
  return r.json();
};
if (process.env.FIRESTORE_EMULATOR_HOST) exports._setRouteFetch = f => { routeFetch = f; }; // 只给本地测试用
// 没有指定终点时，以离出发点最远的一站作为最后一站
async function bestLeg(from, stops, end, depart) {
  let mid = stops.slice(), last = null;
  if (!end) { last = mid.reduce((a, b) => distM(from, b) > distM(from, a) ? b : a); mid = mid.filter(x => x !== last); }
  const wp = p => ({ location: { latLng: { latitude: p.lat, longitude: p.lng } } });
  const j = await routeFetch({ origin: wp(from), destination: wp(end || last), intermediates: mid.map(wp), travelMode: 'DRIVE', routingPreference: 'TRAFFIC_AWARE',
    ...(mid.length > 1 ? { optimizeWaypointOrder: true } : {}), ...(depart ? { departureTime: depart } : {}), languageCode: 'ja', regionCode: 'JP' });
  const r = j.routes && j.routes[0]; if (!r) throw new Error('no route');
  const ix = r.optimizedIntermediateWaypointIndex || [];
  const ok = mid.length > 1 && ix.length === mid.length && new Set(ix).size === mid.length && ix.every(i => mid[i]);
  if (mid.length > 1 && !ok) throw new Error('bad order');
  return { order: (ok ? ix.map(i => mid[i]) : mid).concat(last ? [last] : []), sec: parseInt(r.duration, 10) || 0, m: r.distanceMeters || 0 };
}
exports.planRoute = onCall(async req => {
  const me = await activeMe(req), uid = req.auth.uid;
  if (me.get('role') !== 'driver') throw new HttpsError('permission-denied', '只有司机可以排路线');
  const { date, origin, end } = req.data || {}, now = Date.now(), today = jstDate(now);
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date < today || date > jstDate(now + 14 * 86400e3)) throw new HttpsError('invalid-argument', '日期不正确');
  if (!okPt(origin) || (end && !okPt(end))) throw new HttpsError('invalid-argument', '位置不正确');
  // 订单和地址都由服务器自己读，不用页面传来的内容
  const os = (await db.collection('orders').where('date', '==', date).where('driverUid', '==', uid).get()).docs.map(d => d.data()).filter(o => o.status !== 'done');
  const cs = {}; for (const c of new Set(os.map(o => o.code).filter(okId))) { const d = await db.doc('customers/' + c).get(); if (d.exists) cs[c] = d.data(); }
  const stops = {}; let noLoc = 0;
  for (const o of os) {
    const i = +o.addrIdx || 0, c = cs[o.code], a = c && (i ? (c.addrs || [])[i - 1] : c), key = o.code + (i ? '-' + i : '');
    if (!okPt(a)) { noLoc++; continue; }
    stops[key] = { key, lat: a.lat, lng: a.lng, pr: !!(o.priority || (stops[key] && stops[key].pr)) };
  }
  const all = Object.values(stops), pr = all.filter(x => x.pr), rest = all.filter(x => !x.pr);
  if (!all.length) throw new HttpsError('failed-precondition', '没有可以排路线的订单');
  if (pr.length > ROUTE_WAY_MAX || rest.length > ROUTE_WAY_MAX) throw new HttpsError('failed-precondition', '站数太多，不能按路况排');
  const need = (pr.length ? 1 : 0) + (rest.length ? 1 : 0), ref = db.doc('usage/routes_' + today);
  await db.runTransaction(async tx => {
    const s = await tx.get(ref), n = (s.exists && s.get('n')) || 0, by = (s.exists && s.get('by')) || {}, mine = by[uid] || 0;
    if (n + need > ROUTE_DAY_MAX) throw new HttpsError('resource-exhausted', '今天按路况排路线的次数用完了');
    if (now - mine < 10000) throw new HttpsError('resource-exhausted', '请等 10 秒再排');
    tx.set(ref, { n: n + need, by: { ...by, [uid]: now }, at: now });
  });
  try {
    const depart = date > today ? new Date(date + 'T09:00:00+09:00').toISOString() : null; // 以后几天的单按上午 9 点出发算
    let cur = origin, order = [], sec = 0, m = 0;
    if (pr.length) { const r = await bestLeg(cur, pr, rest.length ? null : end, depart); order = r.order; sec = r.sec; m = r.m; cur = order[order.length - 1]; }
    if (rest.length) { const r = await bestLeg(cur, rest, end, depart); order = order.concat(r.order); sec += r.sec; m += r.m; }
    return { order: order.map(x => x.key), min: Math.round(sec / 60), km: Math.round(m / 100) / 10, noLoc, at: now };
  } catch (e) { console.error('planRoute failed', e.message); throw new HttpsError('unavailable', '暂时取不到路况'); }
});

// ---------- v0.11 考勤（打卡、请假、调休） ----------
// 打卡时间一律用服务器时间（日本时间），本人改不了；修改必须通过「打卡修改申请」由审批人批准，并留下记录。
const SITES = [{ id: 'H', name: 'HALAL★TOKYO', lat: 35.7189, lng: 139.7239 }, { id: 'W', name: 'ASAKA', lat: 35.8123, lng: 139.6062 }, { id: 'Z', name: '雑司が谷', lat: 35.7221, lng: 139.72285 }];
const SITE_R = 300; // 只能在上面的打卡点 300 m 以内打卡（GPS 误差最多再放宽 50 m）
const jstDate = t => new Date(t + 9 * 3600e3).toISOString().slice(0, 10);
const distM = (a, b) => { const R = 6371e3, r = x => x * Math.PI / 180, dLa = r(b.lat - a.lat), dLo = r(b.lng - a.lng);
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLo / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };
function checkLoc(loc) {
  if (!loc || typeof loc.lat !== 'number' || typeof loc.lng !== 'number' || !isFinite(loc.lat) || !isFinite(loc.lng)) return { site: '', ok: false, none: true };
  const acc = Math.min(Math.max(Number(loc.acc) || 0, 0), 5000);
  let best = null; for (const s of SITES) { const d = distM(loc, s); if (!best || d < best.d) best = { s, d }; }
  return { lat: +loc.lat.toFixed(5), lng: +loc.lng.toFixed(5), acc: Math.round(acc), site: best.s.id, dist: Math.round(best.d), ok: best.d <= SITE_R + Math.min(acc, 50) };
}
async function activeMe(req) {
  if (!req.auth) throw new HttpsError('unauthenticated', '请先登录');
  const me = await db.doc('users/' + req.auth.uid).get();
  if (!me.exists || me.get('active') !== true || me.get('mustChangePw') === true) throw new HttpsError('permission-denied', '账号没有权限');
  return me;
}
exports.punch = onCall({ maxInstances: 20 }, async req => { // 上班高峰：最多 20 人同时打卡
  const me = await activeMe(req), uid = req.auth.uid, now = Date.now();
  const { type, loc } = req.data || {};
  if (!['in', 'out', 'bs', 'be'].includes(type)) throw new HttpsError('invalid-argument', '打卡类型不对');
  const L = checkLoc(loc);
  if (L.none) throw new HttpsError('failed-precondition', '没有取得位置，请允许本网站使用位置信息后再打卡');
  if (!L.ok && L.acc > 100) throw new HttpsError('failed-precondition', `定位误差太大（约 ${L.acc} 米），无法确认位置。iPhone 请到「设置 → 隐私与安全性 → 定位服务」找到浏览器，打开「精确位置」后再打卡`);
  if (!L.ok) throw new HttpsError('failed-precondition', `不在 HALAL★TOKYO、ASAKA 仓库或雑司が谷 300 米范围内，不能打卡（离 ${SITES.find(s => s.id === L.site).name} 约 ${L.dist} 米）`);
  let date = jstDate(now), ref = db.doc(`att/${date}_${uid}`);
  if (type !== 'in') { // 跨夜：今天还没上班、昨天上了班没下班（20 小时内）→ 记到昨天
    const t = await ref.get();
    if (!t.exists) { const y = jstDate(now - 864e5), yr = db.doc(`att/${y}_${uid}`), ys = await yr.get();
      if (ys.exists && ys.get('in') && !ys.get('out') && now - ys.get('in') < 20 * 3600e3) { date = y; ref = yr; } }
  }
  const out = await db.runTransaction(async tx => {
    const s = await tx.get(ref), d = s.exists ? s.data() : null, br = (d && d.breaks) || [], open = br.length && !br[br.length - 1].e;
    let patch;
    if (type === 'in') { if (d && d.in) throw new HttpsError('failed-precondition', '今天已经打过上班卡了');
      patch = { uid, name: me.get('name'), role: me.get('role'), dept: me.get('dept') || '', date, in: now, inLoc: L, breaks: [], out: null, outLoc: null }; }
    else { if (!d || !d.in) throw new HttpsError('failed-precondition', '还没有打上班卡'); if (d.out) throw new HttpsError('failed-precondition', '已经打过下班卡了');
      if (type === 'bs') { if (open) throw new HttpsError('failed-precondition', '已经在休息中'); patch = { breaks: [...br, { s: now, e: null }] }; }
      else if (type === 'be') { if (!open) throw new HttpsError('failed-precondition', '还没有开始休息'); br[br.length - 1] = { s: br[br.length - 1].s, e: now }; patch = { breaks: br }; }
      else { if (open) br[br.length - 1] = { s: br[br.length - 1].s, e: now }; patch = { breaks: br, out: now, outLoc: L }; } }
    tx.set(ref, { ...patch, updatedAt: now }, { merge: true });
    const st = type === 'in' || type === 'be' ? 'in' : type === 'bs' ? 'break' : 'out';
    tx.set(db.doc('presence/' + uid), { name: me.get('name'), role: me.get('role'), dept: me.get('dept') || '', date, status: st, since: now, in: type === 'in' ? now : (d && d.in) || now }, { merge: true });
    return { date, status: st, at: now, loc: L };
  });
  return out;
});
// 审批请假 / 调休 / 打卡修改：只有 settings/hr.approvers 里的人（Fatih）能批准
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/, TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const jstTs = (date, hm) => Date.parse(`${date}T${hm}:00+09:00`);
// 请假天数：和页面一样，多天的不算星期日；半天 0.5 天
function leaveDays(r) {
  if (['paidAm', 'paidPm'].includes(r.type)) return 0.5;
  if (['holidayWork', 'fix'].includes(r.type) || !r.to || r.to === r.from) return 1;
  let n = 0; for (let t = Date.parse(r.from + 'T00:00:00Z'), e = Date.parse(r.to + 'T00:00:00Z'), i = 0; t <= e && i < 100; t += 864e5, i++) if (new Date(t).getUTCDay() !== 0) n++;
  return n;
}
exports.decideReq = onCall(async req => {
  const me = await activeMe(req);
  const hr = await db.doc('settings/hr').get(); // v0.32 HR 账号都能审批
  if (me.get('role') !== 'hr' && !(hr.exists && (hr.get('approvers') || []).includes(req.auth.uid))) throw new HttpsError('permission-denied', '只有审批人可以批准');
  const { id, ok, comment } = req.data || {};
  if (!okId(id) || typeof ok !== 'boolean') throw new HttpsError('invalid-argument', '参数不对');
  const ref = db.doc('leaveReq/' + id), s = await ref.get();
  if (!s.exists) throw new HttpsError('not-found', '申请不存在');
  const r = s.data(); if (r.status !== 'pending') throw new HttpsError('failed-precondition', '这个申请已经处理过了');
  const now = Date.now(), batch = db.batch();
  if (ok && !DATE_RE.test(r.from)) throw new HttpsError('invalid-argument', '日期格式不对');
  const days = ok ? leaveDays(r) : null; // v0.43 天数由服务器再算一次，不用申请里写的
  if (ok && !(days >= 0.5 && days <= 60)) throw new HttpsError('invalid-argument', '申请的天数不对');
  if (ok && r.type !== 'fix') { // v0.43 同一天不能批准两次（上午半天＋下午半天可以）
    const half = t => t === 'paidAm' || t === 'paidPm', grp = t => t === 'holidayWork' ? 'h' : 'l', end = r.to || r.from;
    const old = (await db.collection('leaveReq').where('uid', '==', r.uid).get()).docs.map(d => d.data());
    if (old.some(o => o.status === 'ok' && o.type !== 'fix' && grp(o.type) === grp(r.type) && o.from <= end && (o.to || o.from) >= r.from && !(half(o.type) && half(r.type) && o.type !== r.type)))
      throw new HttpsError('failed-precondition', '这段日期已经有批准的申请，不能重复批准');
  }
  // lastUpdateTime 不一致就不写：两个审批人同时按时，只有第一个有效
  batch.update(ref, { ...(ok ? { days } : {}), status: ok ? 'ok' : 'ng', decidedBy: me.get('name'), decidedUid: req.auth.uid, decidedAt: now, comment: String(comment || '').slice(0, 200) }, { lastUpdateTime: s.updateTime });
  if (ok && r.type === 'fix') { // 打卡修改：改考勤记录，保留修改前后的记录
    if (!DATE_RE.test(r.from) || !TIME_RE.test(r.fixIn || '') || !(r.fixOut === '' || TIME_RE.test(r.fixOut))) throw new HttpsError('invalid-argument', '修改内容格式不对');
    const ar = db.doc(`att/${r.from}_${r.uid}`), a = await ar.get(), inT = jstTs(r.from, r.fixIn);
    let outT = r.fixOut ? jstTs(r.from, r.fixOut) : null; if (outT !== null && outT <= inT) outT += 864e5; // 跨夜
    const brk = Number(r.fixBreak) >= 0 && Number(r.fixBreak) <= 300 ? Number(r.fixBreak) : null;
    const prev = a.exists ? { in: a.get('in') || null, out: a.get('out') || null, breaks: a.get('breaks') || [] } : null;
    const u = await db.doc('users/' + r.uid).get();
    batch.set(ar, { uid: r.uid, name: r.name, role: u.get('role') || '', dept: u.get('dept') || '', date: r.from, in: inT, out: outT,
      ...(brk !== null ? { breaks: brk ? [{ s: inT, e: inT + brk * 60e3, fixed: true }] : [] } : (a.exists ? {} : { breaks: [] })),
      edited: true, editLog: admin.firestore.FieldValue.arrayUnion({ at: now, by: me.get('name'), reqId: id, prev }), updatedAt: now }, { merge: true });
  }
  if (ok && ['paid', 'paidAm', 'paidPm', 'comp', 'special', 'unpaid'].includes(r.type)) { // 休假日给所有人看「今天谁休息」（不含理由）
    const k = { paid: '休假', paidAm: '上午休', paidPm: '下午休', comp: '调休', special: '休假', unpaid: '休假' }[r.type];
    for (let t = Date.parse(r.from + 'T00:00:00Z'), e = Date.parse((r.to || r.from) + 'T00:00:00Z'), n = 0; t <= e && n < 60; t += 864e5, n++) {
      const d = new Date(t).toISOString().slice(0, 10); batch.set(db.doc(`offDays/${d}_${r.uid}`), { uid: r.uid, name: r.name, date: d, kind: k, reqId: id });
    }
  }
  try { await batch.commit(); } catch (e) { if (e.code === 9) throw new HttpsError('failed-precondition', '这个申请已经处理过了'); throw e; }
  await audit(req.auth.uid, 'decideReq', id, { ok, type: r.type, applicant: r.uid });
  return { ok: true };
});

// 本人修改密码（管理人员第一次登录时必须改掉初始密码）
exports.changeMyPassword = onCall(async req => {
  if (!req.auth) throw new HttpsError('unauthenticated', '请先登录');
  const ref = db.doc('users/' + req.auth.uid), snap = await ref.get();
  if (!snap.exists || snap.get('active') !== true) throw new HttpsError('permission-denied', '账号已停用');
  const isDrv = snap.get('role') === 'driver'; // v0.19：司机第一次登录也自己改 PIN（必须 6 位数字）
  const { password } = req.data || {};
  if (snap.get('mustChangePw') === true && Date.now() - (snap.get('pwSetAt') || 0) > TEMP_PW_DAYS * 864e5)
    throw new HttpsError('failed-precondition', '临时密码已过期（7 天），请联系总管理员重新设定');
  if (!okPw(password)) throw new HttpsError('invalid-argument', '新密码至少 6 位');
  if (isDrv && !/^\d{6}$/.test(password)) throw new HttpsError('invalid-argument', '司机的新 PIN 必须是 6 位数字');
  if (password === '000000') throw new HttpsError('invalid-argument', '这个密码太容易被猜到，请换一个');
  if (/^(.)\1*$/.test(password)) throw new HttpsError('invalid-argument', '密码不能全是同一个字符');
  if (/^(0123456|123456|1234567|12345678|654321)$/.test(password)) throw new HttpsError('invalid-argument', '这个密码太容易被猜到，请换一个');
  if (password === await unifiedPw()) throw new HttpsError('invalid-argument', '新密码不能和初始密码一样');
  await admin.auth().updateUser(req.auth.uid, { password });
  await ref.update({ mustChangePw: false, pwChangedAt: Date.now() });
  await audit(req.auth.uid, 'changeMyPassword', req.auth.uid, {});
  return { ok: true };
});

// ---------- 每晚自动备份（v0.12） ----------
// 每天 3:00（日本时间）把整个 Firestore 导出到 gs://kaliber-delivery-backup/日期/，存储空间自动删除 30 天前的备份
const { onSchedule } = require('firebase-functions/v2/scheduler');
exports.dailyBackup = onSchedule({ schedule: '0 3 * * *', timeZone: 'Asia/Tokyo', region: 'asia-northeast1' }, async () => {
  const client = new admin.firestore.v1.FirestoreAdminClient();
  const projectId = process.env.GCLOUD_PROJECT || 'kaliber-delivery';
  const d = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  const [op] = await client.exportDocuments({ name: client.databasePath(projectId, '(default)'), outputUriPrefix: `gs://kaliber-delivery-backup/${d}`, collectionIds: [] });
  console.log('backup started', d, op.name);
});

// ---------- 备份检查（v0.14） ----------
// 每天 6:30（日本时间）检查当天 3:00 的备份是否完成；失败时写入 settings/status，总管理员页面显示红色提醒，并写错误日志
exports.backupCheck = onSchedule({ schedule: '30 6 * * *', timeZone: 'Asia/Tokyo', region: 'asia-northeast1' }, async () => {
  const d = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  let ok = false, msg = '';
  try {
    const [files] = await admin.storage().bucket('kaliber-delivery-backup').getFiles({ prefix: d + '/', maxResults: 2000 });
    ok = files.some(f => f.name.endsWith('.overall_export_metadata'));
    msg = ok ? `备份正常（${d}，${files.length} 个文件）` : `今天（${d}）的备份没有完成，请检查 dailyBackup 的日志`;
  } catch (e) { msg = '备份检查失败：' + e.message; }
  if (!ok) console.error('BACKUP_CHECK_FAILED', msg);
  await db.doc('settings/status').set({ backupOk: ok, backupMsg: msg, backupCheckedAt: Date.now(), backupDate: d }, { merge: true });
});

// ---------- 操作记录（v0.14 订单审计，v0.28 扩大范围） ----------
// 页面直接写数据库的操作，由触发器记到 audit/：新增和删除保存全部内容，修改保存每个项目的改前改后。
// 通过服务器函数做的操作（人事、账号、工资等）由各函数自己写日志。
const { onDocumentWrittenWithAuthContext } = require('firebase-functions/v2/firestore');
const LOG_SKIP = ['updatedAt', 'updatedBy', 'deletedBy', 'deletedAt', 'syncedAt', 'undoneBy', 'undoneAt'];
const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
const short = v => v === undefined ? null : typeof v === 'string' ? v.slice(0, 500) : (v && typeof v === 'object' && JSON.stringify(v).length > 1500) ? JSON.stringify(v).slice(0, 1500) : v;
function changeOf(ev) {
  const b = ev.data.before.exists ? ev.data.before.data() : null, a = ev.data.after.exists ? ev.data.after.data() : null;
  if (!b && !a) return null;
  if (!b || !a) { const data = {}; for (const [k, v] of Object.entries(a || b)) if (!LOG_SKIP.includes(k)) data[k] = short(v); return { op: b ? 'delete' : 'create', b, a, data }; }
  const ch = {};
  for (const k of new Set([...Object.keys(b), ...Object.keys(a)])) if (!LOG_SKIP.includes(k) && !same(b[k], a[k])) ch[k] = [short(b[k]), short(a[k])];
  return Object.keys(ch).length ? { op: 'update', b, a, ch } : null;
}
// 服务器程序自己写的（日历同步等）。实际运行时 authType 不一定是 service_account，所以也看 authId 是不是服务账号的邮箱
const byServer = ev => ['service_account', 'system'].includes(ev.authType) || /\.gserviceaccount\.com$/.test(ev.authId || '');
// v0.42 本人撤回时由服务器写入：undoneAt 在这次写入里变了，就记到本人名下，并标为撤回（撤回本身不能再撤回）
const undoer = c => { const n = c.a || c.b, o = c.a && c.b; return n.undoneBy && n.undoneAt && (!o || o.undoneAt !== n.undoneAt) && (c.a || n.undoneAt === n.deletedAt) ? n.undoneBy : ''; };
const actorOf = (ev, c) => undoer(c) || (c.op === 'delete' && c.b.deletedBy) || ev.authId || (c.op === 'create' && (c.a.createdBy || c.a.driverUid || c.a.uid)) || ('(' + (ev.authType || 'system') + ')');
exports.auditOrders = onDocumentWrittenWithAuthContext({ document: 'orders/{id}', region: 'asia-northeast1' }, async ev => {
  const c = changeOf(ev); if (!c) return;
  const x = c.a || c.b;
  await audit(actorOf(ev, c), 'order', 'orders/' + ev.params.id, { op: c.op, code: x.code || '', date: x.date || '', ...(undoer(c) ? { undo: true } : {}), ...(c.data ? { data: c.data } : { ch: c.ch }) });
});
// 其他由页面直接写的集合。服务器函数自己写的（日历同步、批准申请、选车）已有日志，这里不重复记。
const LOG_COLS = { Customers: 'customers', Vehicles: 'vehicles', Templates: 'templates', Jobs: 'jobs', VehicleLogs: 'vehicleLogs', FuelLogs: 'fuelLogs', Reports: 'reports', Maint: 'maint', MaintLogs: 'maintLogs', LeaveReq: 'leaveReq' };
for (const [fn, col] of Object.entries(LOG_COLS)) {
  exports['audit' + fn] = onDocumentWrittenWithAuthContext({ document: col + '/{id}', region: 'asia-northeast1' }, async ev => {
    if (byServer(ev)) return;
    const c = changeOf(ev); if (!c) return;
    await audit(actorOf(ev, c), 'data', col + '/' + ev.params.id, { op: c.op, ...(c.data ? { data: c.data } : { ch: c.ch }) });
  });
}
// 删除订单（v0.28）：先记下是谁删的，再删除；删除的内容由上面的 auditOrders 保存
exports.deleteOrder = onCall(async req => {
  const me = await memberOf(req);
  if (!isOfficeUser(me)) throw new HttpsError('permission-denied', '只有管理人员可以删除订单');
  const { id } = req.data || {};
  if (typeof id !== 'string' || !id || id.length > 200 || id.includes('/')) throw new HttpsError('invalid-argument', '缺少订单');
  const ref = db.doc('orders/' + id);
  if (!(await ref.get()).exists) return { ok: true };
  await ref.update({ deletedBy: me.id, deletedAt: Date.now() });
  await ref.delete();
  return { ok: true };
});
// 删除客户（v0.52）：只有总管理员；有过订单的不能删，只能停用（否则以前的订单找不到客户）。同时从固定模板里去掉这个编号
exports.deleteCustomer = onCall(async req => {
  const me = await requireAdmin(req), { code } = req.data || {};
  if (typeof code !== 'string' || !/^\d{4}$/.test(code)) throw new HttpsError('invalid-argument', '缺少客户');
  const ref = db.doc('customers/' + code);
  const data = await db.runTransaction(async tx => {
    const c = await tx.get(ref); if (!c.exists) return null;
    if (!(await tx.get(db.collection('orders').where('code', '==', code).limit(1))).empty) throw new HttpsError('failed-precondition', '这个客户有订单记录，不能删除，只能停用');
    const ts = await tx.get(db.collection('templates'));
    for (const t of ts.docs) { const a = t.get('codes') || [], b = a.filter(x => String(x).split('-')[0] !== code); if (b.length !== a.length) tx.update(t.ref, { codes: b }); }
    tx.delete(ref); return c.data();
  });
  if (data) await audit(me.id, 'data', 'customers/' + code, { op: 'delete', data: Object.fromEntries(Object.entries(data).filter(([k]) => !LOG_SKIP.includes(k)).map(([k, v]) => [k, short(v)])) });
  return { ok: true };
});
// ---------- 我的操作记录和撤回（v0.42） ----------
// audit/ 仍然只有总管理员能直接看；本人只能通过这里看自己的（最近 30 天，最多 200 条）
const { undoPlan, undoPath, UNDO_MS } = require('./undo');
const undoMe = me => ({ uid: me.id, office: isOfficeUser(me), driver: me.get('role') === 'driver', adder: me.get('role') === 'employee' && me.get('ordAdd') === true });
exports.myLog = onCall(async req => {
  const me = await memberOf(req), now = Date.now(), who = undoMe(me);
  const L = (await db.collection('audit').where('uid', '==', me.id).where('at', '>=', now - 30 * 864e5).orderBy('at', 'desc').limit(200).get()).docs.map(d => ({ id: d.id, ...d.data() }));
  const paths = [...new Set(L.filter(x => now - x.at <= UNDO_MS).map(undoPath).filter(Boolean))], cur = {};
  if (paths.length) for (const s of await db.getAll(...paths.map(p => db.doc(p)))) cur[s.ref.path] = s.exists ? s.data() : null;
  const days = Array.from({ length: 31 }, (_, i) => db.doc(`att/${jstDate(now - i * 864e5)}_${me.id}`));
  const att = (await db.getAll(...days)).filter(s => s.exists).map(s => ({ date: s.get('date'), in: s.get('in') || null, out: s.get('out') || null }));
  return { att, log: L.map(x => { const p = undoPlan(x, cur[undoPath(x)] || null, who, now); return { id: x.id, at: x.at, action: x.action, target: x.target, detail: x.detail, can: !p.reason && !!p.path, why: p.reason || '' }; }) };
});
exports.undoMine = onCall(async req => {
  const me = await memberOf(req), { id } = req.data || {};
  if (typeof id !== 'string' || !/^[A-Za-z0-9]{10,40}$/.test(id)) throw new HttpsError('invalid-argument', '参数不对');
  const s = await db.doc('audit/' + id).get(); if (!s.exists) throw new HttpsError('not-found', '找不到这条记录');
  const x = s.data(), path = undoPath(x), now = Date.now();
  if (x.uid !== me.id) throw new HttpsError('permission-denied', '只能撤回自己的操作');
  if (!path) throw new HttpsError('failed-precondition', '这类操作不能撤回');
  const ref = db.doc(path), mark = { undoneBy: me.id, undoneAt: now };
  const del = await db.runTransaction(async tx => { // 在同一个事务里再确认一次，避免同时有人在改
    const c = await tx.get(ref), p = undoPlan(x, c.exists ? c.data() : null, undoMe(me), now);
    if (!p.path) throw new HttpsError('failed-precondition', p.reason || '这类操作不能撤回');
    if (p.set) tx.set(ref, { ...p.set, ...mark });
    else if (p.patch) tx.update(ref, { ...Object.fromEntries(Object.entries(p.patch).map(([k, v]) => [k, v === null ? admin.firestore.FieldValue.delete() : v])), ...mark });
    else if (path.startsWith('orders/')) tx.update(ref, { ...mark, deletedBy: me.id, deletedAt: now }); // 先记下是谁，再删除（和 deleteOrder 一样）
    else tx.delete(ref);
    return p.del && path.startsWith('orders/');
  });
  if (del) await ref.delete();
  await audit(me.id, 'undo', path, { of: id, what: x.action === 'submitDoc' ? 'docReq' : path.split('/')[0], op: (x.detail || {}).op || '' });
  return { ok: true };
});

// ---------- v0.21 取货任务：从 Google 日历「カリベル朝霞」同步（只读） ----------
// 运行身份是 Cloud Functions 默认服务账号，临时借用 kaliber-calendar 服务账号（只有这个日历的「予定の詳細の表示」权限）读取。
// 只写日历字段；司机、状态等进度字段由页面写，同步时不覆盖。日历里删掉的预定标记 cancelled。
const CAL_ID = 'kaliber004kaliber004@gmail.com';
const CAL_SA = 'kaliber-calendar@kaliber-delivery.iam.gserviceaccount.com';
const jstDay = (ms) => new Date(ms + 9 * 3600e3).toISOString().slice(0, 10);
// 例：「朝霞【東京水産・城南島】TTL 297cs」→ 去朝霞；「店【山手・京浜LC】TTL250CS」→ 直接送店；没有【】的 → 其他（待确认）
function parseCalTitle(t) {
  const s = String(t || '').replace(/\s+/g, ' ').trim();
  const m = s.match(/^(.*?)【([^】]+)】\s*(.*)$/);
  const q = s.match(/(?:TTL|Total)\s*([\d.,]+\s*(?:cs|pl|ケース|c\/s)?)/i);
  if (!m) return { kind: 'other', wh: '', dest: '', qty: q ? q[1].replace(/\s+/g, '') : '' };
  const pre = m[1];
  const dest = /店/.test(pre) ? '店' : /朝霞/.test(pre) ? '朝霞' : '';
  return { kind: 'pickup', wh: m[2].trim(), dest, qty: q ? q[1].replace(/\s+/g, '') : '' };
}
// v0.39 按颜色区分：红色且终日 = 自社取货；红色但有时间 = 客户来取；蓝色 = 朝霞收货等，不用派车。
// 没设颜色（或其他颜色）的预定，照旧看标题：终日且有【】的算取货，其余待确认。
const CAL_RED = ['#d50000'], CAL_BLUE = ['#039be5', '#4285f4', '#3f51b5'];
function calKind(title, timed, color) {
  const p = parseCalTitle(title), t = String(title || ''), c = String(color || '').toLowerCase();
  if (CAL_RED.includes(c)) {
    if (timed) return { ...p, kind: 'other', why: 'cust' };
    return { ...p, kind: 'pickup', why: '', dest: p.dest || (/店/.test(t) ? '店' : /朝霞/.test(t) ? '朝霞' : '') };
  }
  if (CAL_BLUE.includes(c)) return { ...p, kind: 'other', why: /朝霞/.test(t) ? 'recv' : 'none' };
  return { ...p, kind: p.kind === 'pickup' && !timed ? 'pickup' : 'other', why: '' };
}
async function calToken() {
  const { GoogleAuth, Impersonated } = require('google-auth-library');
  const src = await new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] }).getClient();
  const imp = new Impersonated({ sourceClient: src, targetPrincipal: CAL_SA, targetScopes: ['https://www.googleapis.com/auth/calendar.readonly'], lifetime: 300 });
  const { token } = await imp.getAccessToken();
  return token;
}
async function syncCalendar(by) {
  const now = Date.now(), from = jstDay(now - 86400e3), to = jstDay(now + 14 * 86400e3);
  const tok = await calToken();
  // 日历的「标签」：每个标签有编号、颜色和名称。读不到时照常同步，只是没有颜色
  let labels = [], labelMsg = '';
  try {
    const r = await fetch(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(CAL_ID)}?eventLabelVersion=1`, { headers: { Authorization: 'Bearer ' + tok } });
    const j = await r.json();
    if (!r.ok) throw new Error((j.error && j.error.message) || r.status);
    labels = ((j.labelProperties && j.labelProperties.eventLabels) || []).map(l => ({ id: String(l.id || ''), color: String(l.backgroundColor || ''), name: String(l.name || '') }));
  } catch (e) { labelMsg = String(e.message).slice(0, 200); }
  const items = [];
  let page = '';
  do {
    const u = new URL(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(CAL_ID)}/events`);
    u.search = new URLSearchParams({ timeMin: from + 'T00:00:00+09:00', timeMax: to + 'T23:59:59+09:00', singleEvents: 'true', showDeleted: 'true', maxResults: '250', eventLabelVersion: '1', ...(page ? { pageToken: page } : {}) });
    const r = await fetch(u, { headers: { Authorization: 'Bearer ' + tok } });
    const j = await r.json();
    if (!r.ok) throw new Error('日历读取失败：' + ((j.error && j.error.message) || r.status));
    items.push(...(j.items || []));
    page = j.nextPageToken || '';
  } while (page && items.length < 2000);
  let n = 0, cancelled = 0;
  const seen = new Set(), writes = [];
  for (const e of items) {
    if (!e.id) continue;
    const id = 'cal_' + e.id.replace(/[^\w-]/g, '_').slice(0, 120);
    const ref = db.doc('jobs/' + id); seen.add(id);
    if (e.status === 'cancelled') { writes.push([ref, { cancelled: true, syncedAt: now }]); cancelled++; continue; }
    const st = e.start || {}, date = st.date || (st.dateTime ? jstDay(Date.parse(st.dateTime)) : '');
    if (!date) continue;
    const lb = labels.find(l => l.id === e.eventLabelId), color = lb ? lb.color : String(e.colorId || ''), p = calKind(e.summary, !!st.dateTime, color);
    writes.push([ref, { src: 'cal', kind: p.kind, why: p.why, date, title: String(e.summary || '').slice(0, 200), wh: p.wh, dest: p.dest, qty: p.qty,
      addr: String(e.location || '').slice(0, 200), calAt: st.dateTime ? Date.parse(st.dateTime) : null, calColor: color, calLabel: String(e.eventLabelId || ''), cancelled: false, syncedAt: now }]);
    n++;
  }
  // 新同步的任务补上初始状态（已有的不动）
  for (let i = 0; i < writes.length; i += 400) { const b = db.batch(); for (const [ref, d] of writes.slice(i, i + 400)) b.set(ref, d, { merge: true }); await b.commit(); } // 一次最多 500 条
  const fresh = await db.collection('jobs').where('date', '>=', from).get(); // 单字段查询，不需要复合索引
  const b2 = db.batch(); let k = 0;
  for (const d of fresh.docs) if (d.get('src') === 'cal' && d.get('status') === undefined) { b2.set(d.ref, { status: 'open', driverUid: '', driver: '' }, { merge: true }); k++; }
  // v0.43 预定被改到同步范围以外的日期时，日历不会再返回它：旧日期上的任务要收起来，否则司机会白跑一趟
  if (!page) for (const d of fresh.docs) if (d.get('src') === 'cal' && !seen.has(d.id) && d.get('date') <= to && d.get('cancelled') !== true && d.get('status') !== 'done') { b2.set(d.ref, { cancelled: true, syncedAt: now }, { merge: true }); cancelled++; k++; }
  if (k) await b2.commit();
  await db.doc('settings/calSync').set({ at: now, n, cancelled, by: by || 'schedule', from, to, ok: true, msg: '', labels, labelMsg });
  return { n, cancelled, from, to };
}
exports.calendarSync = onSchedule({ schedule: '*/30 6-20 * * *', timeZone: 'Asia/Tokyo', region: 'asia-northeast1' }, async () => {
  try { await syncCalendar('schedule'); } catch (e) { console.error('CAL_SYNC_FAILED', e.message); await db.doc('settings/calSync').set({ at: Date.now(), ok: false, msg: e.message }, { merge: true }); }
});
// 管理页面的「从日历同步」按钮（总管理员、管理人员）
exports.calendarSyncNow = onCall(async req => {
  if (!req.auth) throw new HttpsError('unauthenticated', '请先登录');
  const me = await db.doc('users/' + req.auth.uid).get();
  if (!me.exists || !isOfficeUser(me) || me.get('active') !== true || me.get('mustChangePw') === true)
    throw new HttpsError('permission-denied', '只有管理人员可以同步');
  try { return await syncCalendar(req.auth.uid); }
  catch (e) { await db.doc('settings/calSync').set({ at: Date.now(), ok: false, msg: e.message }, { merge: true }); throw new HttpsError('internal', e.message); }
});

// ---------- v0.23 在留卡・驾照：本人上传 → HR（审批人）确认后生效；雇用形态 ----------
// 照片存在私有存储桶 kaliber-delivery-docs（不公开、没有下载链接），只能通过下面的函数由本人、总管理员、审批人查看。
const DOC_BUCKET = 'kaliber-delivery-docs';
const ZR_STATUS = ['日本国籍', '永住者', '特別永住者', '定住者', '日本人の配偶者等', '永住者の配偶者等', '技術・人文知識・国際業務', '特定技能1号', '特定技能2号',
  '技能', '技能実習', '経営・管理', '留学', '家族滞在', '特定活動', 'その他'];
const ZR_NONE = '外国籍（在留卡未提交）'; // v0.27 只有 HR 能选：提醒本人上传在留卡
const okDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
async function memberOf(req) {
  if (!req.auth) throw new HttpsError('unauthenticated', '请先登录');
  const me = await db.doc('users/' + req.auth.uid).get();
  if (!me.exists || me.get('active') !== true || me.get('mustChangePw') === true) throw new HttpsError('permission-denied', '账号不能使用');
  return me;
}
async function isHrUser(me) {
  if (['admin', 'hr'].includes(me.get('role'))) return true;
  const s = await db.doc('settings/hr').get();
  return s.exists && (s.get('approvers') || []).includes(me.id);
}
function jpegBuf(b64) {
  if (typeof b64 !== 'string' || b64.length > 4.5e6) throw new HttpsError('invalid-argument', '照片太大');
  const buf = Buffer.from(b64, 'base64');
  if (buf.length < 2000 || buf[0] !== 0xFF || buf[1] !== 0xD8) throw new HttpsError('invalid-argument', '照片格式不对');
  return buf;
}
exports.submitDoc = onCall(async req => {
  const me = await memberOf(req);
  const { kind, exp, zrStatus, front, back } = req.data || {};
  if (!['zr', 'lic'].includes(kind)) throw new HttpsError('invalid-argument', '种类不对');
  if (!okDate(exp)) throw new HttpsError('invalid-argument', '请填新的到期日');
  if (kind === 'zr' && !ZR_STATUS.includes(zrStatus)) throw new HttpsError('invalid-argument', '请选在留资格');
  const f = jpegBuf(front), b = jpegBuf(back);
  const ref = db.collection('docReq').doc(), bucket = admin.storage().bucket(DOC_BUCKET), base = `docs/${me.id}/${ref.id}`;
  await bucket.file(base + '_front.jpg').save(f, { contentType: 'image/jpeg', resumable: false });
  await bucket.file(base + '_back.jpg').save(b, { contentType: 'image/jpeg', resumable: false });
  // 同一种证件只保留最新的一条待确认
  const old = await db.collection('docReq').where('uid', '==', me.id).get();
  for (const d of old.docs) if (d.get('kind') === kind && d.get('status') === 'pending') await d.ref.update({ status: 'cancelled', decidedAt: Date.now() });
  await ref.set({ uid: me.id, name: me.get('name') || '', kind, exp, zrStatus: kind === 'zr' ? zrStatus : '', front: base + '_front.jpg', back: base + '_back.jpg', status: 'pending', at: Date.now() });
  await audit(me.id, 'submitDoc', ref.id, { kind, exp, zrStatus: zrStatus || '' });
  return { ok: true, id: ref.id };
});
// 查看照片：本人、总管理员、审批人（返回图片数据，不生成公开链接）
exports.docImage = onCall(async req => {
  const me = await memberOf(req);
  const { uid, kind, reqId, side } = req.data || {};
  if (!['front', 'back'].includes(side) || !okId(reqId || uid)) throw new HttpsError('invalid-argument', '参数不对');
  const owner = reqId ? null : uid;
  let path = '', who = owner;
  if (reqId) { const r = await db.doc('docReq/' + reqId).get(); if (!r.exists) throw new HttpsError('not-found', '没有这条记录'); who = r.get('uid'); path = r.get(side); }
  else { if (!['zr', 'lic'].includes(kind)) throw new HttpsError('invalid-argument', '参数不对'); const p = await db.doc('priv/' + who).get(); path = p.exists && p.get(kind) ? (p.get(kind)[side] || '') : ''; }
  if (who !== me.id && !(await isHrUser(me))) throw new HttpsError('permission-denied', '没有权限');
  if (!path) throw new HttpsError('not-found', '还没有上传照片');
  const [buf] = await admin.storage().bucket(DOC_BUCKET).file(path).download();
  if (who !== me.id) await audit(me.id, 'viewDoc', who, { kind: kind || '', reqId: reqId || '', side });
  return { data: buf.toString('base64') };
});
// HR 确认 / 退回
exports.decideDoc = onCall(async req => {
  const me = await memberOf(req);
  if (!(await isHrUser(me))) throw new HttpsError('permission-denied', '只有 HR（审批人）可以确认');
  const { id, ok, exp, zrStatus, comment } = req.data || {};
  if (!okId(id)) throw new HttpsError('invalid-argument', '参数不对');
  const ref = db.doc('docReq/' + id), r = await ref.get();
  if (!r.exists || r.get('status') !== 'pending') throw new HttpsError('failed-precondition', '这条已经处理过了');
  const c = String(comment || '').slice(0, 200), kind = r.get('kind'), uid = r.get('uid');
  if (ok) {
    const e = exp || r.get('exp'), st = zrStatus || r.get('zrStatus');
    if (!okDate(e)) throw new HttpsError('invalid-argument', '到期日格式不对');
    if (kind === 'zr' && !ZR_STATUS.includes(st)) throw new HttpsError('invalid-argument', '在留资格不对');
    const p = await db.doc('priv/' + uid).get(), cur = (p.exists && p.get(kind)) || {};
    const v = kind === 'zr' ? { status: st, exp: e, front: r.get('front'), back: r.get('back'), at: Date.now() }
      : { cls: cur.cls || '', at: !!cur.at, exp: e, front: r.get('front'), back: r.get('back'), upAt: Date.now() };
    await db.doc('priv/' + uid).set({ [kind]: v, updatedAt: Date.now(), updatedBy: me.id }, { merge: true });
  }
  await ref.update({ status: ok ? 'ok' : 'ng', decidedBy: me.get('name') || '', decidedAt: Date.now(), comment: c });
  await audit(me.id, 'decideDoc', uid, { id, ok: !!ok, kind });
  return { ok: true };
});
// HR 直接修改：雇用形态、每周上班天数、在留资格和期限；v0.27 起也能改姓名、所属、入职日期、驾照、带薪 / 调休调整
exports.setStaffHr = onCall(async req => {
  const me = await memberOf(req);
  if (!(await isHrUser(me))) throw new HttpsError('permission-denied', '只有 HR（审批人）可以修改');
  const { uid, empType, weeklyDays, zrStatus, zrExp, offWeekdays, name, dept, hireDate, leaveAdj, compAdj, licCls, licAt, licExp, hrSkip } = req.data || {};
  if (typeof uid !== 'string' || !uid || uid.includes('/')) throw new HttpsError('invalid-argument', '缺少 uid');
  const u = await db.doc('users/' + uid).get();
  if (!u.exists) throw new HttpsError('not-found', '账号不存在');
  const priv = {}, patch = {};
  if (name !== undefined) { const n = typeof name === 'string' ? name.trim() : ''; if (!n || n.length > 40) throw new HttpsError('invalid-argument', '请填写姓名'); patch.name = n; }
  if (dept !== undefined) { if (!['', 'store', 'asaka', 'office', 'driver'].includes(dept)) throw new HttpsError('invalid-argument', '所属不对'); patch.dept = dept; }
  if (hireDate !== undefined) { if (hireDate !== '' && !okDate(hireDate)) throw new HttpsError('invalid-argument', '入职日期格式不对'); priv.hireDate = hireDate; }
  for (const [k, x] of [['leaveAdj', leaveAdj], ['compAdj', compAdj]]) if (x !== undefined) {
    if (typeof x !== 'number' || !isFinite(x) || Math.abs(x) > 60) throw new HttpsError('invalid-argument', '调整天数不对'); priv[k] = Math.round(x * 2) / 2; }
  if (hrSkip !== undefined) { if (typeof hrSkip !== 'boolean') throw new HttpsError('invalid-argument', '格式不对'); priv.hrSkip = hrSkip; }
  if (licCls !== undefined || licAt !== undefined || licExp !== undefined) { // 照片（front / back）保留不动
    const p = await db.doc('priv/' + uid).get(), cur = (p.exists && p.get('lic')) || {};
    const l = { cls: licCls !== undefined ? licCls : (cur.cls || ''), at: licAt !== undefined ? licAt : !!cur.at, exp: licExp !== undefined ? licExp : (cur.exp || '') };
    if (!(l.cls === '' || Object.keys(LIC_LV).includes(l.cls)) || typeof l.at !== 'boolean' || !(l.exp === '' || okDate(l.exp))) throw new HttpsError('invalid-argument', '驾照资料格式不对');
    priv.lic = { ...cur, ...l };
  }
  if (empType !== undefined) { if (!['', 'full', 'part'].includes(empType)) throw new HttpsError('invalid-argument', '雇用形态不对'); priv.empType = empType; }
  if (weeklyDays !== undefined) { const n = Number(weeklyDays); if (![0, 1, 2, 3, 4, 5].includes(n)) throw new HttpsError('invalid-argument', '每周天数不对'); priv.weeklyDays = n; }
  if (zrStatus !== undefined || zrExp !== undefined) {
    const p = await db.doc('priv/' + uid).get(), cur = (p.exists && p.get('zr')) || {};
    const st = zrStatus !== undefined ? zrStatus : (cur.status || ''), ex = zrExp !== undefined ? zrExp : (cur.exp || '');
    if (st && st !== ZR_NONE && !ZR_STATUS.includes(st)) throw new HttpsError('invalid-argument', '在留资格不对');
    if (ex && !okDate(ex)) throw new HttpsError('invalid-argument', '在留期限格式不对');
    priv.zr = { ...cur, status: st, exp: ex };
  }
  if (offWeekdays !== undefined) { // v0.26 每周固定休息日（0＝周日 … 6＝周六）
    if (!okWd(offWeekdays)) throw new HttpsError('invalid-argument', '休息日不对');
    priv.offWeekdays = [...new Set(offWeekdays)].sort();
    const p = await db.doc('priv/' + uid).get(); if (!(p.exists && p.get('restFrom'))) priv.restFrom = jstDate(Date.now());
  }
  if (priv.leaveAdj !== undefined) await logLeaveAdj(uid, priv);
  if (patch.name) await admin.auth().updateUser(uid, { displayName: patch.name });
  if (Object.keys(patch).length) await db.doc('users/' + uid).update({ ...patch, updatedAt: Date.now(), updatedBy: me.id });
  if (!Object.keys(priv).length) { if (Object.keys(patch).length) await audit(me.id, 'setStaffHr', uid, patch); return { ok: true }; }
  await db.doc('priv/' + uid).set({ ...priv, updatedAt: Date.now(), updatedBy: me.id }, { merge: true });
  await audit(me.id, 'setStaffHr', uid, { ...patch, hireDate: priv.hireDate, leaveAdj: priv.leaveAdj, compAdj: priv.compAdj, hrSkip: priv.hrSkip, lic: priv.lic ? 'changed' : undefined, empType: priv.empType, weeklyDays: priv.weeklyDays, zr: priv.zr ? { status: priv.zr.status, exp: priv.zr.exp } : undefined, offWeekdays: priv.offWeekdays });
  if (priv.offWeekdays) await syncRestToday(uid);
  return { ok: true };
});

// ---------- v0.24 工资明细：系统导出考勤 → 财务计算工资 → HR 上传财务的结果 → 发布到本人账号 ----------
// 系统不计算工资，只保存财务给的金额并发给本人。工资单 payslips/{月份}_{uid}：draft（HR 确认中，本人看不到）→ published（本人可以看）。
const okMonth = s => typeof s === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
async function requireHr(req) { const me = await memberOf(req); if (!(await isHrUser(me))) throw new HttpsError('permission-denied', '只有 HR（审批人）可以操作工资'); return me; }
function payLines(arr, isNum) {
  if (!Array.isArray(arr) || arr.length > 40) throw new HttpsError('invalid-argument', '项目太多');
  return arr.map(x => {
    const name = String((x && x.name) || '').trim().slice(0, 30);
    if (!name) throw new HttpsError('invalid-argument', '项目名称不能为空');
    if (!isNum) return { name, val: String(x.val ?? '').slice(0, 40) };
    const amt = Math.round(Number(x.amt));
    if (!isFinite(amt) || Math.abs(amt) > 1e8) throw new HttpsError('invalid-argument', `「${name}」的金额不对`);
    return { name, amt };
  });
}
exports.importPayslips = onCall({ timeoutSeconds: 120 }, async req => {
  const me = await requireHr(req);
  const { month, payDate, rows } = req.data || {};
  if (!okMonth(month)) throw new HttpsError('invalid-argument', '月份不对');
  if (payDate && !okDate(payDate)) throw new HttpsError('invalid-argument', '发薪日格式不对');
  if (!Array.isArray(rows) || !rows.length || rows.length > 300) throw new HttpsError('invalid-argument', '没有可以导入的行');
  let n = 0; const skipped = [];
  for (const r of rows) {
    const uid = String((r && r.uid) || '');
    const u = uid && await db.doc('users/' + uid).get();
    if (!u || !u.exists) { skipped.push(String(r && r.label || uid).slice(0, 40)); continue; }
    const ref = db.doc(`payslips/${month}_${uid}`), old = await ref.get();
    if (old.exists && old.get('status') === 'published') { skipped.push((u.get('name') || uid) + '（已发布）'); continue; }
    const earn = payLines(r.earn || [], true), ded = payLines(r.ded || [], true), info = payLines(r.info || [], false);
    const gross = earn.reduce((s, x) => s + x.amt, 0), dedTotal = ded.reduce((s, x) => s + x.amt, 0);
    const net = r.net === '' || r.net == null ? gross - dedTotal : Math.round(Number(r.net));
    if (!isFinite(net)) throw new HttpsError('invalid-argument', '实发金额不对');
    await ref.set({ month, uid, name: u.get('name') || '', loginId: u.get('loginId') || '', payDate: payDate || '', earn, ded, info, gross, dedTotal, net,
      mismatch: net !== gross - dedTotal, note: String(r.note || '').slice(0, 300), status: 'draft', importedAt: Date.now(), importedBy: me.get('name') || '' });
    n++;
  }
  await audit(me.id, 'importPayslips', month, { n, skipped: skipped.length });
  return { n, skipped };
});
exports.publishPayslips = onCall(async req => {
  const me = await requireHr(req);
  const { ids, undo, del } = req.data || {};
  if (!Array.isArray(ids) || !ids.length || ids.length > 300) throw new HttpsError('invalid-argument', '参数不对');
  let n = 0;
  if (!ids.every(okId)) throw new HttpsError('invalid-argument', '参数不对');
  for (const id of ids) {
    const ref = db.doc('payslips/' + String(id)), s = await ref.get(); if (!s.exists) continue;
    if (del) { if (s.get('status') !== 'draft') continue; await ref.delete(); n++; continue; }
    if (undo ? s.get('status') !== 'published' : s.get('status') !== 'draft') continue;
    await ref.update(undo ? { status: 'draft', publishedAt: null, unpublishedAt: Date.now(), unpublishedBy: me.get('name') || '' }
      : { status: 'published', publishedAt: Date.now(), publishedBy: me.get('name') || '' });
    n++;
  }
  await audit(me.id, del ? 'deletePayslips' : undo ? 'unpublishPayslips' : 'publishPayslips', '', { n, ids: ids.slice(0, 50) });
  return { n };
});
// 本人同意用电子方式接收工资明细（电子交付需要本人事先同意）
exports.payConsent = onCall(async req => {
  const me = await memberOf(req);
  await db.doc('priv/' + me.id).set({ payConsentAt: Date.now() }, { merge: true });
  await audit(me.id, 'payConsent', me.id, {});
  return { ok: true };
});

// ---------- v0.26 员工休息日：每周固定（priv.offWeekdays）＋按月调整（shifts/{uid}_{YYYY-MM}.days：日期 → off / work） ----------
const okWd = a => Array.isArray(a) && a.length <= 6 && a.every(n => Number.isInteger(n) && n >= 0 && n <= 6);
const wdOf = date => new Date(date + 'T12:00:00+09:00').getUTCDay();
function isRest(priv, days, date) { const o = (days || {})[date]; if (o === 'off') return true; if (o === 'work') return false; return ((priv && priv.offWeekdays) || []).includes(wdOf(date)); }
// 今天是休息日 → 写 offDays（「今天谁休息」大家都能看到，不含其他资料）；请假的记录（有 reqId）不覆盖
async function syncRestToday(uid) {
  const date = jstDate(Date.now()), ref = db.doc(`offDays/${date}_${uid}`);
  const [p, sh, u, cur] = await Promise.all([db.doc('priv/' + uid).get(), db.doc(`shifts/${uid}_${date.slice(0, 7)}`).get(), db.doc('users/' + uid).get(), ref.get()]);
  if (cur.exists && cur.get('reqId')) return;
  const rest = u.exists && u.get('active') === true && isRest(p.exists ? p.data() : {}, sh.exists ? sh.get('days') : {}, date);
  if (rest) await ref.set({ uid, name: u.get('name') || '', date, kind: '休息日', rest: true });
  else if (cur.exists && cur.get('rest')) await ref.delete();
}
exports.setRestDays = onCall(async req => {
  const me = await memberOf(req);
  if (!(await isHrUser(me))) throw new HttpsError('permission-denied', '只有 HR（审批人）可以修改');
  const { uid, month, days } = req.data || {};
  if (!okId(uid) || !/^\d{4}-\d{2}$/.test(month || '')) throw new HttpsError('invalid-argument', '参数不对');
  const u = await db.doc('users/' + uid).get(); if (!u.exists) throw new HttpsError('not-found', '账号不存在');
  const clean = {};
  for (const [d, v] of Object.entries(days || {})) {
    if (!okDate(d) || !d.startsWith(month) || !['off', 'work'].includes(v)) throw new HttpsError('invalid-argument', '日期或种类不对');
    clean[d] = v;
  }
  if (Object.keys(clean).length > 31) throw new HttpsError('invalid-argument', '日期太多');
  await db.doc(`shifts/${uid}_${month}`).set({ uid, month, days: clean, updatedAt: Date.now(), updatedBy: me.get('name') || '' });
  const p = await db.doc('priv/' + uid).get(); if (!(p.exists && p.get('restFrom'))) await db.doc('priv/' + uid).set({ restFrom: jstDate(Date.now()) }, { merge: true });
  await audit(me.id, 'setRestDays', uid, { month, n: Object.keys(clean).length });
  if (month === jstDate(Date.now()).slice(0, 7)) await syncRestToday(uid);
  return { ok: true };
});
// 每天 0:05 把今天休息的人写进 offDays
exports.restDaysDaily = onSchedule({ schedule: '5 0 * * *', timeZone: 'Asia/Tokyo', region: 'asia-northeast1' }, async () => {
  const month = jstDate(Date.now()).slice(0, 7), ids = new Set();
  (await db.collection('priv').get()).docs.forEach(d => { if ((d.get('offWeekdays') || []).length) ids.add(d.id); });
  (await db.collection('shifts').where('month', '==', month).get()).docs.forEach(d => ids.add(d.get('uid')));
  for (const uid of ids) { try { await syncRestToday(uid); } catch (e) { console.error('restDaysDaily', uid, e.message); } }
  console.log('restDaysDaily', ids.size);
});
