# 现场消息协议 v1

浏览器通过 `/ws?activityId=<活动ID>&role=manager` 订阅活动，工作人员使用 `role=station`。服务端在握手时检查 Cookie、Origin 和活动权限，写入前再次校验。业务连接使用 UTF-8 JSON 文本。服务端每次最多接收 8192 字节，超过此限制的消息由 WebSocket 库拒绝。完整快照从服务器发往浏览器，可以大于这个值。

客户端和服务端使用同一套 [消息定义](../packages/contracts/src/index.ts)。下列示例均为虚构数据。人员邀请、兑换与补发见 [HTTP 接口](api.md)。

## 发令和回执

写操作包含 `protocolVersion: 1`、`type`、`requestId`、`activityId` 和 `payload`。下面两条指令分别发给单个岗位和两个岗位。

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

`stationId`、`stationIds`、`memberIds` 只能填写其中一种。两个列表各允许 1–50 个不同的 ID，指令正文去除首尾空白后为 1–1000 字符。空列表、重复 ID 或多余字段属于格式错误，服务端关闭连接并返回关闭码 `1008`。如果消息格式正确，但某个目标岗位不存在、已归档或属于其他活动，服务端返回 `ok:false, code:FORBIDDEN`，其余岗位也不会收到指令。每个有效目标各产生一条 `command.published` 事件。

例如，负责人要把下一条指令发给两位指定人员，可以提交以下消息。

```json
{"protocolVersion":1,"type":"publish","requestId":"5c914a16-6c73-4259-8767-c54eea304e9e","activityId":"activity-a","payload":{"memberIds":["member-a","member-b"],"text":"请两人一起核对主持稿"}}
```

服务端核对每人的活动、岗位和在册状态。只要一人无效，就返回 `INVALID_RECIPIENTS`。两人在同一岗位时共享一份执行进度，各自确认收到。若分别属于两个岗位，则各岗独立接单。快照用 `audience:"members"` 标记点名指令。其他工作人员在快照、实时事件和历史记录中都看不到这条指令。

同一操作者在同一场活动中用原 `requestId` 重试时，服务端比对操作内容。目标列表顺序不影响结果，省略期限与 `null` 等价，`stationIds:["station-1"]` 与 `stationId:"station-1"` 等价。内容一致时返回原结果，不重复发令。更改收件人、文字或期限会收到 `IDEMPOTENCY_CONFLICT`。服务端也保存目标无效等业务拒绝结果，修正后须用新编号发令。

## 个人到岗与名册变化

工作人员通过以下消息确认本人到岗。

```json
{"protocolVersion":1,"type":"arrive","requestId":"f2ce79e3-8084-43ea-8b81-41d067197802","activityId":"activity-a","payload":{}}
```

岗位会话的 `actorId` 为成员 ID，`stationId` 为所属岗位。请求键按活动、操作者和 requestId 隔离，所以同岗不同工作人员不会读到彼此的请求结果。`arrive` 只修改当前成员，首次到岗状态、`staff.arrived` 事件和请求结果同事务提交；原请求重试、新请求重复确认都不重写首次时间、不重复发到岗事件。负责人不能代替成员通过该操作确认到岗。掉线、刷新或服务重启不清除已经保存的到岗记录。

`staff.invited`、`staff.invitation_renewed`、`staff.invitation_withdrawn` 分别表示新增邀请、补发邀请、撤回未使用的名额。`staff.joined` 表示成功兑换，`staff.arrived` 表示首次到岗。浏览器按随后的快照更新名单和人数。

负责人可将已加入的成员移出岗位。服务端记录一次 `staff.retired`，注销该成员的会话和邀请，今后发布的指令只分发给在册成员。旧指令仍保留此人的姓名和个人确认时间，回执条目标记 `retired: true`。移出前未回执的成员单独列出。

## 服务端消息与快照

| 服务端 type | 附带字段 | 页面行为 |
| --- | --- | --- |
| snapshot | 帧顶层含可选的 serverTime（Unix 毫秒），snapshot 中含 activity、stations、tasks、attendance、staff、events、online、throughSeq | 接收当前连接的合法快照后替换视图，开放操作 |
| event | event 中含 eventId、type、activityId、seq、serverTime、payload | 服务端先发送这一批中当前身份可见的事件，再发送一份快照 |
| result | requestId、ok，可选 commandId 或 code、message | 结束相应操作的等待。失败示例包括 EXPIRED、INVALID_STATE 和 IDEMPOTENCY_CONFLICT |

发布指令时，网页把所选的本地日期和时刻换算为 Unix 毫秒，精确到所选分钟的 00 秒。网页用快照帧的 `serverTime` 估算服务器当前时间，提前提示已到期的输入。服务端在处理发布请求时校验 `ackDeadline > now`，未指定截止时间时跳过此项。连接到省略 `serverTime` 的旧服务时，由服务端校验是否到期。

