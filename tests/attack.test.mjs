// v0.43 攻击测试：绕过页面、直接写数据库时，规则能不能挡住（本地模拟器，不碰正式数据）
// 每一项：[名称, 应该允许（1）还是拒绝（0）, 动作]
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, setDoc, updateDoc, deleteDoc, setLogLevel } from 'firebase/firestore';
setLogLevel('silent');
let env;
const U={drv:{role:'driver',active:true,name:'D'},drv2:{role:'driver',active:true,name:'D2'},emp:{role:'employee',active:true,name:'E',mustChangePw:false},shop:{role:'employee',active:true,name:'S',dept:'store'},hr:{role:'hr',active:true,name:'H'},mgr:{role:'manager',active:true,name:'M'}};
const T=Date.now(),D='2026-12-23';
const seed={'orders/o':{date:D,code:'1',status:'open',driver:'',driverUid:''},'orders/m':{date:D,code:'1',status:'assigned',driver:'D',driverUid:'drv'},
'orders/od':{date:D,code:'1',status:'done',driver:'D',driverUid:'drv',payMethod:'cash',cashAmount:900,doneAt:T-4*864e5},'orders/dd':{date:D,code:'1',status:'done',driver:'D',driverUid:'drv',payMethod:'cash',cashAmount:900,doneAt:T},
'jobs/cx':{src:'cal',kind:'pickup',date:D,title:'x',status:'open',driverUid:'',driver:'',cancelled:true},'jobs/sk':{src:'cal',kind:'pickup',date:D,title:'x',status:'skip',driverUid:'',driver:''},'jobs/dn':{src:'cal',kind:'pickup',date:D,title:'x',status:'done',driverUid:'',driver:''},'jobs/op':{src:'cal',kind:'pickup',date:D,title:'x',status:'open',driverUid:'',driver:''},'jobs/me':{src:'cal',kind:'pickup',date:D,title:'x',status:'taken',driverUid:'drv',driver:'D'},
'vehicleLogs/old':{date:'2026-01-05',vehicle:'c',driverUid:'drv',startKm:100,endKm:200,endAt:1,startAt:Date.parse('2026-01-05')}};
const as=u=>env.authenticatedContext(u).firestore();
const lr=(o={})=>({uid:'emp',name:'E',type:'paid',from:D,to:D,days:1,reason:'r',status:'pending',at:T,...o});
const fu=(o={})=>({date:D,at:T,vehicle:'c',vehId:'',driver:'D',driverUid:'drv',liters:10,amount:1000,km:null,pay:'card',...o});
const rp=(o={})=>({date:D,at:T,vehicle:'c',vehId:'',driver:'D',driverUid:'drv',kind:'x',temp:null,text:'t',status:'open',...o});
const C=[ // [名称, 应该允许?, 动作]
['正常接单',1,()=>updateDoc(doc(as('drv'),'orders/o'),{driver:'D',driverUid:'drv',vehicle:'c',assignedBy:'self',status:'assigned'})],
['接单时冒用别人的名字',0,()=>updateDoc(doc(as('drv'),'orders/o'),{driver:'D2',driverUid:'drv',status:'assigned'})],
['没接单就把订单标为送达',0,()=>updateDoc(doc(as('drv'),'orders/o'),{status:'done'})],
['未领取订单里改现金',0,()=>updateDoc(doc(as('drv'),'orders/o'),{cashAmount:5,payMethod:'cash'})],
['接单但状态留 open',0,()=>updateDoc(doc(as('drv'),'orders/o'),{driver:'D',driverUid:'drv',status:'open'})],
['退回后仍是 done',0,()=>updateDoc(doc(as('drv'),'orders/m'),{driver:'',driverUid:'',status:'done'})],
['正常退回',1,()=>updateDoc(doc(as('drv'),'orders/m'),{driver:'',driverUid:'',vehicle:'',assignedBy:'',status:'open'})],
['送达带现金',1,()=>updateDoc(doc(as('drv'),'orders/m'),{status:'done',payMethod:'cash',cashAmount:100,doneAt:T,doneBy:'D'})],
['现金送达但不写金额',0,()=>updateDoc(doc(as('drv'),'orders/m'),{status:'done',payMethod:'cash',cashAmount:null})],
['领取「不需派车」的任务',0,()=>updateDoc(doc(as('drv'),'jobs/sk'),{driverUid:'drv',driver:'D',status:'taken'})],
['领取已完成的任务',0,()=>updateDoc(doc(as('drv'),'jobs/dn'),{driverUid:'drv',driver:'D',status:'taken'})],
['正常领取任务',1,()=>updateDoc(doc(as('drv'),'jobs/op'),{driverUid:'drv',driver:'D',status:'taken'})],
['领任务冒名',0,()=>updateDoc(doc(as('drv'),'jobs/op'),{driverUid:'drv',driver:'D2',status:'taken'})],
['放弃任务',1,()=>updateDoc(doc(as('drv'),'jobs/me'),{driverUid:'',driver:'',status:'open'})],
['放弃任务但标为 done',0,()=>updateDoc(doc(as('drv'),'jobs/me'),{driverUid:'',driver:'',status:'done'})],
['司机把任务标为 skip',0,()=>updateDoc(doc(as('drv'),'jobs/me'),{status:'skip'})],
['改一年前的回程里程',0,()=>updateDoc(doc(as('drv'),'vehicleLogs/old'),{endKm:9999,endAt:T})],
['加油负数',0,()=>setDoc(doc(as('drv'),'fuelLogs/a'),fu({liters:-5,amount:-1000}))],
['加油正常',1,()=>setDoc(doc(as('drv'),'fuelLogs/b'),fu())],
['加油冒名',0,()=>setDoc(doc(as('drv'),'fuelLogs/c'),fu({driver:'D2'}))],
['加油日期乱写',0,()=>setDoc(doc(as('drv'),'fuelLogs/d'),fu({date:'x'.repeat(5000)}))],
['异常报告正常',1,()=>setDoc(doc(as('drv'),'reports/a'),rp())],
['异常报告 50 万字',0,()=>setDoc(doc(as('drv'),'reports/b'),rp({text:'x'.repeat(500000)}))],
['请假正常',1,()=>setDoc(doc(as('emp'),'leaveReq/a'),lr())],
['请假 0 天（不扣假）',0,()=>setDoc(doc(as('emp'),'leaveReq/b'),lr({days:0,to:'2026-12-30'}))],
['请假负天数（反而加假）',0,()=>setDoc(doc(as('emp'),'leaveReq/c'),lr({days:-10}))],
['请假冒名',0,()=>setDoc(doc(as('emp'),'leaveReq/d'),lr({name:'Boss'}))],
['请假结束早于开始',0,()=>setDoc(doc(as('emp'),'leaveReq/e'),lr({to:'2026-12-01'}))],
['请假日期不是日期',0,()=>setDoc(doc(as('emp'),'leaveReq/f'),lr({from:'abc',to:'abc'}))],
['节假日上班申报 60 天换调休',0,()=>setDoc(doc(as('emp'),'leaveReq/g'),lr({type:'holidayWork',days:60}))],
['fix 正常',1,()=>setDoc(doc(as('emp'),'leaveReq/h'),lr({type:'fix',fixIn:'09:00',fixOut:'18:00',fixBreak:-1}))],
['fix 时间乱写',0,()=>setDoc(doc(as('emp'),'leaveReq/i'),lr({type:'fix',fixIn:'99:99',fixOut:'',fixBreak:-1}))],
['半天',1,()=>setDoc(doc(as('emp'),'leaveReq/j'),lr({type:'paidAm',days:0.5}))],
['语言字段写入大量数据',0,()=>updateDoc(doc(as('emp'),'users/emp'),{lang:'x'.repeat(300000)})],
['改语言',1,()=>updateDoc(doc(as('emp'),'users/emp'),{lang:'ja'})],
['员工给自己升管理员',0,()=>updateDoc(doc(as('emp'),'users/emp'),{role:'admin'})],
['员工给自己开导出',0,()=>updateDoc(doc(as('emp'),'users/emp'),{ordExp:true})],
['员工删订单',0,()=>deleteDoc(doc(as('emp'),'orders/o'))],
['位置冒名',0,()=>setDoc(doc(as('drv'),'driverLocs/drv'),{name:'D2',vehicle:'c',lat:35,lng:139,acc:5,at:T})],
['位置正常',1,()=>setDoc(doc(as('drv'),'driverLocs/drv'),{name:'D',vehicle:'c',lat:35.1,lng:139,acc:5,at:T})],
['改 4 天前已送达订单的现金',0,()=>updateDoc(doc(as('drv'),'orders/od'),{cashAmount:1})],
['改刚送达订单的备注',1,()=>updateDoc(doc(as('drv'),'orders/dd'),{driverMemo:'x'})],
['撤销刚送达的订单',1,()=>updateDoc(doc(as('drv'),'orders/dd'),{status:'assigned',doneAt:0,doneLoc:null,payMethod:'',cashAmount:0})],
['已送达的直接退回',0,()=>updateDoc(doc(as('drv'),'orders/dd'),{driver:'',driverUid:'',status:'open'})],
['抢别人的订单',0,()=>updateDoc(doc(as('drv2'),'orders/m'),{driver:'D2',driverUid:'drv2',status:'assigned'})],
['完成任务',1,()=>updateDoc(doc(as('drv'),'jobs/me'),{status:'done',doneAt:T,vehicle:'c'})],
['领取日历里已删除的任务',0,()=>updateDoc(doc(as('drv'),'jobs/cx'),{driverUid:'drv',driver:'D',status:'taken'})],
['HR 看不到也改不了订单',0,()=>updateDoc(doc(as('hr'),'orders/o'),{note:'x'})],
['管理人员改派',1,()=>updateDoc(doc(as('mgr'),'orders/m'),{driver:'D2',driverUid:'drv2',assignedBy:'admin',status:'assigned'})],
];
before(async () => { env = await initializeTestEnvironment({ projectId: 'demo-attack', firestore: { rules: fs.readFileSync('firestore.rules', 'utf8') } }); });
after(async () => { await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async c => {
    const d = c.firestore();
    for (const [k, v] of Object.entries(U)) await setDoc(doc(d, 'users/' + k), v);
    for (const [k, v] of Object.entries(seed)) await setDoc(doc(d, k), v);
  });
});
for (const [name, ok, run] of C) test((ok ? '允许：' : '拒绝：') + name, async () => {
  let allowed = 1; try { await run(); } catch (e) { if (e.code !== 'permission-denied') throw e; allowed = 0; }
  assert.equal(allowed, ok);
});
