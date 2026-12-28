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
  COMMAND_TARGETS ||--o{ COMMAND_MEMBER_RECEIPTS : tracks
  STATION_MEMBERS ||--o{ COMMAND_MEMBER_RECEIPTS : acknowledges
  ACTIVITIES ||--o{ EVENTS : sequences
  ACTIVITIES ||--o{ REQUESTS : deduplicates
  STATIONS ||--o{ STATION_MEMBERS : assigns
  STATION_MEMBERS ||--o| INVITES : invites
  STATION_MEMBERS ||--o| SESSIONS : joins
  USERS ||--o{ SESSIONS : signs_in
```

活动组织者注册负责人账号，注册事务写入账号和首个会话。创建活动时保存当前用户的 ID 为 `activities.owner_id`，HTTP 查询、配置操作与 WebSocket 订阅均核对活动归属。每场活动由一位创建者管理。负责人按工作职责设置岗位，通过个人邀请给承担相应职责的现场工作人员授予执行权限。

`commands` 存一条指令的公共文字与首次接单期限，`command_targets` 以 `(command_id, station_id)` 为主键单独存状态、确认时间和完成时间。两个复合外键确保指令和目标岗位属于同一活动。v0.1 的发布入口只接受一个目标；v0.2 多岗位发令复用这组一对多关系，一次建立一条指令和每个所选岗位的一条目标记录，该项改动不需要迁移。人员邀请则通过后续迁移新增 `station_members`，不把人员扩展为更多任务目标。

`station_members` 每行代表一个受邀的岗位成员，保存所属岗位、姓名或称呼、邀请时间和首次确认到岗时间；一岗可以有多人。一份一次性邀请绑定一个成员，批量生成 1–100 份邀请就在该岗位新增相应人数。已兑换、未兑换或邀请过期的成员都仍属于应到名单；邀请期限只控制能否加入，不自动删除成员。为同一成员补发只替换该成员的未用邀请，兑换成功后才替换其旧设备会话；不新增人数、不清除到岗时间，也不影响同岗其他成员。

成员会话的 `actorId` 是成员 ID，`stationId` 是所属岗位。每个目标岗位共享一份执行进度，个人确认另按指令、岗位和成员记录。发布时固定目标岗位的收件名额。换人事务给原成员写入 `replaced_at`，撤销其邀请和会话，再为接班人创建新成员及邀请。当前名单、到岗统计和新指令的收件人只取在册成员。旧成员行保留首次到岗时间，也供历史指令查询原收件人和回执归属。

工作人员点击「确认本人到岗」时，服务端从会话确定身份，在写事务中保存首次 `arrivedAt`、事件与请求结果。这个操作保留原有岗位情况。上报岗位「已准备」时，若操作者本人还未到岗，服务端在同一事务中补记其首次到岗时间，同岗其他人的记录不变。后续改为「未准备」或「有问题」、重复确认、掉线与重连都保留首次时间。

`attendance` 按在用岗位统计在册名额和已记录首次到岗的人数。负责人总览把各岗数据分别相加，得到全场应到和已到人数。展开岗位可查看 `staff` 名单和每条指令的个人回执。

发布前在同一立即写事务内核验负责人、活动、全部目标及期限。任一岗位不存在或属于其他活动，服务端保存拒绝结果，指令、目标和发布事件均不写入。点名时只接受已加入且仍在册的成员，并按成员所属岗位建立目标。目标全部合法后，才写入指令、所有目标、个人回执名单、每岗一条发布事件和成功结果。数据库中途写入失败时整笔事务回滚，活动序号也一起回滚。提交后才推送。工作人员只收到本岗的事件，点名任务还须核对其是否为收件人。

```mermaid
stateDiagram-v2
  [*] --> PENDING
  PENDING --> ACKNOWLEDGED: 首次确认（无期限或未到期）
  PENDING --> EXPIRED: 达到接单期限仍未确认
  ACKNOWLEDGED --> BLOCKED: 岗位提交困难说明
  BLOCKED --> ACKNOWLEDGED: 岗位报告恢复执行
  ACKNOWLEDGED --> COMPLETED: 人工报告完成
  PENDING --> CANCELLED: 负责人取消或替代
  ACKNOWLEDGED --> CANCELLED: 负责人取消或替代
  BLOCKED --> CANCELLED: 负责人取消或替代
```

每个岗位目标独立按上图流转。首次确认时在写事务中读取服务端时钟。若设有期限且 `now >= ackDeadline`，保存过期状态、事件和拒绝结果。后台扫描同样只处理仍待确认的目标。受阻岗位可在截止时间后恢复执行并报告完成。恢复时清除当前困难说明，原说明可在执行记录中查到。另一目标仍能正常接单和完成。

改令时，服务端先结算已到期限的待确认目标，再取消在用岗位中仍待确认、已确认或受阻的目标。已完成、已过期或已归档的结果保留。`CANCELLED` 是查询时根据 `cancelled_targets` 得到的显示状态，原目标的进度和个人回执仍可追溯。`command_revisions` 保存原因和可选的替代指令编号。替代指令另建目标，从待确认开始。替代点名任务时，只保留受影响岗位中仍在册的原收件人。

快照中的 `tasks` 每行对应一条指令的一个目标岗位。总控按岗位展开指令，在同一条指令下同时查看共享执行进度与个人回执。岗位成员只看到本站的任务与本人的个人回执条目。确认和完成只提交 `commandId`，岗位和成员归属由服务端会话决定。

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

请求主键为活动、操作者和 requestId，岗位操作者如今是具体成员。指纹包含操作类型和规范化的载荷字段。发布目标先按 ID 排序，省略期限等价于 `null`；单元素 `stationIds` 与旧 `stationId` 等价。重复岗位在协议边界拒绝，不能靠去重掩盖无效输入。读旧请求时兼容 v0.1 对省略期限的旧指纹，保留升级前请求的核实与重试能力。同键同内容重放既有结果，不新增指令、目标或事件；同键改变目标集合、文字或期限则拒绝。历史回复用于结束对应请求的等待；客户端对业务状态的显示取自快照。首次写事务失败会回滚。若提交后进程退出，靠已持久化的结果和重连读取恢复。现实里的签到核对等工作仍由人负责。

SQLite 启用外键与 WAL。迁移以 `PRAGMA user_version` 记录版本，待执行步骤和版本号在同一写事务内提交。两个分支都曾发布编号为 2 的不同数据库结构。合并后的迁移补齐已有数据库缺少的结构，保留困难说明、回执时间和人员到岗记录。人员迁移将旧岗位会话关联到 `memberId = stationId` 的成员，保留 Cookie 摘要、会话期限和旧 actorId，使原会话及已持久化的幂等请求继续有效。旧成员的 `invitedAt = 0` 表示历史时间未知，`arrivedAt` 保持空，不能从「已准备」或历史在线推断到岗。每份旧未用邀请另建一位受邀成员，保留其 token 摘要和原到期时间，避免把后来兑换邀请的人与原会话成员合成一人。

同步调用的读事务取得同一时点的任务、岗位、人员、到岗统计、事件及活动水位。当前实现的单进程、同步数据库读取是同步衔接成立的前提，拆分进程或改用异步查询时需要重新设计订阅屏障。
