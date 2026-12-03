# StageLink 校园活动执行协同平台

StageLink 供活动负责人和现场岗位用浏览器协作。负责人配置活动与岗位，一次向一个或多个岗位下达文字指令；各岗位独立上报准备情况、人工确认收到指令，随后报告完成。总控可以在另一台设备上看见每个岗位的进展和执行记录。MUST 校园是计划中的首个验证环境，两场内置活动均为虚构课程示例。

v0.2 本轮增加多岗位发令，复用现有数据库和断线后的全量快照、原请求核实机制。单岗位发令和旧 `stationId` 消息继续可用。

## 在 Windows 上启动，让电脑和手机一起使用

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
npm run start:lan
```

电脑和手机先连接同一个允许设备互访的 Wi-Fi。`start:lan` 在只有一个可用私有 IPv4 时自动选择，监听局域网接口，并在终端显示手机访问地址，例如 `http://192.168.1.5:3000`；以你本次终端显示的实际地址为准。在电脑浏览器用这个地址登录，再到「岗位与邀请」生成新的链接或二维码，手机扫码加入。保持终端运行。手机上的 `localhost` 指向手机自身，不能作为电脑服务的扫码地址。

下次使用只需 `npm run start:lan`；更换 Wi-Fi 或电脑地址变化后，停止旧进程，重新运行，再从新的地址登录并重新生成邀请。已有 `.env` 时沿用原文件。迁移按版本执行，重复初始化负责人会保留现有账户并报错。示例种子只在显式调用时运行，重复执行按种子标识跳过。

macOS/Linux 同样在根目录运行 npm 命令，用 `cp .env.example .env` 复制配置。在 Bash 中执行 `read -rs -p '设置负责人口令: ' ADMIN_PASSWORD; export ADMIN_PASSWORD ADMIN_USERNAME=dispatch`，完成初始化后 `unset ADMIN_PASSWORD`。原生 SQLite 模块优先采用预构建二进制，如所在平台需本机编译，请准备 Python、C++ 构建工具和与 Node 对应的开发头文件。

检测到多个候选地址时，助手会列出地址并要求用 `LAN_IP` 选择手机所在网络。PowerShell 使用 `$env:LAN_IP='192.168.1.5'; npm run start:lan`，Bash/zsh 使用 `LAN_IP=192.168.1.5 npm run start:lan`，把示例 IP 换成本机当前 Wi-Fi 的地址；没有可用地址时先连接网络。只在本机使用或沿用已有部署配置时仍运行 `npm start`；它按既有配置启动，不自动选择局域网地址。公网 HTTPS 部署见[部署手册](docs/deployment.md)。

## 五分钟演示

1. 按上述局域网方式启动，负责人从终端显示的地址登录，打开「校园讲座」。在「岗位与邀请」添加或选择「签到岗」与「引导岗」，分别生成一次性链接或二维码。以下操作为虚构课程演示。
2. 用两台设备，或两个独立浏览器配置文件，分别打开岗位链接并加入。负责人和各岗位使用独立 Cookie。岗位上报「已准备」，在总控确认在线和准备是两个独立状态。
3. 返回「现场总览」，在「目标岗位（可多选）」同时勾选签到岗和引导岗，一次发布「请确认入口准备情况」。总控显示同一内容的两条岗位回执，「待确认回执」为 2。只勾选一个岗位即可沿用单岗位流程；每次最多选择 50 个岗位。
4. 签到岗先点「确认收到」，刷新后再点「报告完成」。总控应显示签到岗已完成、引导岗仍待确认，「待确认回执」为 1；引导岗页面只显示自己的任务和记录。进入「执行记录」，查看两个岗位各自的发布记录以及签到岗的确认、完成记录。
5. 切到「迎新活动」或新建活动、配置自己的岗位，用第二种场景验证活动隔离。

发布后若提示「结果待核实」，恢复连接后使用「核实结果」或「用原请求重试」，不要重新填写再发一次。原请求无论核实或重试，都指向同一个 `commandId` 和各岗位的一条目标记录。岗位临时断网再恢复后，以同步得到的状态为准，已完成的回执保持完成。

**手机打不开时**，先在手机浏览器访问终端显示地址的 `/api/health`，例如 `http://192.168.1.5:3000/api/health`，应看到 `{"ok":true}`。若打不开，检查手机是否仍走移动数据、两台设备是否处于访客 Wi-Fi 或被 AP 隔离，以及电脑是否允许该服务端口的入站连接；不要直接关闭整个防火墙。若健康接口可访问但旧二维码不行，回到电脑从当前局域网地址重新登录、重新生成邀请。回环地址的邀请页面会提示仅本机可用，不生成供手机扫描的二维码。详细排查见[部署与局域网手册](docs/deployment.md)。

## 开发和验收

| 根目录命令 | 用途 |
| --- | --- |
| `npm run dev` | Fastify 热重启，Vite 在 5173 提供网页并代理 API 和 WS |
| `npm run db:migrate` / `db:init` / `db:seed` | 迁移、一次性初始化负责人、载入示例活动 |
| `npm run lint` / `npm run typecheck` | ESLint 与严格 TypeScript 检查 |
| `npm test` | 状态规则、真实 SQLite、HTTP 与 WebSocket 会话测试 |
| `npm run build` | 检查类型，编译后端和浏览器静态文件 |
| `npm run test:e2e` | 构建后以独立浏览器上下文验证单岗位、多岗位独立回执及丢回复重试 |
| `npm run test:smoke` | 构建后在临时目录验证迁移、初始化、登录、备份及恢复 |
| `npm run db:backup -- ./activity-backup.sqlite` | 创建并检查 SQLite 一致备份，目标文件需为新文件 |
| `npm run start:lan` | 识别电脑私有 IPv4，提供手机访问地址并用于岗位邀请；先运行 build |
| `npm start` | 按原配置提供构建后的网页、API 和 WS，适用于本机或已有部署 |

开发时用 [Vite 网页](http://localhost:5173)，在只运行开发服务时也将 `PUBLIC_BASE_URL` 设为该网页来源，使邀请指向 Vite。浏览器测试优先使用 Windows 已安装的 Chrome；其他环境可运行 `npx playwright install chromium` 或设置 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`。

## 接手工程

| 维护方向 | 源码入口 | 阅读与验证 |
| --- | --- | --- |
| A 网页与需求 | [React 界面](apps/web/src/App.tsx) | [需求验收](docs/requirements.md)、[演示与测试](docs/test-plan.md) |
| B 业务与数据 | [业务事务](apps/server/src/domain/commands.ts) | [数据与状态机](docs/design.md)、[HTTP API](docs/api.md) |
| C 实时通信与交付 | [服务端连接](apps/server/src/realtime/hub.ts)、[浏览器连接](apps/web/src/realtime/connection.ts) | [协议与课程知识](docs/protocol.md)、[部署与恢复](docs/deployment.md) |

[测试实录](docs/test-report.md)记录已实测的环境和范围。[交接手册](docs/handoff.md)列出三位组员各自可演示的代码路径和后续验收条件，[路线图](docs/roadmap.md)区分基础版本和现场试用阶段。
