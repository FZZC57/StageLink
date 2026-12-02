# 部署与数据恢复

## 本机与局域网

平时在根目录运行 `npm run dev`，Vite 监听 5173 并代理 `/api` 和 `/ws` 到后端。演示建议 `npm run build` 后 `npm start`，同一 Fastify 进程提供所有内容。默认监听 127.0.0.1:3000。数据库位于项目的 data 目录，迁移在启动时也会检查，种子必须显式加载。

1. 在活动负责人电脑用 `ipconfig`（或系统网络设置）查看当前测试网络的 IPv4，例如 192.168.1.42。下例地址需替换为实际值。
2. 在根目录 `.env` 设置 `HOST=0.0.0.0`、`PORT=3000`、`PUBLIC_BASE_URL=http://192.168.1.42:3000` 和 `ALLOWED_ORIGINS=http://192.168.1.42:3000`。开发模式只用 5173 作为网页来源时，将后两个地址的端口改为 5173。
3. 重启服务，用上述地址在电脑登录。在网络允许时，手机打开同一地址的 `/api/health`，再扫描新签发的二维码。加入链接使用服务端的 PUBLIC_BASE_URL 生成，前端按打开网页的来源计算 WS/WSS。
4. 无法访问时，检查同网段、电脑监听地址、防火墙是否允许本次受控网络上的对应 TCP 端口，并与网络管理员核实设备互访策略。可用获准的独立测试网络。HTTP 演示仅适合可信局域网；公网需使用 HTTPS。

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
