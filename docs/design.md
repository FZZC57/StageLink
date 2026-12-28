# 系统设计

负责人和工作人员都通过浏览器使用 StageLink。登录、邀请和记录查询走 HTTP。指令与回执走 `/ws`，对讲另用 `/ws/voice`。同一个 Node.js 进程维护这两类连接。SQLite 保存指令、回执和操作记录，语音只做实时转发。

## 指令从哪里来，又发给谁

下图展示一次现场操作的处理路径。客户端和服务端共用 [Zod 消息定义](../packages/contracts/src/index.ts)。服务端先检查请求者的身份和活动权限，数据库提交成功后再通知有权看到这次变化的浏览器。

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

## 活动、岗位和个人回执

每场活动归一名负责人管理，`activities.owner_id` 保存创建者的 ID。工作人员通过个人邀请加入岗位。下图列出与发令和回执有关的主要表。负责人会话关联用户，工作人员会话关联岗位成员。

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
  STATION_MEMBERS |o--o| SESSIONS : joins
  USERS |o--o{ SESSIONS : signs_in
```

假设负责人向主持岗和音响岗发出同一条指令。主持岗已接单，音响岗还在等人确认。负责人还要知道主持岗的两名工作人员中谁没回复。数据库分三层记录这些信息。

| 表 | 一行记录什么 |
| --- | --- |
| `commands` | 一条指令的内容和首次接单期限，两个岗位共用同一个指令 ID。 |
| `command_targets` | 一个岗位对这条指令的执行状态、接单时间和完成时间。主键是 `(command_id, station_id)`，两个复合外键保证指令和岗位属于同一场活动。 |
| `command_member_receipts` | 一位收件人的个人确认时间。因此即使主持岗已经接单，负责人仍能查到同岗另一人尚未确认。 |

## 名额、到岗与换人

`station_members` 每行代表一个受邀的岗位成员，保存所属岗位、姓名或称呼、邀请时间和首次确认到岗时间；一岗可以有多人。一份一次性邀请绑定一个成员，批量生成 1–100 份邀请就在该岗位新增相应人数。已兑换、未兑换或邀请过期的成员都仍属于应到名单；邀请期限只控制能否加入，不自动删除成员。为同一成员补发只替换该成员的未用邀请，兑换成功后才替换其旧设备会话；不新增人数、不清除到岗时间，也不影响同岗其他成员。

成员会话的 `actorId` 是成员 ID，`stationId` 是所属岗位。换人时，服务端给原成员写入 `replaced_at`，撤销其邀请和会话，再为接班人创建新身份和邀请。这几步在同一事务中完成。原成员的到岗时间和历史回执仍可查，接班人要自己确认到岗。

工作人员点击「确认本人到岗」时，服务端从会话确定身份，在写事务中保存首次 `arrivedAt`、事件与请求结果。这个操作保留原有岗位情况。上报岗位「已准备」时，若操作者本人还未到岗，服务端在同一事务中补记其首次到岗时间，同岗其他人的记录不变。后续改为「未准备」或「有问题」、重复确认、掉线与重连都保留首次时间。

`attendance` 按在用岗位统计在册名额和已记录首次到岗的人数。负责人总览把各岗数据分别相加，得到全场应到和已到人数。展开岗位可查看 `staff` 名单和每条指令的个人回执。

## 发令与执行状态

全岗指令按发布时的在册名额建立回执名单。点名指令只能发给已加入且仍在册的人员，服务器按收件人所属岗位建立目标。工作人员只收到本岗的事件，点名指令还须核对收件人身份。

服务端在写事务中核对负责人、活动、全部目标和期限。若某个岗位不存在或属于另一场活动，服务端记录拒绝结果，其余岗位也不会收到指令。全部通过后，服务端一起写入指令、目标、个人回执名单、每岗一条发布事件及请求结果。写入失败时整笔事务回滚，包括活动序号。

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

## 一次发令与回执

快照中的 `tasks` 每行对应一条指令的一个目标岗位。负责人可以查看岗位进度和个人回执。工作人员看到本岗全员指令、点名发给自己的指令和本人的回执。确认和完成时，浏览器只需在载荷中提交 `commandId`，服务端根据会话确定岗位和成员。

```mermaid
sequenceDiagram
  participant M as 负责人
  participant S as 服务端
  participant D as SQLite
  participant P as 岗位浏览器
  M->>S: publish(requestId, activityId, payload)
  S->>D: 核验授权、查询请求键
  S->>D: 提交指令、目标、回执名单、事件及结果
  S-->>P: 可见事件与本岗快照
  S-->>M: 发布事件、活动快照及发令结果
  P->>S: 人工 ack，使用新的 requestId
  S->>D: 提交岗位接单、个人回执、事件及结果
  S-->>M: 确认事件与更新后的活动快照
  S-->>P: 确认事件、本岗快照及确认结果
```

如果数据库已经提交，但网络中断导致负责人没有收到发令结果，浏览器可以用原 `requestId` 查回结果。服务端按活动、操作者和请求编号查找记录，再比对操作类型和载荷的指纹。同一请求重试时直接返回原结果，改了收件人、内容或期限则拒绝。这样一次断线不会让同一条指令重复发布。页面仍以最新快照显示执行进度。详见[现场消息协议](protocol.md)。

## 数据库升级与单进程限制

SQLite 启用外键与 WAL。迁移以 `PRAGMA user_version` 记录版本，待执行步骤和版本号在同一写事务内提交。两个分支都曾发布编号为 2 的不同数据库结构。合并后的迁移补齐已有数据库缺少的结构，保留困难说明、回执时间和人员到岗记录。人员迁移将旧岗位会话关联到 `memberId = stationId` 的成员，保留 Cookie 摘要、会话期限和旧 actorId，使原会话及已持久化的幂等请求继续有效。旧成员的 `invitedAt = 0` 表示历史时间未知，`arrivedAt` 保持空，不能从「已准备」或历史在线推断到岗。每份旧未用邀请另建一位受邀成员，保留其 token 摘要和原到期时间，避免把后来兑换邀请的人与原会话成员合成一人。

服务端在同一个读事务中取得任务、岗位、成员、到岗统计、事件和当前活动序号。在线岗位列表来自进程内的连接集合。单进程中，注册连接与读取首份快照之间没有异步等待。如果改成多进程，必须让各进程共享事件，并处理首次读取期间发生的变化，否则另一进程刚提交的指令可能要等下一次定期同步才显示。
