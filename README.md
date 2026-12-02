# StageLink 校园活动执行协同平台

StageLink 供活动负责人和现场岗位用浏览器协作。负责人配置活动与岗位，向一个岗位下达文字指令；岗位人员上报准备情况，人工确认收到指令，随后报告完成。总控可以在另一台设备上看见进展和执行记录。MUST 校园是计划中的首个验证环境，两场内置活动均为虚构课程示例。

## 在 Windows 上启动

使用 **Node.js 22 LTS（22.14 或更新的 22.x）** 和随附 npm。首次在项目根目录运行以下 PowerShell 命令。负责人账号为 `dispatch`，密码由你在终端输入（10–200 字符），避开命令历史和前端配置。

```powershell
npm ci
Copy-Item .env.example .env
npm run db:migrate
$env:ADMIN_USERNAME = 'dispatch'
$env:ADMIN_PASSWORD = [Net.NetworkCredential]::new('', (Read-Host '设置负责人口令' -AsSecureString)).Password
npm run db:init
Remove-Item Env:ADMIN_PASSWORD
npm run db:seed
npm run build
npm start
```

用浏览器打开 [本机工作台](http://localhost:3000)，输入刚设置的账号和口令。下次运行只需 `npm start`。已有 `.env` 时沿用原文件。迁移按版本执行，重复初始化负责人会保留现有账户并报错。示例种子只在显式调用时运行，重复执行按种子标识跳过。

macOS/Linux 同样在根目录运行 npm 命令，用 `cp .env.example .env` 复制配置。在 Bash 中执行 `read -rs -p '设置负责人口令: ' ADMIN_PASSWORD; export ADMIN_PASSWORD ADMIN_USERNAME=dispatch`，完成初始化后 `unset ADMIN_PASSWORD`。原生 SQLite 模块优先采用预构建二进制，如所在平台需本机编译，请准备 Python、C++ 构建工具和与 Node 对应的开发头文件。

## 五分钟演示

1. 负责人登录，打开「校园讲座」。在「岗位与邀请」选择「入口签到」，生成一次性链接或二维码。
2. 用另一台设备，或本机独立浏览器配置文件，打开链接并加入。负责人和岗位使用独立 Cookie。岗位上报「已准备」，在总控确认在线和准备是两个独立状态。
3. 总控向该岗位发布「请核对签到名单并回报」。手机先点「确认收到」。电脑显示已确认后，手机刷新，再点「报告完成」。
4. 进入「执行记录」，查看发令、确认和完成三次动作。临时断开岗位网络，恢复后观察同步状态和已有任务；已完成的任务保持完成。
5. 切到「迎新活动」或新建活动、配置自己的岗位，用第二种场景验证活动隔离。

**手机访问**需要电脑和手机处在允许互访的网络。将 `.env` 的 `HOST` 改为 `0.0.0.0`，`PUBLIC_BASE_URL` 与 `ALLOWED_ORIGINS` 都改成电脑的实际局域网地址（含 `http://` 和端口 3000）。重启服务，从该地址登录并重新生成邀请。手机上的 localhost 指向手机自己。详细步骤见[部署与局域网手册](docs/deployment.md)。

## 开发和验收

| 根目录命令 | 用途 |
| --- | --- |
| `npm run dev` | Fastify 热重启，Vite 在 5173 提供网页并代理 API 和 WS |
| `npm run db:migrate` / `db:init` / `db:seed` | 迁移、一次性初始化负责人、载入示例活动 |
| `npm run lint` / `npm run typecheck` | ESLint 与严格 TypeScript 检查 |
| `npm test` | 状态规则、真实 SQLite、HTTP 与 WebSocket 会话测试 |
| `npm run build` | 检查类型，编译后端和浏览器静态文件 |
| `npm run test:e2e` | 构建后以两个独立浏览器上下文走完现场流程 |
| `npm run test:smoke` | 构建后在临时目录验证迁移、初始化、登录、备份及恢复 |
| `npm run db:backup -- ./activity-backup.sqlite` | 创建并检查 SQLite 一致备份，目标文件需为新文件 |
| `npm start` | Fastify 从同一个地址提供构建后的网页、API 和 WS |

开发时用 [Vite 网页](http://localhost:5173)，在只运行开发服务时也将 `PUBLIC_BASE_URL` 设为该网页来源，使邀请指向 Vite。浏览器测试优先使用 Windows 已安装的 Chrome；其他环境可运行 `npx playwright install chromium` 或设置 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`。

## 接手工程

| 维护方向 | 源码入口 | 阅读与验证 |
| --- | --- | --- |
| A 网页与需求 | [React 界面](apps/web/src/App.tsx) | [需求验收](docs/requirements.md)、[演示与测试](docs/test-plan.md) |
| B 业务与数据 | [业务事务](apps/server/src/domain/commands.ts) | [数据与状态机](docs/design.md)、[HTTP API](docs/api.md) |
| C 实时通信与交付 | [服务端连接](apps/server/src/realtime/hub.ts)、[浏览器连接](apps/web/src/realtime/connection.ts) | [协议与课程知识](docs/protocol.md)、[部署与恢复](docs/deployment.md) |

[测试实录](docs/test-report.md)记录已实测的环境和范围。[交接手册](docs/handoff.md)列出三位组员各自可演示的代码路径和后续验收条件，[路线图](docs/roadmap.md)区分基础版本和现场试用阶段。
