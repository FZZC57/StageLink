# 小组交接

## 建议分工

A、B、C 是后续维护和复测的建议分工，具体人选由小组确认。

| 方向 | 主要代码 | 复测方法 |
| --- | --- | --- |
| A　页面与交互 | [岗位总览](../apps/web/src/features/StationOverview.tsx)、[发令](../apps/web/src/features/Tasks.tsx)、[回执名单](../apps/web/src/features/TaskList.tsx) | 让两名同岗成员使用相同称呼。负责人按短编号给其中一人发令，核对回执后再单独呼叫此人。[浏览器用例](../tests/browser/duplicate-names.spec.ts) |
| B　业务与数据 | [邀请与补发](../apps/server/src/modules/staff.ts)、[指令事务](../apps/server/src/domain/commands.ts)、[数据库迁移](../apps/server/src/persistence/store.ts) | 把同一条指令发给两个岗位。第一个岗位完成后，负责人给第二个岗位发替代指令。检查第一个岗位的完成记录和导出表中的变更原因。[多岗测试](../tests/domain/multi-station.test.ts)及[复盘测试](../tests/browser/recap.spec.ts) |
| C　网络与部署 | [任务连接](../apps/server/src/realtime/hub.ts)、[重连与查回结果](../apps/web/src/realtime/connection.ts)、[语音转发](../apps/server/src/realtime/voice.ts) | 分别模拟断网和只丢发令回复，核对重连后的任务数与请求编号。另测语音断开后能否继续提交任务。[断网](../tests/browser/mobile-reconnect.spec.ts)、[丢回复](../tests/browser/result-lookup.spec.ts)、[语音](../tests/integration/voice.test.ts) |

## 容易混淆的记录

- **补发与换人。** 补发沿用原成员 ID 和首次到岗时间。本人在新设备兑换后，旧设备的会话才失效。换人会给接替者分配新 ID，原回执留在原成员名下。
- **到岗与准备。** 手动确认到岗或上报岗位「已准备」都能记录操作者本人的首次到岗时间。此后掉线或将岗位改为「有问题」都不会清除到岗记录。旧库升级时，单凭历史岗位状态无法推断个人到岗时间。
- **任务进度与个人回执。** 指令正文和期限保存在 `commands`。每个目标岗位在 `command_targets` 中各有一条进度记录，每位收件人的确认时间另存于 `command_member_receipts`。岗位已完成时，仍可能有人未回执。
- **重试与重新发布。** 回复丢失时先按原 `requestId` 查结果。若需重试，沿用原编号和内容。服务端按活动和操作人核对请求，目标顺序变化不影响结果，同一编号改发其他内容会被拒绝。

## 修改协议或数据库

消息字段在[共享协议](../packages/contracts/src/index.ts)中定义。修改后同时核对 HTTP 和 WebSocket 两个入口的权限与参数校验。多岗发令要先校验全部目标，业务变更、事件和请求结果在同一事务内提交，提交后再推送。

数据库结构变更要追加迁移。用[旧库升级测试](../tests/domain/staff.test.ts)复核有效会话、未用邀请和原请求结果。提交前排除本机配置、数据库、有效邀请链接和带登录信息的浏览器记录。
