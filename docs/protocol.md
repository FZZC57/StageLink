# 现场消息协议 v1

浏览器在已有会话的情况下升级 `/ws?activityId=<活动ID>&role=manager` 或用 `role=station` 连接岗位工作台。服务端在升级阶段检查所选角色的 Cookie、Origin 和该身份对活动的访问权，写操作再次检查。每条业务消息为一个 UTF-8 JSON 文本帧，限 8192 字节。定义与两端运行时校验见 [contracts](../packages/contracts/src/index.ts)。

```json
{"protocolVersion":1,"type":"publish","requestId":"b2c114a0-9f31-43b3-95ab-f64036822c98","activityId":"activity-a","payload":{"stationId":"station-1","text":"请核对签到名单","ackDeadline":null}}
```

| 客户端 type | payload | 操作人、结果 |
| --- | --- | --- |
| publish | `stationId` 或 `stationIds` 二选一，另传 text 和可选 ackDeadline（Unix 毫秒） | 负责人原子创建一条指令及各岗的目标行，返回共享的 commandId |
| ready | readiness，可选 note | 本岗位；NOT_READY / READY / ISSUE，问题说明随 ISSUE 保存 |
| ack | commandId | 本岗位人工确认 |
| reportIssue | commandId、note（去除首尾空白后 1–300 字符） | 已确认的岗位说明困难，自己的目标转为 BLOCKED |
| resume | commandId | 本岗位解决困难后恢复为 ACKNOWLEDGED |
| complete | commandId | 已确认的本岗位人工报告完成 |
| sync | 整帧为 `{"type":"sync"}` | 请求本身份的全量视图 |

| 服务端 type | 附带字段 | 页面行为 |
| --- | --- | --- |
| snapshot | snapshot 中含 activity、stations、tasks、events、online、throughSeq | 接收当前连接的合法快照后替换视图，开放操作 |
| event | event 中含 eventId、type、activityId、seq、serverTime、payload | 提示已提交的业务变化，服务端紧接着发送可见范围内的快照 |
| result | requestId、ok，可选 commandId 或 code、message | 结束相应操作的等待。失败示例包括 EXPIRED、INVALID_STATE 和 IDEMPOTENCY_CONFLICT |

群发的 payload 示例为 `{"stationIds":["station-1","station-2"],"text":"请核对本岗物资"}`。数组接受 1–50 个不同岗位，全部须属于该活动。服务端为每岗写一条定向发布事件。总控的任务快照中，同一 commandId 可有多行，各行由 stationId 区分。岗位只会看到自己的行与事件。使用相同 requestId 重试时，收件岗位的排列顺序不影响幂等结果，单元素数组也能核实原先以 stationId 提交的请求。

困难上报和恢复分别产生 `command.issueReported` 与 `command.resumed` 事件。目标行在 BLOCKED 状态保留 `issueNote`。恢复执行时清空当前说明，原说明留在执行记录，首次确认时间保持不变。处于 BLOCKED 的岗位应先恢复，再提交完成回执。其他收件岗位独立处理各自的目标。

```json
{"type":"event","event":{"eventId":"event-7","type":"command.acknowledged","activityId":"activity-a","seq":7,"serverTime":1796200000000,"payload":{"stationId":"station-1","commandId":"command-1","summary":"入口签到 确认收到 · 请核对签到名单"}}}
```

`seq` 由 SQLite 按活动在写事务中递增。每个岗位只收到自己的指令、准备状态和记录。相邻可见事件之间可能隔着其他岗位的变化。只有成功应用快照才更新本地水位，收到更大的事件序号不会补出数据，也不会回滚 UI。快照中的在线列表来自同一进程在读取时维护的有效连接集合；业务实体、近期记录和水位取自同一读事务。

**首次连接与恢复。** 注册连接、读取并发送首个快照都在单进程同一段同步执行中完成，中途没有异步等待。后续提交的可见变更按 WebSocket 顺序进入该连接。前端拒绝旧连接回调和低于已应用水位的快照。水位相同的快照仍可更新在线情况。每次进入前台、pageshow、网络恢复均触发检查或重新同步；连接成功后先等快照。自动重连从约 0.5 秒起按倍数退避，带随机抖动；达到上限后继续间隔重试。断线的新点击不会进入发送队列。

**丢回复与漏推送。** 请求第一次提交时生成 requestId，并在当前标签页的 sessionStorage 留下待核实操作。负责人无需猜测指令是否发布成功。按原 requestId 读取或重试，服务端返回持久化结果。广播只在事务提交后；积压或发送错误会关闭相应连接。默认每 30 秒重新发送完整授权快照，即使漏掉一轮推送且连接仍在，也能恢复。每 15 秒以 WebSocket ping 检测连接，默认 45 秒未收到 pong 后清理。心跳由浏览器协议栈应答，人员在岗、消息已读、现实中完成动作分别需要自己的证据。

| 课程知识 | 框架提供 | 工程实现 | 验证位置 |
| --- | --- | --- | --- |
| TCP 之上的持久双向连接 | 浏览器 WebSocket、Fastify 升级、ws 帧与 ping/pong | 授权订阅、连接集合与断线检测 | 集成测试的同岗位多连接与握手 |
| 应用层协议与人机回执 | JSON、Zod 校验 | v1 消息、状态机、接单期限 | 受控时钟测试和独立浏览器流程 |
| 超时与重试 | 浏览器连接事件、SQLite 事务 | 内容指纹、请求结果持久化、条件转换 | 丢回复重启与重复操作测试 |
| 状态恢复 | 有序帧、数据库读事务 | 过滤视图、同步水位、周期快照补偿 | 交错同步、丢推送与恢复测试 |

v0.1 的恢复方式是完整快照。计划中的增量协议需要先定义授权流游标、客户端已应用 lastSeq、服务器 throughSeq 与保留窗口，明确超出窗口时回退全量，再比较不同数据量的代价。TCP 传输、底层帧编解码和操作系统 I/O 多路复用由运行时与依赖提供。
