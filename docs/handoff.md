# 小组交接

以下是后续维护和演示责任，不代表三位组员的实际开发经历。演示前各自跑一遍 README，变更协议时一起检查两端。

| 模块 | 从哪里开始阅读 | 下一项可验收的工作 |
| --- | --- | --- |
| A 网页、需求与使用手册 | apps/web/src/App.tsx → features/Access、Activities、Room、Stations、Tasks、Records。realtime/connection 把连接状态和提交结果送给页面。 | 用真机验证扫码、软键盘、锁屏恢复和弱网提示；记录设备/版本和复现步骤，补一条对应浏览器测试及说明。完成条件为核心操作可触控且始终能辨别人工回执状态。 |
| B 业务、权限与数据 | apps/server/src/modules/http.ts → auth.ts / activities.ts；domain/commands.ts → persistence/store.ts、schema.ts。 | 设计取消或异常报告的合法转换、事务与幂等结果；补迁移和受控时钟测试。跨活动和重复请求用例继续通过，旧库可升级。 |
| C 通信、部署与故障验证 | packages/contracts/src/index.ts → server/src/realtime/hub.ts → web/src/realtime/connection.ts，再读 tests/integration 和 deploy。 | 采集多设备的推送、重连、后台恢复数据。若引入增量流，写清授权游标和过期回退，验证漏推送后状态集合等同于服务端新快照。 |

**可用于答辩的三段操作。** A 用两个不同活动配置同一个界面，在手机视口完成岗位操作。B 展示截止时刻和幂等冲突测试，并解释为什么业务事件、请求结果、目标状态一起提交。C 保持两个标签页在线，断开一个，展示在线集合和重连后的权威视图。说清 TCP 和 WebSocket 底层由运行时/库提供，现场消息语义、授权、状态恢复由工程实现。

## v0.2 代码审查与答辩

下表是审查路径，实际贡献以各人的提交 diff 和测试为准，不把模块分工当作开发历史。

| 阅读方向 | 原有限制 → 改动位置 → 验证证据 |
| --- | --- |
| A 页面与使用流程 | 原「目标岗位」为单选；[Tasks.tsx](../apps/web/src/features/Tasks.tsx)改为多选，单选仍发送旧字段，总控以明确的 `(commandId, stationId)` 组合标识每条回执；[Room.tsx](../apps/web/src/features/Room.tsx)按目标统计「待确认回执」。[浏览器测试](../tests/browser/field-workflow.spec.ts)证明签到岗完成时引导岗待确认，刷新后两行不混淆，并保留原单岗位流程。 |
| B 业务事务与数据 | 数据库已有一对多关系，原 publish 只插入一个目标；[commands.ts](../apps/server/src/domain/commands.ts)先校验全部岗位，再在一个事务内创建指令、所有目标、逐岗事件和结果。[领域测试](../tests/domain/multi-station.test.ts)证明无效目标不会部分发布，第二目标/事件写失败整笔回滚，各岗独立完成或过期。 |
| C 协议与故障恢复 | 原协议只有 stationId；[公共契约](../packages/contracts/src/index.ts)新增互斥的 stationIds，限制数量与重复；[commands.ts](../apps/server/src/domain/commands.ts)规范化发布指纹并兼容旧请求。[集成测试](../tests/integration/multi-station.test.ts)证明丢回复重启后原编号仍只有一条指令、每岗一条目标，快照/记录/推送按岗位隔离；浏览器用例覆盖刷新后的核实与人工重试。 |

答辩时应能解释三个设计决定：

1. **公共指令与岗位回执分开保存。** 文字和期限属于 commands，状态与时间属于 command_targets；同一条指令允许签到岗完成、引导岗待确认。多岗位分发本身复用现有复合主键和外键，不需复制指令或改表；后续人员模型的迁移另行追加，总控行标识也必须包含岗位。
2. **全目标预校验与提交后广播。** 业务拒绝本身要持久化为请求结果，所以在写任何指令或目标前验证整个目标集合；数据库失败则回滚指令、目标、事件、活动水位和请求。每岗一条事件沿用原授权过滤，提交后才让浏览器看见变化。
3. **用原请求识别一次发布，用规范化目标集合判断内容。** 排序后的目标、文字和期限参与指纹；目标重排、省略/null 期限及单元素新旧字段等价，变更内容则冲突。原编号重试只返回已存结果，兼容旧库指纹；岗位的操作范围始终来自服务端会话，不能通过载荷指定其他岗位。

## 人员邀请与到岗的审查路径

原模型每岗只有一份邀请、一份岗位会话，无法区分同岗工作人员，也不能用岗位准备或连接数表示人员到岗。本轮新增人员身份，保留按岗位协作的任务模型。

| 阅读方向 | 改动位置与验收重点 |
| --- | --- |
| A 逐人分发与总控人数 | [Stations.tsx](../apps/web/src/features/Stations.tsx)按岗批量生成人员邀请、逐人补发；[Access.tsx](../apps/web/src/features/Access.tsx)填写姓名或称呼；[Tasks.tsx](../apps/web/src/features/Tasks.tsx)本人确认到岗及名单；[Room.tsx](../apps/web/src/features/Room.tsx)统计总已到/应到，岗位在线单独显示。用 README 的 20 位工作人员分岗例子解释一份邀请为什么只交给一人。 |
| B 人员、会话与兼容迁移 | [schema.ts](../apps/server/src/persistence/schema.ts)追加 station_members 和成员级邀请/会话约束；[staff.ts](../apps/server/src/modules/staff.ts)原子新增或补发；[auth.ts](../apps/server/src/modules/auth.ts)兑换只替换本人成员会话。[人员领域测试](../tests/domain/staff.test.ts)验证旧 Cookie、旧 actorId/请求、未用邀请 hash/expiry 保留，旧到岗不推断。 |
| C 到岗事务与身份边界 | [公共契约](../packages/contracts/src/index.ts)增加 arrive 和人员快照；[commands.ts](../apps/server/src/domain/commands.ts)用 session.actorId 确认本人首次到岗；[activities.ts](../apps/server/src/modules/activities.ts)由持久化成员行统计，到岗事件提交后通知。[人员集成测试](../tests/integration/staff.test.ts)验证重试、重启、断线和跨岗隔离。 |

答辩时说明这三个区别：

1. **人员到岗、岗位在线与岗位任务回执各有依据。** 到岗来自本人手动确认并持久化；在线来自有效连接；任务完成来自 command_targets 的岗位状态。一个岗位有八个人时，到岗可以是 6/8，在线仍只是一个岗位，任务仍只有该岗一条回执。
2. **新增人员与给原人员补发不能混用。** 新邀请增加一个成员名额；补发保留成员 ID、人数及首次到岗时间。补发只换未用 token，兑换时才替换本人的旧设备会话，不影响同岗其他人。
3. **个人身份隔离请求，岗位身份共享工作。** actorId 是成员 ID，请求结果与 arrive 对象按本人隔离；stationId 决定可见岗位、任务和本站名单。迁移让旧会话成员 ID 等于原 stationId，维持原请求键，历史到岗仍为空，避免伪造记录。

更改消息字段先改公共契约，再改生产者和消费者。给数据库增加表或字段须追加迁移并验证升级，不要修改已发布版本的迁移。源码提交时排除 .env、数据库、会话、邀请链接和包含登录信息的浏览器 trace。
