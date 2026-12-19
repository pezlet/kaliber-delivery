// 配送管理系统 Cloud Functions v0.1
// 管理员在页面上新增 / 修改司机和管理员账号（自行注册已关闭，账号只能从这里创建）。
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { setGlobalOptions } = require('firebase-functions/v2');
const admin = require('firebase-admin');

admin.initializeApp();
setGlobalOptions({ region: 'asia-northeast1', maxInstances: 2 });
const db = admin.firestore();
const DRIVER_DOMAIN = 'drivers.kaliber-delivery.app'; // 司机登录 ID 转成的内部邮箱后缀，不是真实邮箱
const STAFF_DOMAIN = 'staff.kaliber-delivery.app';    // 管理人员登录 ID 转成的内部邮箱后缀，不是真实邮箱

async function requireAdmin(req) {
  if (!req.auth) throw new HttpsError('unauthenticated', '请先登录');
  const me = await db.doc('users/' + req.auth.uid).get();
  if (!me.exists || me.get('role') !== 'admin' || me.get('active') !== true)
    throw new HttpsError('permission-denied', '只有管理员可以操作');
  return me;
}
const okLoginId = s => typeof s === 'string' && /^[a-z0-9][a-z0-9._-]{1,30}$/.test(s);
const okPin = s => typeof s === 'string' && /^\d{6}$/.test(s);
const okPw = s => typeof s === 'string' && s.length >= 6 && s.length <= 64;      // 本人设定的密码（6 位以上，可以是 6 位数字）
const okInitPw = s => typeof s === 'string' && s.length >= 6 && s.length <= 64; // 总管理员给的初始密码（Firebase 最少 6 位）
const okLang = s => ['ja', 'en', 'tr', 'uz', 'zh'].includes(s);

// 新建账号：司机用登录 ID + 6 位 PIN；管理人员用登录 ID + 初始密码（由总管理员设定，第一次登录后本人改成 6 位以上的新密码）；
// 总管理员用邮箱（创建后发重设密码链接，由本人设密码）
exports.createUser = onCall(async req => {
  const me = await requireAdmin(req);
  const { role, name, loginId, pin, password, email, lang, dept, hireDate } = req.data || {};
  if (!['driver', 'manager', 'admin', 'employee'].includes(role)) throw new HttpsError('invalid-argument', 'role 错误');
  if (!name || String(name).length > 40) throw new HttpsError('invalid-argument', '请填写姓名');
  let user, out = {};
  try {
    if (role === 'driver') {
      if (!okLoginId(loginId)) throw new HttpsError('invalid-argument', '登录 ID 只能用小写英文、数字、. _ -（2〜31 位）');
      if (!okPin(pin)) throw new HttpsError('invalid-argument', 'PIN 必须是 6 位数字');
      user = await admin.auth().createUser({ email: `${loginId}@${DRIVER_DOMAIN}`, password: pin, displayName: name });
    } else if (role === 'manager' || role === 'employee') { // 员工（店铺・仓库・办公室）和管理人员一样用登录 ID + 密码，只能用考勤
      if (!okLoginId(loginId)) throw new HttpsError('invalid-argument', '登录 ID 只能用小写英文、数字、. _ -（2〜31 位）');
      if (!okInitPw(password)) throw new HttpsError('invalid-argument', '初始密码至少 6 位');
      user = await admin.auth().createUser({ email: `${loginId}@${STAFF_DOMAIN}`, password, displayName: name });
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
    ...(role === 'manager' || role === 'employee' ? { mustChangePw: true } : {}),
    ...(role === 'employee' ? { dept: ['store', 'asaka', 'office'].includes(dept) ? dept : '', hireDate: /^\d{4}-\d{2}-\d{2}$/.test(hireDate || '') ? hireDate : '' } : {}),
    createdAt: Date.now(), createdBy: me.id
  });
  return { uid: user.uid, ...out };
});

