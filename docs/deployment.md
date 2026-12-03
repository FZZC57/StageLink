# 部署与数据恢复

## 电脑与手机的日常启动

先按 [README](../README.md) 安装依赖并初始化负责人。让电脑和手机连接同一个允许设备互访的 Wi-Fi，在项目根目录运行：

```sh
npm run build
npm run start:lan
```

`start:lan` 识别本机非虚拟网卡的私有 IPv4，以 `0.0.0.0` 监听网页、API 和 WebSocket，并将选中的局域网来源用于生成邀请及检查请求来源。原配置的端口、数据库和其他业务设置继续使用，原有允许来源也保留，新增的来源均为精确地址。终端会显示手机访问地址，例如 `http://192.168.1.5:3000`；该地址仅为示例，以当前终端输出为准。`0.0.0.0` 是服务监听地址，手机访问时使用电脑的实际 IP。

1. 保持终端运行，在电脑浏览器打开终端显示的局域网地址并登录，不要沿用原来的 localhost 页面。
2. 在手机浏览器打开相同地址的 `/api/health`，应返回 `{"ok":true}`；确认能互访后，再到电脑的「岗位与邀请」为岗位生成新链接或二维码。
3. 用手机扫描分配给本人的二维码，或复制完整链接到手机浏览器，填写姓名或称呼并点击「加入岗位」，随后手动确认到岗。每位工作人员使用独立邀请，一份只可兑换一次，同岗多人可以同时使用。
4. 更换 Wi-Fi、网卡或电脑 IP 后，按 Ctrl+C 停止旧服务，重新运行 `npm run start:lan`，从新地址登录并补发原人员邀请。旧二维码中的 IP 不会自动改变；补发只使该成员的旧邀请失效，兑换时才替换本人旧设备会话，不影响同岗其他人员或到岗人数。

只有一个可用地址时助手自动选择；多个候选时会列出地址并要求设置 `LAN_IP`，没有候选时提示先连接 Wi-Fi 或有线网络。如果电脑有多块网卡或多个私有地址，使用系统网络设置或 Windows 的 `ipconfig` 找到手机所在 Wi-Fi 对应的本机 IPv4，再手动指定：

```powershell
$env:LAN_IP = '192.168.1.5'
npm run start:lan
```

```sh
LAN_IP=192.168.1.5 npm run start:lan
```

将示例 IP 换成当前电脑上实际配置、且手机能访问的地址。PowerShell 的变量会保留在当前终端会话中，网络改变后要更新它，或运行 `Remove-Item Env:LAN_IP` 后恢复自动识别。

## 手机连接诊断

先比较电脑和手机访问同一个 `/api/health` 的结果，再判断邀请是否有效。

| 现象 | 检查与处理 |
| --- | --- |
| 链接包含 localhost、127.0.0.1 或 ::1 | 这些地址只指向打开链接的设备本身。页面会标明「仅本机可用」且不显示手机二维码。停止旧服务，运行 `npm run start:lan`，从终端显示的地址登录并补发原人员邀请。 |
| 电脑也打不开终端地址 | 检查服务是否仍运行、启动日志是否报错、地址与端口是否和本次输出一致。先解决启动错误，再尝试手机访问。 |
| 电脑能打开，手机健康接口超时 | 确认手机连着同一 Wi-Fi，并临时关闭手机移动数据，避免网络切回流量。访客 Wi-Fi、AP/客户端隔离和校园网策略可能禁止同一 Wi-Fi 下的设备互访；向网络管理员确认，或换用获准的可互访测试网络。 |
| 网络允许互访，但手机仍连不上 | 检查电脑防火墙是否允许 Node/该服务在当前可信网络上的入站 TCP 端口（默认 3000）。只为所需服务和端口放行，不关闭整个防火墙。多网卡时用 LAN_IP 选择正确接口。 |
| 更换 Wi-Fi 后旧二维码打不开 | 重新启动局域网模式，在新地址登录并补发原人员邀请；不要继续扫描含旧 IP 的二维码。 |
| 健康接口可访问，但加入失败 | 检查本人的链接是否过期、已兑换或被补发替换，从原人员名单补发后用完整新链接加入，避免新增人数。电脑也应从本次终端的同一来源登录。 |
| 页面可打开，但显示会话失效或一直未连接 | 检查浏览器的 IP、协议和端口与终端地址一致；手工部署时确认 PUBLIC_BASE_URL 与 ALLOWED_ORIGINS 包含该精确来源，再重启并登录。网页与 WebSocket 应使用同一来源。 |

