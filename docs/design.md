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

`commands` 存一条指令的公共文字与首次接单期限，`command_targets` 以 `(command_id, station_id)` 为主键单独存状态、确认时间和完成时间。两个复合外键确保指令和目标岗位属于同一活动。v0.1 的发布入口只接受一个目标；v0.2 复用这组一对多关系，一次建立一条指令和每个所选岗位的一条目标记录，无需数据库迁移。准备状态保存在岗位行，在线状态来自有效连接，重启后重新计算。

发布前在同一立即写事务内核验负责人、活动、全部目标及期限；任一岗位不存在或属于其他活动，保存整次拒绝的请求结果，指令、目标和发布事件均不写入。目标全部合法后，才写入指令、所有目标、每岗一条发布事件和成功结果。数据库中途写入失败时整笔事务回滚，活动水位也一起回滚；提交后才广播。逐岗事件沿用 `stationId` 可见性过滤，岗位不会收到其他目标的身份或回执。

```mermaid
stateDiagram-v2
  [*] --> PENDING
  PENDING --> ACKNOWLEDGED: 人工确认且未到期限
  PENDING --> EXPIRED: 服务端时钟达到期限
  ACKNOWLEDGED --> COMPLETED: 人工报告完成
```

上述状态机独立作用于每条目标记录。在立即写事务中读取服务端时钟。首次确认时，若 `now >= ackDeadline`，保存本岗位过期状态、事件和拒绝结果；后台扫描同样只处理仍待确认的目标。已确认的岗位保留完成入口，其他岗位仍可保持待确认或变为过期。重复确认或完成不会再写一条业务事件。

总控快照的 `tasks` 每行是一条岗位回执，同一个 `id`（指令 ID）可以出现多次。页面用 `JSON.stringify([task.id, task.stationId])` 作为行标识，显示岗位名并按目标行统计「待确认回执」。岗位快照、执行记录和事件均由会话绑定的岗位过滤；确认与完成只提交 `commandId`，服务端用会话的 `stationId` 查找并更新目标，不接受客户端替换岗位。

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

请求主键为活动、操作者和 requestId。指纹包含操作类型和规范化的载荷字段。发布目标先按 ID 排序，省略期限等价于 `null`；单元素 `stationIds` 与旧 `stationId` 等价。重复岗位在协议边界拒绝，不能靠去重掩盖无效输入。读旧请求时兼容 v0.1 对省略期限的旧指纹，保留升级前请求的核实与重试能力。同键同内容重放既有结果，不新增指令、目标或事件；同键改变目标集合、文字或期限则拒绝。历史回复用于结束对应请求的等待；客户端对业务状态的显示取自快照。首次写事务失败会回滚。若提交后进程退出，靠已持久化的结果和重连读取恢复。现实里的签到核对等工作仍由人负责。

SQLite 启用外键与 WAL。迁移以 `PRAGMA user_version` 记录版本，每个版本独立提交。同步调用的读事务取得同一时点的任务、岗位、事件及活动水位。当前实现的单进程、同步数据库读取是同步衔接成立的前提，拆分进程或改用异步查询时需要重新设计订阅屏障。
