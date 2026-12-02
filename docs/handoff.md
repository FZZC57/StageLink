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

1. **公共指令与岗位回执分开保存。** 文字和期限属于 commands，状态与时间属于 command_targets；同一条指令允许签到岗完成、引导岗待确认。复用现有复合主键和外键，无需为多岗位复制指令或迁移旧库；总控行标识也必须包含岗位。
2. **全目标预校验与提交后广播。** 业务拒绝本身要持久化为请求结果，所以在写任何指令或目标前验证整个目标集合；数据库失败则回滚指令、目标、事件、活动水位和请求。每岗一条事件沿用原授权过滤，提交后才让浏览器看见变化。
3. **用原请求识别一次发布，用规范化目标集合判断内容。** 排序后的目标、文字和期限参与指纹；目标重排、省略/null 期限及单元素新旧字段等价，变更内容则冲突。原编号重试只返回已存结果，兼容旧库指纹；岗位的操作范围始终来自服务端会话，不能通过载荷指定其他岗位。

更改消息字段先改公共契约，再改生产者和消费者。给数据库增加表或字段须追加迁移并验证升级，不要修改已发布版本的迁移。源码提交时排除 .env、数据库、会话、邀请链接和包含登录信息的浏览器 trace。