同一 Wi-Fi 名称不保证设备可互访。桌面浏览器自动化和模拟手机视口也不能证明真实手机、扫码器或校园网络已经通过验收；按[真机清单](test-plan.md)记录实际设备和网络结果。

## 本机开发与既有部署

`npm start` 保持原有行为，按 `.env` 和进程环境启动构建版，未配置时仅监听 `127.0.0.1:3000`。`npm run start:lan` 是可信局域网的 HTTP 便捷入口，生产模式下会拒绝启动；配置了 `NODE_ENV=production` 的 HTTPS 部署继续使用 `npm start` 和反向代理。数据库仍使用原配置，默认位于项目的 data 目录；迁移在启动时检查，种子必须显式加载。

平时开发运行 `npm run dev`，Vite 在 5173 代理 `/api` 和 `/ws` 到后端。跨设备演示优先使用上述构建版局域网入口。需要手工管理局域网部署时，将 `.env` 的 `HOST` 设为 `0.0.0.0`，`PORT` 设为 `3000`，并把 `PUBLIC_BASE_URL`、`ALLOWED_ORIGINS` 都设为实际对外来源（例如 `http://192.168.1.5:3000`），再用 `npm start`。加入链接使用服务端 PUBLIC_BASE_URL，浏览器按页面来源选择 WS/WSS。

## 容器

镜像内以 node 用户运行。单个命名卷挂载 `/app/data`，只发布网页/API 端口。Compose 默认将端口绑定到宿主机回环。需局域网演示时另设 `BIND_ADDRESS=0.0.0.0`，并按前述步骤配置真实可达的来源。

```powershell
docker compose up -d --build
docker compose ps
$env:ADMIN_USERNAME = 'dispatch'
$env:ADMIN_PASSWORD = [Net.NetworkCredential]::new('', (Read-Host '设置负责人口令' -AsSecureString)).Password
docker compose exec -e ADMIN_USERNAME -e ADMIN_PASSWORD stagelink node apps/server/dist/cli.js init-owner
Remove-Item Env:ADMIN_PASSWORD
docker compose exec stagelink node apps/server/dist/cli.js seed
```

可运行 `docker compose up -d --force-recreate` 后重新登录核对活动和记录。保留卷名及 Compose 项目名；`down -v` 会移除数据卷。初始化账户只执行一次，后续重建镜像不需再次初始化。

## HTTPS/WSS

将 TLS 终止在反向代理，服务端只开放给代理。参考 [Caddy 示例](../deploy/Caddyfile.example)。替换域名、证书和实际端口后，将 PUBLIC_BASE_URL、ALLOWED_ORIGINS 均设为浏览器访问的 HTTPS 来源，设置 `NODE_ENV=production`。后端会校验来源并签发 Secure、HttpOnly、SameSite=Strict Cookie。Caddy 的 reverse_proxy 支持 WebSocket 升级。示例没有为校园配置 DNS 或证书；对外部署前单独验收。反向代理后登录限流使用服务端观察到的连接 IP，需要按现场拓扑评估。

## 备份与恢复

`npm run db:backup -- ./activity-backup.sqlite` 用 SQLite 在线备份 API 从 DATABASE_PATH 生成一致副本，执行 integrity_check 与 foreign_key_check，并拒绝覆盖已存在的备份。口令散列、会话、邀请摘要和任务记录都在库中，备份也需限制访问。容器内可用 `node apps/server/dist/backup.js /app/data/backup-日期.sqlite`，再用 `docker compose cp` 将备份取出到受限目录。

恢复演练时先保留原数据库。把备份放到**另一个空目录**，临时修改 DATABASE_PATH 指向那份备份，换可用的端口和匹配的来源启动服务。在另一浏览器登录，核对活动、岗位、执行记录及已确认任务。正式切换时先停止旧进程，挂载已核验的恢复文件，避免新库与原 WAL/SHM 文件混用。当前只有一个服务进程可承担业务写入；停机期间界面显示断线，恢复后读取服务器已保存的业务状态。
