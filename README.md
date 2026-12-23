# KALIBER ONE — ONE PLATFORM. CONNECTED OPERATIONS.

（旧名：Kaliber Delivery 配送管理系统）

为一家清真食品批发公司（约 950 家客户、10 辆配送车）开发的配送管理网页系统：管理员录入当天订单并分配给司机，司机在手机上接单、按路线逐站导航、记录送达。

ハラール食品卸売会社（得意先約 950 件・配送車 10 台）向けの配送管理ウェブシステム。管理者が当日の注文を登録してドライバーに割り当て、ドライバーはスマートフォンで受注・ルート順のナビ・配送完了の記録を行う。

A delivery dispatch web app for a halal food wholesaler (~950 customers, 10 vans): admins enter the day's orders and assign drivers; drivers claim orders, get a sorted route with Google Maps navigation, and mark deliveries done from their phones.

> 客户资料、API Key 等私密信息不在本仓库中。`data/customers.sample.json` 只是格式示例。

## 功能（v0.36）

| 账号 | 可以做的事 |
|---|---|
| 总管理员 | 全部功能：账号、车辆、客户、操作记录、人事、订单 |
| 管理人员 | 录单、分配司机、配送地图、取货·转货、订单和每日 / 每月汇总导出；没有人事功能 |
| HR | 只有人事：审批、考勤、休息日、工资明细、员工资料和证件 |
| 司机 | 选车、接单、导航、送达和收款方式、里程、加油、异常报告、取货·转货；可以兼管理人员并切换页面 |
| 员工 | 打卡、申请、剩余假期、证件上传、工资明细；查看订单和配送情况（只读）；店铺员工可以申请转货 |

- 第一次登录必须改密码；权限由安全规则和服务器函数限制，不只是隐藏按钮。
- 界面语言：日语、中文、英语、土耳其语、乌兹别克语。
- 每个版本的内容见 [docs/CHANGELOG.md](docs/CHANGELOG.md)。

## 架构

```
手机 / 电脑浏览器
   │  Firebase Hosting（静态网页，HTTPS）
   │
   ├─ Firebase Authentication（总管理员用邮箱，其他人用登录 ID + 密码 / PIN，关闭自行注册）
   ├─ Cloud Firestore（asia-northeast1，实时同步，离线缓存）
   │     安全规则：按角色限制读写
   └─ Cloud Functions（asia-northeast1）
         账号、选车、打卡、审批、证件、休息日、工资明细、日历同步、备份、操作记录
   Google Maps：导航用 Google Maps App；取货任务从 Google 日历同步
```

- 前端：单页 HTML + 原生 JavaScript（ES Modules），Firebase JS SDK v11
- 后端：Cloud Functions v2（Node.js 22）+ firebase-admin
- 费用控制：服务消费上限、预算提醒、各地图 API 每日配额

## 目录

| 路径 | 内容 |
|---|---|
| `public/index.html` | 网页（管理端、人事、司机端、员工端，按登录角色切换） |
| `firestore.rules` | 数据库安全规则 |
| `functions/index.js` | 服务器函数（33 个） |
| `tests/rules.test.mjs` | 安全规则测试（23 项） |
| `docs/` | 变更记录、开发与发布流程、运维检查清单 |
| `scripts/import-data.js` | 初始数据导入（客户、据点、车辆） |
| `scripts/bootstrap-admin.js` | 建立第一个管理员（输出设置密码链接） |
| `data/customers.sample.json` | 客户数据格式示例 |
| `deploy.sh` | 部署脚本 |

## 部署（Google Cloud Shell）

```bash
git clone <this repo> delivery-system && cd delivery-system
cp <公司电脑上的 customers.json> data/customers.json   # 私密数据，不在仓库里
bash deploy.sh
node scripts/import-data.js
node scripts/bootstrap-admin.js <管理员邮箱> <姓名>
```

## 数据结构（主要集合）

- `users`：账号和角色（admin / manager / hr / driver / employee）；`priv`：敏感的人事资料，只能由服务器写
- `customers`、`vehicles`、`places`、`templates`：主数据
- `orders/{date}_{code}`：订单；`jobs`：取货·转货任务和店铺的转货申请
- `vehicleLogs`、`fuelLogs`、`reports`、`maint`、`maintLogs`：出车、加油、异常、保养
- `att`、`presence`、`offDays`、`shifts`、`leaveReq`、`docReq`、`payslips`：考勤和人事
- `audit`：操作记录；`settings`：系统设定

## 路线图

- 日历取货的判定规则调整、按实时路况排路线（Routes API）、CSV 导入订单、日本节假日出勤的计算
- 将来检讨：对接销售系统（PCAクラウド 商魂・商管 dx）

## License

All rights reserved（未经许可不得使用）。
