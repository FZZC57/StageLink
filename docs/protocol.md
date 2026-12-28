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
| publish | stationId、stationIds、memberIds 三选一，另含 text、可选 ackDeadline（Unix 毫秒） | 负责人创建一条指令并取得 commandId。memberIds 指定 1–50 名已加入、在册的工作人员 |
| revise | commandId、reason（1–300 字符）、可选 replacement（1–1000 字符） | 负责人取消原指令中仍在执行的岗位目标。仅取消时返回原编号。提供替代内容时，在同一事务中向这些岗位发布新指令并返回新编号 |
| arrive | `{}` | 「确认本人到岗」，保存本人的首次到岗时间，保留当前共享岗位情况 |
| ready | readiness，可选 note | 显式上报岗位情况。READY 同时登记操作者本人首次到岗；ISSUE 和 NOT_READY 保留已有到岗记录 |
| ack | commandId | 本岗位接单；当前操作者属于本指令收件名单时，同时登记其个人回执。岗位已接单后其余收件人仍可确认 |
| reportIssue | commandId、note（去除首尾空白后 1–300 字符） | 已确认的岗位说明困难，自己的目标转为 BLOCKED |
| resume | commandId | 本岗位解决困难后恢复为 ACKNOWLEDGED |
| complete | commandId | 全岗任务可由本岗工作人员报告完成。定向任务限本岗选中的工作人员操作 |
| sync | 整帧为 `{"type":"sync"}` | 请求本身份的全量视图 |

`stationIds` 为 1–50 个不重复的岗位 ID，不能与 `stationId` 同时出现；空列表、重复 ID、缺少目标或多余字段均不符合协议。单条消息仍受 8192 字节限制。目标必须全部属于本活动，任一不存在或跨活动目标导致整次业务拒绝，结果为 `ok:false, code:FORBIDDEN`，不会部分发布。所有合法目标、发布事件与请求结果在一个事务里提交；每个目标独立产生 `command.published` 事件。

指定 `memberIds` 时，由服务端核验每位收件人并确定所属岗位。各目标岗位共享一份执行进度，每位收件人分别回执。定向任务在快照中带有 `audience:"members"`，快照、实时事件和历史查询都按收件人过滤。改令时仅向原目标中仍在册的收件人分发替代内容。

同一操作者在同一活动用原 `requestId` 重试时，目标列表顺序不影响幂等；省略期限与 `null` 等价，`stationIds:["station-1"]` 与 `stationId:"station-1"` 等价。服务端兼容升级前已保存的单岗位请求指纹。同编号改变目标集合、文字或期限，返回 `IDEMPOTENCY_CONFLICT`；同内容的原请求返回已有结果，不新增指令、目标或事件。首次业务拒绝也会保存结果；修正目标后需用新的请求编号。

```json
{"protocolVersion":1,"type":"arrive","requestId":"f2ce79e3-8084-43ea-8b81-41d067197802","activityId":"activity-a","payload":{}}
```

岗位会话的 `actorId` 为成员 ID，`stationId` 为所属岗位。请求键按活动、操作者和 requestId 隔离，所以同岗不同工作人员不会读到彼此的请求结果。`arrive` 只修改当前成员，首次到岗状态、`staff.arrived` 事件和请求结果同事务提交；原请求重试、新请求重复确认都不重写首次时间、不重复发到岗事件。负责人不能代替成员通过该操作确认到岗。掉线、刷新或服务重启不清除已经保存的到岗记录。

人员相关事件沿用本站可见的事件结构。`staff.invited` 表示新增人员邀请，`staff.invitation_renewed` 表示补发同成员邀请，`staff.invitation_withdrawn` 表示撤回未使用的人员名额。`staff.joined` 表示兑换成功，`staff.arrived` 表示本人首次确认到岗。接收事件后以紧随的授权快照更新名单和人数。

负责人可将已加入的成员移出岗位。服务端记录一次 `staff.retired`，注销该成员的会话和邀请，今后发布的指令只分发给在册成员。旧指令仍保留此人的姓名和个人确认时间，回执条目标记 `retired: true`。移出前未回执的成员单独列出。

| 服务端 type | 附带字段 | 页面行为 |
| --- | --- | --- |
| snapshot | 帧顶层含可选的 serverTime（Unix 毫秒），snapshot 中含 activity、stations、tasks、attendance、staff、events、online、throughSeq | 接收当前连接的合法快照后替换视图，开放操作 |
| event | event 中含 eventId、type、activityId、seq、serverTime、payload | 提示已提交的业务变化，服务端紧接着发送可见范围内的快照 |
| result | requestId、ok，可选 commandId 或 code、message | 结束相应操作的等待。失败示例包括 EXPIRED、INVALID_STATE 和 IDEMPOTENCY_CONFLICT |

发布指令时，网页把所选的本地日期和时刻换算为 Unix 毫秒，精确到所选分钟的 00 秒。网页用快照帧的 `serverTime` 估算服务器当前时间，提前提示已到期的输入。服务端在处理发布请求时校验 `ackDeadline > now`，未指定截止时间时跳过此项。连接到省略 `serverTime` 的旧服务时，由服务端校验是否到期。

`snapshot.tasks` 每行对应一个 `(任务 id, stationId)`。`ack` 和 `complete` 的目标岗位由会话确定。不同岗位的状态、接单时间和完成时间独立。

