# 配送管理系统（kaliber-delivery）v0.1

方式 B：Firebase Hosting + Cloud Firestore + Firebase Authentication + Cloud Functions。
需求书和运维说明见 Claude Docs 中的「配送管理系统 项目需求书」与「技术文档（环境构建与运维）」。

## 目录
| 路径 | 内容 |
|---|---|
| public/index.html | 网页（管理员端 + 司机端，同一个页面按登录角色切换） |
| firestore.rules | 数据库安全规则（只有在职的管理员 / 司机能读写，司机只能处理自己的订单） |
| functions/index.js | 后台程序：新增 / 修改账号（createUser、updateUser） |
| scripts/import-data.js | 初始数据导入：客户 938 件（含第二地址 46 件）、仓库与店铺、车辆 car1〜car10 |
| scripts/bootstrap-admin.js | 建立第一个管理员（输出「设置密码」链接） |
| data/customers.json | 客户初始数据 |
| deploy.sh | 一键部署 |

## 首次部署（Google Cloud Shell）
1. Firebase 控制台右上角打开 Cloud Shell（以 halaltokyo01@gmail.com 登录）。
2. 上传 delivery-system.zip，然后：
   ```
   unzip -o delivery-system.zip -d ~/delivery-system && cd ~/delivery-system
   bash deploy.sh
   node scripts/import-data.js
   node scripts/bootstrap-admin.js 管理员邮箱 管理员姓名
   ```
3. 打开输出的「设置密码」链接设置管理员密码，再到 https://kaliber-delivery.web.app 登录。
4. 管理员在「司机·车辆·管理员」页新增司机（登录 ID + 6 位 PIN）。

## 以后更新
修改后重新上传 zip，执行 `bash deploy.sh`（只改网页时可用 `bash deploy.sh --only hosting`）。

## 数据结构
- users/{uid}：role（admin/driver）、name、loginId、email、lang、active、lastVehicle
- customers/{code}：code、name、addr、tel、lat、lng、zone（A/B/C/D）、rank、active、addrs[]（第二地址：label、addr、lat、lng）
- orders/{date}_{code}：date、code、addrIdx、driver、driverUid、vehicle、assignedBy、status（open/assigned/done）、priority、doneAt、doneBy、doneLoc、src、extId、createdAt、createdBy
- templates/{id}：name、codes[]
- vehicles/{id}：name、plate、active、order
- places/{W|H}：name、addr、lat、lng
- 司机登录 ID 在内部转成 `登录ID@drivers.kaliber-delivery.app`（不是真实邮箱）