`snapshot.tasks` 每行对应一个 `(任务 id, stationId)`。`ack` 和 `complete` 的目标岗位由会话确定。不同岗位的状态、接单时间和完成时间独立。

改令只影响在用岗位中待确认、已确认和执行受阻的目标。服务端先按当前时间处理已到期的目标，再把取消的目标标为 `CANCELLED`，保留原回执和原因。已经完成、过期或归档的结果保持不变。替代全岗指令时，服务端按当前名册重新收集回执。替代点名指令时，只保留受影响岗位中仍在册的原收件人。若原收件人已全部离岗，替代请求返回 `INVALID_RECIPIENTS`，负责人可以取消原指令并重新选人。

删除岗位时，服务端先结算该岗位已到截止时刻的待确认目标，再归档其余状态。旧库若在截止后仍将岗位归档为待确认，升级会据原截止和删除时间校正状态，并按升级时刻追加 `command.expiryCorrected` 记录。

岗位首次接单写入 `command.acknowledged`；同岗其他收件人随后确认时写入 `command.memberAcknowledged`，更新该人的回执并推送快照。重复确认保留其首次时间，岗位任务只完成一次。

`task.memberReceipts` 包含每个收件人的 `memberId` 与 `acknowledgedAt`（Unix 毫秒，未确认时为 `null`）。负责人可查看目标岗全部收件名额，岗位端只读取本人条目。发布时已有但尚未领取的名额也进入名单，撤回未用名额后移除。后续新增的名额适用于之后的指令。升级前指令返回 `null`，旧服务也可能省略此字段；均表示历史个人名单未知。新任务的空数组表示当前视图内无收件人。

`snapshot.attendance` 为 `{stationId, invitedCount, arrivedCount}` 数组，`snapshot.staff` 为 `{id, stationId, name, invitedAt, arrivedAt, inviteExpiresAt, inviteVersion, hasJoined}` 数组。`id` 为成员 ID，`hasJoined` 表示该成员曾经兑换邀请。`inviteVersion` 是当前邀请的公开标识，补发时会更换。旧服务可能省略这两个字段。`arrivedAt:null` 表示本人尚未确认到岗，`inviteExpiresAt:null` 表示当前没有未兑换邀请。时间为 Unix 毫秒，旧库迁移成员的 `invitedAt:0` 表示历史邀请时间未知。过期邀请保留原到期时间，负责人仍可撤回未领用的名额。

负责人按岗位查看 `arrivedCount` 和 `invitedCount`，两列分别相加得到全场到岗和应到人数。`online` 只列出当前有业务连接的可见岗位 ID，同一岗位即使有多条连接也只出现一次。工作人员断线后，个人到岗时间仍保存在数据库。

负责人更换成员时，服务端提交 `staff.replaced` 事件。新快照的 `staff` 和到岗统计只包含当前在册成员。原成员在换班前指令中的回执仍携带原 `memberId` 和确认时间，另带 `memberName` 和 `replaced: true`。换班前尚未确认的记录保留在历史名单里，换班后的新指令发给接班人。

困难上报和恢复分别产生 `command.issueReported` 与 `command.resumed` 事件。目标行在 BLOCKED 状态保留 `issueNote`。岗位上报 ISSUE 或指令进入 BLOCKED 时，对应快照的 `issueReportedBy`、`issueReportedAt` 记录上报人的称呼和服务端时间（Unix 毫秒）。重试保留首次生效的报告。旧记录的来源或时间未知时取 null，旧服务可能省略这两个字段。岗位情况恢复或指令恢复执行时清空当前报告，原说明仍可查看执行记录。处于 BLOCKED 的岗位应先恢复，再提交完成回执。其他收件岗位独立处理各自的目标。

```json
{"type":"event","event":{"eventId":"event-7","type":"command.acknowledged","activityId":"activity-a","seq":7,"serverTime":1796200000000,"payload":{"stationId":"station-1","commandId":"command-1","summary":"入口签到 确认收到 · 请核对签到名单"}}}
```

## 断线、丢回复和慢连接

`seq` 是活动内递增的事件序号。工作人员只能看到部分事件，因此相邻两条的序号可以不连续。`throughSeq` 表示这份快照已包含截至哪个序号的变化。浏览器只在成功应用快照后更新本地序号。收到更新的事件后，如果 10 秒仍等不到快照，浏览器会关闭连接并重新同步。