// 修改账号：改名、语言、停用 / 启用、重设司机 PIN
exports.updateUser = onCall(async req => {
  const me = await requireAdmin(req);
  const { uid, name, lang, active, pin, password, vehTypes, lic, hr } = req.data || {};
  if (!uid) throw new HttpsError('invalid-argument', '缺少 uid');
  if (uid === me.id && active === false) throw new HttpsError('failed-precondition', '不能停用自己的账号');
  const ref = db.doc('users/' + uid), snap = await ref.get();
  if (!snap.exists) throw new HttpsError('not-found', '账号不存在');
  const patch = {}, authPatch = {};
  if (name) { patch.name = String(name); authPatch.displayName = String(name); }
  if (lang && okLang(lang)) patch.lang = lang;
  if (typeof active === 'boolean') { patch.active = active; authPatch.disabled = !active; }
  if (pin !== undefined) {
    if (snap.get('role') !== 'driver') throw new HttpsError('invalid-argument', '只能重设司机的 PIN');
    if (!okPin(pin)) throw new HttpsError('invalid-argument', 'PIN 必须是 6 位数字');
    authPatch.password = pin;
  }
  if (password !== undefined) {
    if (!['manager', 'employee'].includes(snap.get('role'))) throw new HttpsError('invalid-argument', '只能在这里重设管理人员和员工的密码');
    if (!okInitPw(password)) throw new HttpsError('invalid-argument', '初始密码至少 6 位');
    authPatch.password = password;
    patch.mustChangePw = true; // 重设后本人下次登录必须再改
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
    patch.lic = { cls: lic.cls, at: lic.at, exp: lic.exp };
  }
  if (hr !== undefined) { // 考勤用：所属、入职日期、带薪 / 调休调整天数
    if (!hr || typeof hr !== 'object') throw new HttpsError('invalid-argument', '格式不对');
    if (hr.dept !== undefined) { if (!['', 'store', 'asaka', 'office', 'driver'].includes(hr.dept)) throw new HttpsError('invalid-argument', '所属不对'); patch.dept = hr.dept; }
    if (hr.hireDate !== undefined) { if (!(hr.hireDate === '' || /^\d{4}-\d{2}-\d{2}$/.test(hr.hireDate))) throw new HttpsError('invalid-argument', '入职日期格式不对'); patch.hireDate = hr.hireDate; }
    for (const k of ['leaveAdj', 'compAdj']) if (hr[k] !== undefined) { const n = Number(hr[k]); if (!isFinite(n) || Math.abs(n) > 60) throw new HttpsError('invalid-argument', '调整天数不对'); patch[k] = Math.round(n * 2) / 2; }
  }
  if (Object.keys(authPatch).length) await admin.auth().updateUser(uid, authPatch);
  if (authPatch.disabled || authPatch.password) await admin.auth().revokeRefreshTokens(uid);
  if (Object.keys(patch).length) await ref.update({ ...patch, updatedAt: Date.now(), updatedBy: me.id });
  return { ok: true };
});


// ---------- v0.11 考勤（打卡、请假、调休） ----------
// 打卡时间一律用服务器时间（日本时间），本人改不了；修改必须通过「打卡修改申请」由审批人批准，并留下记录。
const SITES = [{ id: 'H', name: 'HALAL★TOKYO', lat: 35.7189, lng: 139.7239 }, { id: 'W', name: 'ASAKA', lat: 35.8123, lng: 139.6062 }];
const SITE_R = 300; // 只能在 HALAL★TOKYO 或 ASAKA 仓库 300 m 以内打卡（GPS 误差最多再放宽 50 m）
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
  if (!L.ok) throw new HttpsError('failed-precondition', `不在 HALAL★TOKYO 或 ASAKA 仓库 300 米范围内，不能打卡（离 ${L.site === 'H' ? 'HALAL★TOKYO' : 'ASAKA'} 约 ${L.dist} 米）`);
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
exports.decideReq = onCall(async req => {
  const me = await activeMe(req);
  const hr = await db.doc('settings/hr').get();
  if (!hr.exists || !(hr.get('approvers') || []).includes(req.auth.uid)) throw new HttpsError('permission-denied', '只有审批人可以批准');
  const { id, ok, comment } = req.data || {};
  if (!id || typeof ok !== 'boolean') throw new HttpsError('invalid-argument', '参数不对');
  const ref = db.doc('leaveReq/' + id), s = await ref.get();
  if (!s.exists) throw new HttpsError('not-found', '申请不存在');
  const r = s.data(); if (r.status !== 'pending') throw new HttpsError('failed-precondition', '这个申请已经处理过了');
  const now = Date.now(), batch = db.batch();
  batch.update(ref, { status: ok ? 'ok' : 'ng', decidedBy: me.get('name'), decidedUid: req.auth.uid, decidedAt: now, comment: String(comment || '').slice(0, 200) });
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
  await batch.commit();
  return { ok: true };
});

// 本人修改密码（管理人员第一次登录时必须改掉初始密码）
exports.changeMyPassword = onCall(async req => {
  if (!req.auth) throw new HttpsError('unauthenticated', '请先登录');
  const ref = db.doc('users/' + req.auth.uid), snap = await ref.get();
  if (!snap.exists || snap.get('active') !== true) throw new HttpsError('permission-denied', '账号已停用');
  if (snap.get('role') === 'driver') throw new HttpsError('permission-denied', '司机请联系管理员重设 PIN');
  const { password } = req.data || {};
  if (!okPw(password)) throw new HttpsError('invalid-argument', '新密码至少 6 位');
  if (/^(.)\1*$/.test(password)) throw new HttpsError('invalid-argument', '密码不能全是同一个字符');
  if (/^(0123456|123456|1234567|12345678|654321)$/.test(password)) throw new HttpsError('invalid-argument', '这个密码太容易被猜到，请换一个');
  await admin.auth().updateUser(req.auth.uid, { password });
  await ref.update({ mustChangePw: false, pwChangedAt: Date.now() });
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
