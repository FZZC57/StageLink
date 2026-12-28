# 部署与数据恢复

## 小组云端试测

本项目通过 Railway CLI 上传独立的发布目录。推送到 GitHub 不会触发上线。更新代码时，重新打包并上传到原服务。Railway 的 Redeploy 会重新部署已有版本。

### 首次配置

1. 在 Railway 项目中创建一个服务，在 `/app/data` 挂载持久卷。启动脚本会检查挂载。保留一个服务副本，SQLite 写入和对讲话筒都由同一进程管理。
2. 在 Networking 生成域名，将目标端口与服务变量 `PORT` 都设为 `3000`。健康检查路径填 `/api/health`。程序默认用 `RAILWAY_PUBLIC_DOMAIN` 生成邀请并校验来源。自定义域名时，将 `PUBLIC_BASE_URL` 设为实际的 HTTPS 来源。
3. 按需设置 `MANAGER_REGISTRATION_CODE`。留空允许负责人自助注册。设置后，新负责人注册时需要填写注册码，已有账号登录和工作人员凭邀请加入不受影响。

### 发布与更新

更新前先核对项目、环境、服务和原卷，记录正在使用的 `DATABASE_PATH`，并完成[备份](#备份与恢复)。云端和本地容器的默认库路径不同。

| 启动方式 | 默认数据库路径 |
| --- | --- |
| Railway 发布包 `deploy/cloud/Dockerfile` | `/app/data/store/stagelink.sqlite` |
| 仓库根目录 `Dockerfile` 和本地 Compose | `/app/data/stagelink.sqlite` |
| 本机运行 `npm start` | 项目目录下的 `data/stagelink.sqlite` |

如已配置其他路径，沿用原值。路径填错时，SQLite 可能创建空库。若更新后活动列表意外为空，先检查登录账号、卷和文件路径，避免往新库写入数据。

在仓库根目录安装依赖并构建发布包。

```sh
npm ci
npm run package:cloud -- ..
```

末行会打印新目录。里面包含编译后的服务端和网页、依赖清单及云端容器配置。切换到这个目录后登录并关联原服务，已登录时可跳过 `railway login`。

```powershell
Set-Location -LiteralPath "上一步输出的完整部署目录"
railway login
railway link
railway status
```

核对 `railway status` 显示的项目、环境和服务，再在当前目录运行 `railway up .`。保留原域名、挂载和服务变量。请勿将本地数据库、备份、证书或 `.env` 放入发布目录。

上线后打开原域名下的 `/api/health`，应返回 `{"ok":true}`。用原账号核对已有活动和回执，再用虚构活动验证手机加入、接单和对讲。健康检查只能确认服务可达。

### 试用与额度

试用到期前，在工作区的 Plans 核对当前方案、截止日期和可选方案，在 Usage 查看本期用量和剩余额度。更新代码不会延长试用期。若需切换方案，先将备份保存到卷外，核对新方案能否保留当前服务和卷，再按控制台提示操作。切换后确认服务状态和原域名是否可访问。

[Railway 套餐说明](https://docs.railway.com/pricing/free-plan) · [CLI 上传](https://docs.railway.com/cli/up) · [持久卷](https://docs.railway.com/volumes/reference)

## 电脑与手机的日常启动

按 [README](../README.md) 安装依赖。电脑和手机接入允许设备互访的同一 Wi-Fi，在项目根目录运行以下命令。

```sh
npm run build
npm run start:lan
```

保持终端运行。电脑浏览器打开终端显示的局域网地址，登录后在「岗位与邀请」生成个人邀请。手机先访问同一地址的 `/api/health`，检查通过后扫码，填写称呼，加入岗位并确认到岗。每名工作人员使用一份独立邀请。

服务监听 `0.0.0.0`，手机访问时要使用电脑的实际 IP。若电脑有多个可用地址，按终端列出的候选项选择手机所在网段的 IPv4。以下为示例地址。

```powershell
$env:LAN_IP = '192.168.1.5'
npm run start:lan
```

在 Bash 或 zsh 中运行 `LAN_IP=192.168.1.5 npm run start:lan`。更换网络后，更新 PowerShell 的 `LAN_IP`，或运行 `Remove-Item Env:LAN_IP` 恢复自动选择。

## 手机连接诊断

在「岗位与邀请」中展开个人邀请，点「手机打不开链接？」可以复制健康检查地址。打开该地址不会消耗邀请。

| 现象 | 检查与处理 |
| --- | --- |
| 链接包含 `localhost`、`127.0.0.1` 或 `::1` | 这些地址指向设备自身。从局域网地址登录并为原成员补发邀请。 |
| 电脑和手机都打不开 | 查看终端启动错误，核对服务、地址和端口。 |
| 只有手机超时 | 暂时关闭移动数据，检查访客网络或设备隔离。确认防火墙允许可信网络访问该服务的 TCP 端口，默认是 `3000`。 |
| 换 Wi-Fi 后旧二维码失效 | 重新启动局域网服务，从新地址登录并补发邀请。旧二维码仍指向原 IP。 |
| 健康检查通过，加入失败 | 确认链接完整，检查邀请码是否过期、已兑换或已被替换。从原名额补发可保留到岗记录。 |
| 页面能打开，任务一直未连接 | 核对协议、域名及端口，检查允许来源和代理的 WebSocket 升级设置。 |

已加入的成员可在原浏览器打开同一站点的 `/station` 返回岗位。换设备或会话过期时，向负责人申请补发。补发后旧邀请失效，兑换新链接时才替换本人旧设备的会话。同一浏览器确认切换成员后，其他岗位标签页也会切换。多人同时测试需使用不同设备或独立浏览器配置。

## 本机开发与既有部署

- `npm run dev` 启动前后端开发服务。Vite 在端口 `5173` 代理 `/api` 和 `/ws`。
- `npm start` 读取进程环境和项目的 `.env`，启动构建版，默认监听 `127.0.0.1:3000`。启动时自动检查数据库迁移，示例数据需另行加载。
- `npm run start:lan` 适用于可信局域网的 HTTP 测试，生产模式下会拒绝启动。生产部署使用 HTTPS。

## 容器

在仓库根目录运行以下命令。Compose 默认仅允许本机访问，命名卷 `activity-data` 挂载到 `/app/data`。

```sh
docker compose up -d --build
docker compose ps
```

若需局域网访问，在 `.env` 中设置 `BIND_ADDRESS=0.0.0.0`，并将 `PUBLIC_BASE_URL` 和 `ALLOWED_ORIGINS` 设为可达的实际来源，随后重新创建容器。

需要虚构活动时，先注册负责人，再把下列命令中的用户名替换为现有账号。

```sh
docker compose exec -e ADMIN_USERNAME=负责人用户名 stagelink node apps/server/dist/cli.js seed
```

运行 `docker compose up -d --force-recreate` 后可重新登录核对数据。保留 Compose 项目名和卷名，`docker compose down -v` 会删除数据卷。

## 局域网 HTTPS 试音

手机浏览器需要可信的 HTTPS 地址才能使用麦克风。Windows 电脑使用 PowerShell 7.3 或更高版本，将示例地址替换为本机 Wi-Fi 网卡的 IPv4。

```powershell
$env:LAN_IP = '192.168.1.5'
./scripts/New-StageLinkLanCertificate.ps1 -LanIP $env:LAN_IP
certutil.exe -user -addstore Root data/lan-https/StageLink-LAN-Root.cer
npm run build
npm run start:lan:https
```

在 Windows 确认窗口核对证书名称。仅在受控测试设备上信任本次签发的证书，服务器私钥 `server-key.pem` 留在电脑上。

- iPhone 安装 `data/lan-https/StageLink-iPhone.mobileconfig`，在「设置 → 通用 → 关于本机 → 证书信任设置」中开启对应根证书的完全信任。[Apple 说明](https://support.apple.com/zh-cn/102390)
- Android 在系统的 CA 证书安装入口导入 `StageLink-LAN-Root.cer`。

两端打开终端显示的 HTTPS 地址，端口为 `3443`。从该地址生成邀请，进入同一岗位频道，点「加入收听」并轮流讲话。网页和 WSS 使用相同来源。按[真机清单](test-plan.md)记录设备和网络结果。

同一地址再次启动只需运行 `npm run start:lan:https`。服务器证书绑定 IP，有效期 30 天。地址变化或证书到期时，停服后移走旧证书目录，重新签发并更新设备信任。测试结束后，在各设备移除对应测试证书或描述文件。

## HTTPS/WSS

自行部署时，可在反向代理终止 TLS，仅允许代理访问后端。参考 [Caddy 配置](../deploy/Caddyfile.example)，将 `PUBLIC_BASE_URL` 和 `ALLOWED_ORIGINS` 设为浏览器使用的 HTTPS 来源，设置 `NODE_ENV=production`。代理需支持 WebSocket 升级。登录限流按服务端看到的连接 IP 计算，多人共用代理时应检查限流情况。

## 备份与恢复

本机在项目根目录执行 `npm run db:backup -- ../activity-backup.sqlite`。云端可在运行中的服务容器内执行以下命令，每次使用新的文件名。

```sh
node /app/apps/server/dist/backup.js /app/data/backup-日期.sqlite
```

备份程序从 `DATABASE_PATH` 指向的库读取数据，通过 SQLite 在线备份接口生成一致副本，执行完整性和外键检查，拒绝覆盖已有文件。同一卷上的副本也会随卷删除。将校验通过的备份另存到受限的卷外目录。本地 Compose 可用 `docker compose cp` 取出文件。

备份包含账号、会话和活动记录。不要把真实数据库或备份提交到 GitHub、课程压缩包或部署目录。

恢复前先保留原库，把副本放入独立空目录。用临时端口和指向副本的 `DATABASE_PATH` 启动服务，登录核对活动、岗位和回执。正式切换时先停止旧进程，确认新库不会与原库的 WAL、SHM 文件混用，再启动单个服务进程并复查数据。
