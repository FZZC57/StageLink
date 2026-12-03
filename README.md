# StageLink 校园活动执行协同平台

StageLink 供活动负责人和现场岗位用浏览器协作。负责人配置活动和岗位，可以把同一条文字指令发给多个岗位，在一张指令卡里查看各岗的确认、困难说明和完成进度。岗位人员可在手机上接单，遇到困难时留下说明，解决后恢复执行。MUST 校园是计划中的首个验证环境，两场内置活动均为虚构课程示例。

## 在 Windows 上启动

使用 **Node.js 22 LTS（22.14 或更新的 22.x）** 和随附 npm。首次在项目根目录运行以下 PowerShell 命令。

```powershell
npm ci
if (-not (Test-Path -LiteralPath .env)) { Copy-Item .env.example .env }
npm run build
npm start
```

打开[本机工作台](http://localhost:3000)，第一次使用时点击「注册负责人账号」，自选用户名和密码。注册成功后直接新建活动。以后用同一账号登录即可查看自己的活动。岗位人员从负责人发来的一次性链接或二维码加入。

服务启动时自动建库并执行迁移，下次只需 `npm start`。已有账号（含此前初始化的 `dispatch`）可继续登录。每场活动归创建者管理，新注册的负责人从空工作台开始。课程演示如需两场虚构活动，在 PowerShell 设置 `$env:ADMIN_USERNAME = '你的演示用户名'` 后执行 `npm run db:seed`。同一数据库的演示数据只载入一次。

macOS/Linux 同样在根目录运行 npm 命令。首次配置时用 `cp -n .env.example .env` 复制配置。原生 SQLite 模块优先采用预构建二进制，如所在平台需本机编译，请准备 Python、C++ 构建工具和与 Node 对应的开发头文件。

## 五分钟演示

1. 负责人在 `/` 登录，新建一场虚构讲座。创建后直接进入「岗位与邀请」，添加「入口签到」和「会场协调」。也可以打开内置「校园讲座」使用已有岗位。
2. 分别生成两个岗位的一次性邀请。第一个点「在新标签页打开」并加入，负责人可继续使用原标签页。第二个岗位用另一部手机或另一个浏览器配置文件加入。一个浏览器配置文件同时保留一个负责人身份和一个岗位身份。有效会话可从 `/` 和 `/station` 分别重开。
3. 两个岗位上报「已准备」。负责人进入「现场总览」，在「发布指令」选「多岗位」，勾选两岗，发布「请核对本岗领到的签到表和文具数量」。
4. 两岗各自点「确认收到」。让会场先「报告完成」，入口先点「报告困难」，填写「缺一份签到表」并提交。负责人可在同一张卡上看到完成 1/2 和入口的困难说明。
5. 入口收到补充物资后点「恢复执行」，办完再点「报告完成」。负责人查看完成 2/2，再到「执行记录」查看各岗发令、确认、求助、恢复和完成的过程。

**手机访问**需要电脑和手机处在允许互访的网络。将 `.env` 的 `HOST` 改为 `0.0.0.0`，`PUBLIC_BASE_URL` 改为电脑当前的局域网来源（含 `http://` 和端口 3000），在 `ALLOWED_ORIGINS` 中添加该来源。电脑继续用 localhost 登录时，也保留它原来的来源。重启服务，先用手机浏览器访问局域网地址的 `/api/health`，看到 `{"ok":true}` 后重新生成邀请并扫码。详细步骤见[部署与局域网手册](docs/deployment.md)。

## 开发和验收

| 根目录命令 | 用途 |
| --- | --- |
| `npm run dev` | Fastify 热重启，Vite 在 5173 提供网页并代理 API 和 WS |
| `npm run db:migrate` / `db:init` / `db:seed` | 手动迁移、可选的首账号预置、为指定演示账号载入示例 |
| `npm run lint` / `npm run typecheck` | ESLint 与严格 TypeScript 检查 |
| `npm test` | 状态规则、真实 SQLite、HTTP 与 WebSocket 会话测试 |
| `npm run build` | 检查类型，编译后端和浏览器静态文件 |
| `npm run test:e2e` | 构建后验证同浏览器双角色、跨浏览器现场流程及异常恢复 |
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

2026 年 12 月 2 日的英文需求规格保留了 v0.1 的初始范围，可[阅读 PDF](output/pdf/StageLink-Requirements.pdf) 或将 [Overleaf 源码包](output/StageLink-Overleaf.zip)导入 Overleaf 并用 XeLaTeX 编译。[可编辑源码](docs/specification/main.tex)随仓库维护。当前版本的注册、多岗位发令和困难回报以[功能验收范围](docs/requirements.md)为准。
