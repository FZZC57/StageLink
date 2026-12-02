# 小组交接

以下是后续维护和演示责任，不代表三位组员的实际开发经历。演示前各自跑一遍 README，变更协议时一起检查两端。

| 模块 | 从哪里开始阅读 | 下一项可验收的工作 |
| --- | --- | --- |
| A 网页、需求与使用手册 | apps/web/src/App.tsx → features/Access、Activities、Room、Stations、Tasks、Records。realtime/connection 把连接状态和提交结果送给页面。 | 用真机验证扫码、软键盘、锁屏恢复和弱网提示；记录设备/版本和复现步骤，补一条对应浏览器测试及说明。完成条件为核心操作可触控且始终能辨别人工回执状态。 |
| B 业务、权限与数据 | apps/server/src/modules/http.ts → auth.ts / activities.ts；domain/commands.ts → persistence/store.ts、schema.ts。 | 设计取消或异常报告的合法转换、事务与幂等结果；补迁移和受控时钟测试。跨活动和重复请求用例继续通过，旧库可升级。 |
| C 通信、部署与故障验证 | packages/contracts/src/index.ts → server/src/realtime/hub.ts → web/src/realtime/connection.ts，再读 tests/integration 和 deploy。 | 采集多设备的推送、重连、后台恢复数据。若引入增量流，写清授权游标和过期回退，验证漏推送后状态集合等同于服务端新快照。 |

**可用于答辩的三段操作。** A 用两个不同活动配置同一个界面，在手机视口完成岗位操作。B 展示截止时刻和幂等冲突测试，并解释为什么业务事件、请求结果、目标状态一起提交。C 保持两个标签页在线，断开一个，展示在线集合和重连后的权威视图。说清 TCP 和 WebSocket 底层由运行时/库提供，现场消息语义、授权、状态恢复由工程实现。

更改消息字段先改公共契约，再改生产者和消费者。给数据库增加表或字段须追加迁移并验证升级，不要修改已发布版本的迁移。源码提交时排除 .env、数据库、会话、邀请链接和包含登录信息的浏览器 trace。