**重新连接。** 服务端在同一段同步代码中登记连接并读取首份快照。浏览器忽略旧连接的回调和序号更低的快照，序号相同的快照仍可刷新在线列表。断线期间不能发出新操作。网络可用时，浏览器以 0.5 秒为初始间隔，逐次加倍到 15 秒，每次加入 ±20% 的随机偏移。会话失效时停止自动重连。

**未收到请求结果。** 浏览器在发送前把请求保存在当前标签页的 `sessionStorage`。连接仍在但 8 秒内没收到 `result` 时，网页通过 `GET /api/activities/:id/requests/:requestId` 查询原结果。若中途断线，重连并收到新快照后再核实。收到最新快照和查到上一次操作的结果是两件事，后者能确认那次点击是否已经生效。

**连接积压。** 业务连接发送前若有超过 512 KiB 的数据待发，服务端以 `1013` 关闭该连接。浏览器重连后接收完整快照。默认每 30 秒推送一次完整快照，每 15 秒发送一次 WebSocket `ping`。心跳检查时，若距上次 `pong` 已达 45 秒，服务端清理连接。浏览器自动回复 `pong`，只有工作人员手动确认才会产生指令回执。

| 课程知识 | 框架提供 | 工程实现 | 验证位置 |
| --- | --- | --- | --- |
| TCP 之上的持久双向连接 | 浏览器 WebSocket、Fastify 升级、ws 帧与 ping/pong | 授权订阅、连接集合与断线检测 | 集成测试的同岗位多连接与握手 |
| 应用层协议与人机回执 | JSON、Zod 校验 | v1 消息、状态机、接单期限 | 受控时钟测试和独立浏览器流程 |
| 超时与重试 | 浏览器连接事件、SQLite 事务 | 内容指纹、请求结果持久化、条件转换 | 丢回复重启与重复操作测试 |
| 状态恢复 | 有序帧、数据库读事务 | 过滤视图、同步水位、周期快照补偿 | 交错同步、丢推送与恢复测试 |

[服务端连接管理](../apps/server/src/realtime/hub.ts)负责按身份筛选事件、发送快照和检查心跳。[浏览器连接管理](../apps/web/src/realtime/connection.ts)负责重连、判断快照新旧和查询未决结果。

## 岗位对讲

`/ws/voice?activityId=…&stationId=…&role=…` 是独立的语音连接。服务端核对网页来源、角色会话、活动和岗位归属。负责人可选择一个岗位，工作人员只能进入自己的岗位频道。

收听页用 `speakerParticipant` 和 `call.participant` 识别当前发言人和单独通话的另一方。工作人员同名时，页面显示与「我的到岗」相同的短编号。负责人和工作人员同名时，页面给负责人加上「（负责人）」标记。这些标记只用于显示，呼叫始终使用联系人 ID。

加入后，服务端发送 `state`，其中 `listeners` 是当前收听范围内含本人在内的人数，同一身份多开收听页只算一人。`speaker` 是发言人称呼，`selfSpeaking` 表示当前连接持有发言权。岗位频道至少有两人时，发言端发送 `{"type":"talk"}` 申请讲话，由服务端处理先到的申请。其他听众全部离开后释放话筒。每个二进制帧携带 40 ms 单声道 PCM，即 640 个 16 kHz 有符号小端 16 位采样，共 1280 字节。

支持单独对讲的页面在连接地址附加 `calls=1`。服务端的 `contacts` 列出同岗频道里可呼叫的身份。发起人发送 `{type:"invite",participant}`，对方的收听页收到含通话编号的邀请。对方在任一页发送 `{type:"accept",callId}` 后建立双人对讲，只有发起和接听的两条连接可交换私聊语音。两人轮流发言，岗位频道中的其余人可以同时对讲。私聊的 `talk` 和 `release` 携带通话编号，过期编号的申请会被丢弃。任一方可发送 `{type:"end",callId}` 拒绝、取消或挂断。邀请有效期 30 秒，通话中任一端离线或会话撤销都会结束该通话。

发言者发送 `{"type":"release"}`、离开、连续 3 秒未送达音频，或单次发言满 30 秒时，服务器释放话筒。服务器不录音，断线期间的语音也不会补发。

[语音转发服务](../apps/server/src/realtime/voice.ts)按连接检查每秒收到的帧数。正常发言每秒 25 帧。单个计时窗口中音频超过 40 帧或控制消息超过 12 条时，服务端以 `1008` 关闭语音连接。送到语音处理函数的 PCM 长度不等于 1280 字节时，关闭码为 `1003`。

语音连接发送前的积压上限为 15,360 字节。超过上限时服务端以 `1013` 关闭该语音连接，业务连接仍可收发任务。这个字节数相当于 12 帧、480 毫秒的原始音频。实际延迟还要计入网络传输和浏览器播放时间。
