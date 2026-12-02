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

`commands` 存文字与首次接单期限，`command_targets` 以「指令、岗位」为主键单独存状态、确认时间和完成时间。两个复合外键确保指令和目标岗位属于同一活动。首版每次只选择一个目标。准备状态保存在岗位行，在线状态来自有效连接，重启后重新计算。

```mermaid
stateDiagram-v2
  [*] --> PENDING
  PENDING --> ACKNOWLEDGED: 人工确认且未到期限
  PENDING --> EXPIRED: 服务端时钟达到期限
  ACKNOWLEDGED --> COMPLETED: 人工报告完成
```

在立即写事务中读取服务端时钟。首次确认时，若 `now >= ackDeadline`，保存过期状态、事件和拒绝结果；后台扫描同样只处理仍待确认的目标。已确认的指令保留完成入口。重复确认或完成不会再写一条业务事件。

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

SQLite 启用外键与 WAL。迁移以 `PRAGMA user_version` 记录版本，每个版本独立提交。同步调用的读事务取得同一时点的任务、岗位、事件及活动水位。当前实现的单进程、同步数据库读取是同步衔接成立的前提，拆分进程或改用异步查询时需要重新设计订阅屏障。
