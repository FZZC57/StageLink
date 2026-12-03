# 系统设计

浏览器通过同一来源访问 Fastify。HTTP 负责身份、配置和查询，WebSocket 负责活动订阅和现场操作。一个 Node 进程管理连接集合，SQLite 持久化业务。公共消息契约由 Zod 在边界解析，两端从同一份 schema 推导类型。

```mermaid
flowchart LR
  A[负责人浏览器] <--> F[Fastify · HTTP / WebSocket]
  B[岗位浏览器] <--> F
  F --> S[身份与活动授权]
  S --> D[状态转换与幂等]
  D --> DB[(SQLite)]
  D --> H[已提交业务事件]
  H --> F
```

```mermaid
erDiagram
  USERS ||--o{ ACTIVITIES : owns
  ACTIVITIES ||--o{ STATIONS : includes
  ACTIVITIES ||--o{ COMMANDS : issues
  COMMANDS ||--|{ COMMAND_TARGETS : addresses
  STATIONS ||--o{ COMMAND_TARGETS : receives
  ACTIVITIES ||--o{ EVENTS : sequences
  ACTIVITIES ||--o{ REQUESTS : deduplicates
  STATIONS ||--o| INVITES : invites
  STATIONS ||--o| SESSIONS : joins
  USERS ||--o{ SESSIONS : signs_in
```

任何组织者都可以注册为负责人。注册在同一事务写入账号和首个会话。创建活动时保存当前用户的 ID 为 `activities.owner_id`，HTTP 查询、配置操作与 WebSocket 订阅均核对活动归属。每场活动由一位创建者管理。组员通过该活动的岗位邀请取得执行权限。

`commands` 存文字与首次接单期限，`command_targets` 以「指令、岗位」为主键，分别存状态、确认时间、完成时间和当前困难说明。服务端先检查全部收件岗位属于同一活动，再在一个事务中写入一条指令、每个岗位的目标行和对应事件。总控按指令编号汇总，岗位只收到分配给自己的目标和事件。数据库的两个复合外键约束指令、岗位与活动的关系。

岗位准备状态保存在岗位行。在线状态来自有效连接，重启后重新计算。岗位报「有问题」时说明的是该岗位的整体准备情况。执行中报告的困难则记录在具体指令的目标行上，两个状态分别维护。

```mermaid
stateDiagram-v2
  [*] --> PENDING
  PENDING --> ACKNOWLEDGED: 人工确认且未到期限
  PENDING --> EXPIRED: 服务端时钟达到期限
  ACKNOWLEDGED --> BLOCKED: 岗位提交困难说明
  BLOCKED --> ACKNOWLEDGED: 岗位报告恢复执行
  ACKNOWLEDGED --> COMPLETED: 人工报告完成
```

每个目标独立按上图流转。首次确认时在写事务中读取服务端时钟。若 `now >= ackDeadline`，保存过期状态、事件和拒绝结果。后台扫描同样只处理仍待确认的目标。受阻岗位可在截止时间后恢复执行并报告完成。恢复时清除当前困难说明，原说明可在执行记录中查到。另一目标仍能正常接单和完成。

```mermaid
sequenceDiagram
  participant M as 总控
  participant S as 服务端
  participant D as SQLite
  participant P as 岗位浏览器
  M->>S: publish(requestId, activityId, payload)
  S->>D: 核验授权、查询请求键
  S->>D: 同一事务提交任务、目标、事件、业务结果
  S-->>P: 可见事件与权威快照
  S-->>M: 更新后的快照及请求结果
  P->>S: 人工 ack，使用新的 requestId
  S->>D: 提交确认时间及事件
  S-->>M: 更新后的进度
```

请求主键为活动、操作者和 requestId。指纹包含操作类型和规范化的载荷字段。同键同内容重放既有结果，同键不同内容拒绝。历史回复用于结束对应请求的等待；客户端对业务状态的显示取自快照。首次写事务失败会回滚。若提交后进程退出，靠已持久化的结果和重连读取恢复。现实里的签到核对等工作仍由人负责。

SQLite 启用外键与 WAL。迁移以 `PRAGMA user_version` 记录版本，每个版本独立提交。第 2 版迁移保留旧目标的状态和回执时间，并为其初始化空困难说明。旧单岗发布仍使用原指纹核实结果。同步调用的读事务取得同一时点的任务、岗位、事件及活动水位。当前实现的单进程、同步数据库读取是同步衔接成立的前提，拆分进程或改用异步查询时需要重新设计订阅屏障。
