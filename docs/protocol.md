# 现场消息协议 v1

浏览器在已有会话的情况下升级 `/ws?activityId=<活动ID>&role=manager` 或用 `role=station` 连接岗位工作台。服务端在升级阶段检查所选角色的 Cookie、Origin 和该身份对活动的访问权，写操作再次检查。每条业务消息为一个 UTF-8 JSON 文本帧，限 8192 字节。定义与两端运行时校验见 [contracts](../packages/contracts/src/index.ts)。

v0.2 扩展 `publish.payload` 支持多岗位，增加个人到岗 `arrive` 与人员快照，`protocolVersion` 继续为 1；服务端保留旧单岗位载荷和 `ready` 操作。HTTP 人员邀请、兑换与补发见[接口说明](api.md)。以下 ID 和业务内容均为虚构示例。

```json
{"protocolVersion":1,"type":"publish","requestId":"b2c114a0-9f31-43b3-95ab-f64036822c98","activityId":"activity-a","payload":{"stationId":"station-1","text":"请核对签到名单","ackDeadline":null}}
```

```json
{"protocolVersion":1,"type":"publish","requestId":"8c182b7d-cc94-45d2-88ac-40bac23e682d","activityId":"activity-a","payload":{"stationIds":["station-1","station-2"],"text":"请确认入口准备情况","ackDeadline":null}}
```

| 客户端 type | payload | 操作人、结果 |
| --- | --- | --- |
| publish | stationId 或 stationIds（二选一）、text、可选 ackDeadline（Unix 毫秒） | 负责人；创建一条指令及所有目标，返回一个 commandId |
| arrive | `{}`，无可指定的成员或岗位字段 | 当前工作人员手动确认到岗，保存首次到岗时间；重复确认不重复计数 |
| ready | readiness，可选 note | 本岗位上报 NOT_READY / READY / ISSUE，岗位情况独立于个人到岗 |
| ack | commandId | 本岗位任一工作人员人工确认，回执由同岗成员共享 |
| reportIssue | commandId、note（去除首尾空白后 1–300 字符） | 已确认的岗位说明困难，自己的目标转为 BLOCKED |
| resume | commandId | 本岗位解决困难后恢复为 ACKNOWLEDGED |
| complete | commandId | 本岗位任一工作人员对已确认的任务报告完成 |
| sync | 整帧为 `{"type":"sync"}` | 请求本身份的全量视图 |

`stationIds` 为 1–50 个不重复的岗位 ID，不能与 `stationId` 同时出现；空列表、重复 ID、缺少目标或多余字段均不符合协议。单条消息仍受 8192 字节限制。目标必须全部属于本活动，任一不存在或跨活动目标导致整次业务拒绝，结果为 `ok:false, code:FORBIDDEN`，不会部分发布。所有合法目标、发布事件与请求结果在一个事务里提交；每个目标独立产生 `command.published` 事件。

同一操作者在同一活动用原 `requestId` 重试时，目标列表顺序不影响幂等；省略期限与 `null` 等价，`stationIds:["station-1"]` 与 `stationId:"station-1"` 等价。服务端兼容升级前已保存的单岗位请求指纹。同编号改变目标集合、文字或期限，返回 `IDEMPOTENCY_CONFLICT`；同内容的原请求返回已有结果，不新增指令、目标或事件。首次业务拒绝也会保存结果；修正目标后需用新的请求编号。

```json
{"protocolVersion":1,"type":"arrive","requestId":"f2ce79e3-8084-43ea-8b81-41d067197802","activityId":"activity-a","payload":{}}
```

岗位会话的 `actorId` 为成员 ID，`stationId` 为所属岗位。请求键按活动、操作者和 requestId 隔离，所以同岗不同工作人员不会读到彼此的请求结果。`arrive` 只修改当前成员，首次到岗状态、`staff.arrived` 事件和请求结果同事务提交；原请求重试、新请求重复确认都不重写首次时间、不重复发到岗事件。负责人不能代替成员通过该操作确认到岗。掉线、刷新或服务重启不清除已经保存的到岗记录。

人员相关事件沿用本站可见的事件结构。`staff.invited` 表示新增人员邀请，`staff.invitation_renewed` 表示补发同成员邀请，`staff.invitation_withdrawn` 表示撤回未使用的人员名额。`staff.joined` 表示兑换成功，`staff.arrived` 表示本人首次确认到岗。接收事件后以紧随的授权快照更新名单和人数。

| 服务端 type | 附带字段 | 页面行为 |
| --- | --- | --- |
| snapshot | 帧顶层含可选的 serverTime（Unix 毫秒），snapshot 中含 activity、stations、tasks、attendance、staff、events、online、throughSeq | 接收当前连接的合法快照后替换视图，开放操作 |
| event | event 中含 eventId、type、activityId、seq、serverTime、payload | 提示已提交的业务变化，服务端紧接着发送可见范围内的快照 |
| result | requestId、ok，可选 commandId 或 code、message | 结束相应操作的等待。失败示例包括 EXPIRED、INVALID_STATE 和 IDEMPOTENCY_CONFLICT |

发布指令时，网页把所选的本地日期和时刻换算为 Unix 毫秒，精确到所选分钟的 00 秒。网页用快照帧的 `serverTime` 估算服务器当前时间，提前提示已到期的输入。服务端在处理发布请求时校验 `ackDeadline > now`，未指定截止时间时跳过此项。连接到省略 `serverTime` 的旧服务时，由服务端校验是否到期。