改令只作用于在用岗位的待确认、已确认和执行受阻目标。服务端按处理时刻先判定接单是否过期。受影响的原目标显示 `CANCELLED` 并保留原有回执和取消原因。替代指令按改令时的在册成员重新收集回执。已完成、已过期或已归档岗位的原结果仍可查阅。使用同一个请求编号重试改令时，返回首次处理的结果。

删除岗位时，服务端先结算该岗位已到截止时刻的待确认目标，再归档其余状态。旧库若在截止后仍将岗位归档为待确认，升级会据原截止和删除时间校正状态，并按升级时刻追加 `command.expiryCorrected` 记录。

岗位首次接单写入 `command.acknowledged`；同岗其他收件人随后确认时写入 `command.memberAcknowledged`，更新该人的回执并推送快照。重复确认保留其首次时间，岗位任务只完成一次。

`task.memberReceipts` 包含每个收件人的 `memberId` 与 `acknowledgedAt`（Unix 毫秒，未确认时为 `null`）。负责人可查看目标岗全部收件名额，岗位端只读取本人条目。发布时已有但尚未领取的名额也进入名单，撤回未用名额后移除。后续新增的名额适用于之后的指令。升级前指令返回 `null`，旧服务也可能省略此字段；均表示历史个人名单未知。新任务的空数组表示当前视图内无收件人。

`snapshot.attendance` 为 `{stationId, invitedCount, arrivedCount}` 数组，`snapshot.staff` 为 `{id, stationId, name, invitedAt, arrivedAt, inviteExpiresAt, inviteVersion, hasJoined}` 数组。`id` 为成员 ID，`hasJoined` 表示该成员曾经兑换邀请。`inviteVersion` 是当前邀请的公开标识，补发时会更换。旧服务可能省略这两个字段。`arrivedAt:null` 表示本人尚未确认到岗，`inviteExpiresAt:null` 表示当前没有未兑换邀请。时间为 Unix 毫秒，旧库迁移成员的 `invitedAt:0` 表示历史邀请时间未知。过期邀请保留原到期时间，负责人仍可撤回未领用的名额。

负责人总览将各在用岗位的 `arrivedCount` 和 `invitedCount` 分别相加，显示全场工作人员已到与应到人数，同时列出各岗明细。新增或撤回名额同步改变该岗和全场的应到人数。展开具体岗位，可查每条指令的已回执、未回执名单。`online` 表示有效连接情况，个人到岗取自持久化的 `arrivedAt`。

负责人更换成员时，服务端提交 `staff.replaced` 事件。新快照的 `staff` 和到岗统计只包含当前在册成员。原成员在换班前指令中的回执仍携带原 `memberId` 和确认时间，另带 `memberName` 和 `replaced: true`。换班前尚未确认的记录保留在历史名单里，换班后的新指令发给接班人。

困难上报和恢复分别产生 `command.issueReported` 与 `command.resumed` 事件。目标行在 BLOCKED 状态保留 `issueNote`。岗位上报 ISSUE 或指令进入 BLOCKED 时，对应快照的 `issueReportedBy`、`issueReportedAt` 记录上报人的称呼和服务端时间（Unix 毫秒）。重试保留首次生效的报告。旧记录的来源或时间未知时取 null，旧服务可能省略这两个字段。岗位情况恢复或指令恢复执行时清空当前报告，原说明仍可查看执行记录。处于 BLOCKED 的岗位应先恢复，再提交完成回执。其他收件岗位独立处理各自的目标。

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

## 岗位对讲

支持单独呼叫的客户端还能在语音状态中读取可选的 `speakerParticipant` 和 `call.participant`，分别对应当前发言人和双人对讲的另一方，沿用联系人标识。页面通过岗位名册把同名成员映射到「我的到岗」中相同的短编号。早期版本缺少这些字段时仍显示原称呼。短编号不参与鉴权或语音路由。

`/ws/voice?activityId=…&stationId=…&role=…` 是独立的语音连接。服务端核对网页来源、角色会话、活动和岗位归属。负责人一次选择一个岗位，岗位成员只能进入自己所属的频道。

加入后，服务端发送 `state`，其中 `listeners` 是当前收听范围内含本人在内的人数，同一身份多开收听页只算一人。`speaker` 是发言人称呼，`selfSpeaking` 表示当前连接持有发言权。岗位频道至少有两人时，发言端发送 `{"type":"talk"}` 申请讲话，由服务端处理先到的申请。其他听众全部离开后释放话筒。每个二进制帧携带 40 ms 单声道 PCM，即 640 个 16 kHz 有符号小端 16 位采样，共 1280 字节。

支持单独对讲的页面在连接地址附加 `calls=1`。服务端的 `contacts` 列出同岗频道里可呼叫的身份。发起人发送 `{type:"invite",participant}`，对方的收听页收到含通话编号的邀请。对方在任一页发送 `{type:"accept",callId}` 后建立双人对讲，只有发起和接听的两条连接可交换私聊语音。两人轮流发言，岗位频道中的其余人可以同时对讲。私聊的 `talk` 和 `release` 携带通话编号，过期编号的申请会被丢弃。任一方可发送 `{type:"end",callId}` 拒绝、取消或挂断。邀请有效期 30 秒，通话中任一端离线或会话撤销都会结束该通话。

发言者发送 `{"type":"release"}`、离开、连续 3 秒未送达音频，或单次发言满 30 秒时，服务器交还发言权。声音和频道状态只在内存中流转。断线后重新加入时从当前发言开始收听。正式指令的人工确认仍须在岗位任务中操作。
