# KALIBER ONE — ONE PLATFORM. CONNECTED OPERATIONS.

（旧名：Kaliber Delivery 配送管理系统）

为一家清真食品批发公司（约 950 家客户、10 辆配送车）开发的配送管理网页系统：管理员录入当天订单并分配给司机，司机在手机上接单、按路线逐站导航、记录送达。

ハラール食品卸売会社（得意先約 950 件・配送車 10 台）向けの配送管理ウェブシステム。管理者が当日の注文を登録してドライバーに割り当て、ドライバーはスマートフォンで受注・ルート順のナビ・配送完了の記録を行う。

A delivery dispatch web app for a halal food wholesaler (~950 customers, 10 vans): admins enter the day's orders and assign drivers; drivers claim orders, get a sorted route with Google Maps navigation, and mark deliveries done from their phones.

> 客户资料、API Key 等私密信息不在本仓库中。`data/customers.sample.json` 只是格式示例。

## 功能（v0.1）

| 管理员 | 司机 |
|---|---|
| 邮箱 + 密码登录 | 登录 ID + 6 位 PIN 登录，登录后选择当天车辆 |
| 一次输入多个客户编号，一键加入当天订单 | 查看当天全部订单，一键接单（并发时只有一人成功） |
| 固定模板（如「周二 群马线」） | 「我的订单」按距离自动排序，可设优先送、手动调序 |
| 单条 / 批量分配司机，实时进度看板 | 每站一键 Google Maps 导航，或整条路线分段导航 |
| 客户名单：按编号、名称、地址搜索，按区域、等级筛选 | 输入客户编号直接导航 |
| 新增 / 停用司机、车辆、管理员，重设司机 PIN | 送达时记录时间、车辆和手机位置 |

## 架构

```
手机 / 电脑浏览器
   │  Firebase Hosting（静态网页，HTTPS）
   │
   ├─ Firebase Authentication（管理员邮箱密码 / 司机 ID + PIN，关闭自行注册）
   ├─ Cloud Firestore（asia-northeast1，实时同步，离线缓存）
   │     安全规则：只有在职人员可读写，司机只能处理自己的订单
   └─ Cloud Functions（asia-northeast1）
         createUser / updateUser：账号只能由管理员创建和修改
   Google Maps：导航用 Google Maps App；路线计算（Routes API）在第 2 期接入
```

- 前端：单页 HTML + 原生 JavaScript（ES Modules），Firebase JS SDK v11
- 后端：Cloud Functions v2（Node.js 22）+ firebase-admin
- 费用控制：服务消费上限、预算提醒、各地图 API 每日配额

## 目录

| 路径 | 内容 |
|---|---|
| `public/index.html` | 网页（管理员端 + 司机端，按登录角色切换） |
| `firestore.rules` | 数据库安全规则 |
| `functions/index.js` | 后台程序：createUser、updateUser |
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

## 数据结构

- `users/{uid}`：role（admin / driver）、name、loginId、email、lang、active、lastVehicle
- `customers/{code}`：code、name、addr、tel、lat、lng、zone、rank、active、addrs[]（第二地址）
- `orders/{date}_{code}`：date、code、addrIdx、driver、driverUid、vehicle、assignedBy、status、priority、doneAt、doneLoc、src、extId
- `templates/{id}`、`vehicles/{id}`、`places/{W|H}`

## 路线图

- 第 2 期：按实时路况排路线（Routes API）、手机内地图、月度里程统计、CSV 导入、界面多语言（日 / 中 / 英 / 土耳其 / 乌兹别克）
- 第 3 期：对接销售系统（PCAクラウド 商魂・商管 dx）、车辆位置追踪

## License

All rights reserved（未经许可不得使用）。