`snapshot.tasks` 按「指令＋岗位」返回目标行，`task.id` 是 `commandId`。负责人可以收到相同 `id`、不同 `stationId` 的多行，必须用二者的组合区分回执；待确认数量按目标行统计。岗位只收到本站目标行，`ack` / `complete` 仍只带 `commandId`，目标岗位来自服务端会话。同岗所有成员共享该目标行；签到岗完成同一指令时，引导岗的状态、确认时间和完成时间均独立保存。

两位成员同时确认或完成同一岗位任务时，服务端保留首次有效操作的时间，记录一条相应的业务事件。新记录的摘要包含实际操作者当时的称呼。另一位成员重试同一操作可以拿到成功响应，岗位回执仍只有一份。

`snapshot.attendance` 为 `{stationId, invitedCount, arrivedCount}` 数组，`snapshot.staff` 为 `{id, stationId, name, invitedAt, arrivedAt, inviteExpiresAt, inviteVersion, hasJoined}` 数组。`id` 为成员 ID，`hasJoined` 表示该成员曾经兑换邀请。`inviteVersion` 是当前邀请的公开标识，补发时会更换。旧服务可能省略这两个字段。`arrivedAt:null` 表示本人尚未确认到岗，`inviteExpiresAt:null` 表示当前没有未兑换邀请。时间为 Unix 毫秒，旧库迁移成员的 `invitedAt:0` 表示历史邀请时间未知。过期邀请保留原到期时间，负责人仍可撤回未领用的名额。

负责人获得全活动的名单与统计，岗位成员只获得本站的名单与统计。总控「工作人员到岗」显示各岗 `arrivedCount` 之和 / `invitedCount` 之和。分母随新增名额增加，随撤回未用名额减少。补发只更新链接。`online` 列出至少有一个有效 WebSocket 连接的岗位 ID。

困难上报和恢复分别产生 `command.issueReported` 与 `command.resumed` 事件。目标行在 BLOCKED 状态保留 `issueNote`。恢复执行时清空当前说明，原说明留在执行记录，首次确认时间保持不变。处于 BLOCKED 的岗位应先恢复，再提交完成回执。其他收件岗位独立处理各自的目标。

```json
{"type":"event","event":{"eventId":"event-7","type":"command.acknowledged","activityId":"activity-a","seq":7,"serverTime":1796200000000,"payload":{"stationId":"station-1","commandId":"command-1","summary":"入口签到 确认收到 · 请核对签到名单"}}}
```

`seq` 由 SQLite 按活动在写事务中递增。每个岗位只收到本站指令、人员到岗、兼容准备状态和记录。相邻可见事件之间可能隔着其他岗位的变化。只有成功应用快照才更新本地水位，收到更大的事件序号不会补出数据，也不会回滚 UI。快照中的在线列表来自同一进程在读取时维护的有效连接集合；业务实体、人员、统计、近期记录和水位取自同一读事务。

**首次连接与恢复。** 注册连接、读取并发送首个快照都在单进程同一段同步执行中完成，中途没有异步等待。后续提交的可见变更按 WebSocket 顺序进入该连接。前端拒绝旧连接回调和低于已应用水位的快照。水位相同的快照仍可更新在线情况。每次进入前台、pageshow、网络恢复均触发检查或重新同步；连接成功后先等快照。自动重连从约 0.5 秒起按倍数退避，带随机抖动；达到上限后继续间隔重试。断线的新点击不会进入发送队列。

**丢回复与漏推送。** 请求第一次提交时生成 requestId，并在当前标签页的 sessionStorage 留下待核实操作。负责人无需猜测指令是否发布成功。按原 requestId 读取或重试，服务端返回持久化结果。广播只在事务提交后；积压或发送错误会关闭相应连接。默认每 30 秒重新发送完整授权快照，即使漏掉一轮推送且连接仍在，也能恢复。每 15 秒以 WebSocket ping 检测连接，默认 45 秒未收到 pong 后清理。心跳由浏览器协议栈应答，人员在岗、消息已读、现实中完成动作分别需要自己的证据。

| 课程知识 | 框架提供 | 工程实现 | 验证位置 |
| --- | --- | --- | --- |
| TCP 之上的持久双向连接 | 浏览器 WebSocket、Fastify 升级、ws 帧与 ping/pong | 授权订阅、连接集合与断线检测 | 集成测试的同岗位多连接与握手 |
| 应用层协议与人机回执 | JSON、Zod 校验 | v1 消息、状态机、接单期限 | 受控时钟测试和独立浏览器流程 |
| 超时与重试 | 浏览器连接事件、SQLite 事务 | 内容指纹、请求结果持久化、条件转换 | 丢回复重启与重复操作测试 |
| 状态恢复 | 有序帧、数据库读事务 | 过滤视图、同步水位、周期快照补偿 | 交错同步、丢推送与恢复测试 |

v0.2 本轮继续使用完整快照和原请求核实，恢复后的多岗位状态按目标行读取。计划中的增量协议需要先定义授权流游标、客户端已应用 lastSeq、服务器 throughSeq 与保留窗口，明确超出窗口时回退全量，再比较不同数据量的代价。TCP 传输、底层帧编解码和操作系统 I/O 多路复用由运行时与依赖提供。
