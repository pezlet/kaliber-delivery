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
  const { role, name, loginId, pin, password, email, lang } = req.data || {};
  if (!['driver', 'manager', 'admin'].includes(role)) throw new HttpsError('invalid-argument', 'role 错误');
  if (!name || String(name).length > 40) throw new HttpsError('invalid-argument', '请填写姓名');
  let user, out = {};
  try {
    if (role === 'driver') {
      if (!okLoginId(loginId)) throw new HttpsError('invalid-argument', '登录 ID 只能用小写英文、数字、. _ -（2〜31 位）');
      if (!okPin(pin)) throw new HttpsError('invalid-argument', 'PIN 必须是 6 位数字');
      user = await admin.auth().createUser({ email: `${loginId}@${DRIVER_DOMAIN}`, password: pin, displayName: name });
    } else if (role === 'manager') {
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
    ...(role === 'manager' ? { mustChangePw: true } : {}),
    createdAt: Date.now(), createdBy: me.id
  });
  return { uid: user.uid, ...out };
});

// 修改账号：改名、语言、停用 / 启用、重设司机 PIN
exports.updateUser = onCall(async req => {
  const me = await requireAdmin(req);
  const { uid, name, lang, active, pin, password, vehTypes, lic } = req.data || {};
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
    if (snap.get('role') !== 'manager') throw new HttpsError('invalid-argument', '只能在这里重设管理人员的密码');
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
  if (Object.keys(authPatch).length) await admin.auth().updateUser(uid, authPatch);
  if (authPatch.disabled || authPatch.password) await admin.auth().revokeRefreshTokens(uid);
  if (Object.keys(patch).length) await ref.update({ ...patch, updatedAt: Date.now(), updatedBy: me.id });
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
