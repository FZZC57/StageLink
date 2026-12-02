# HTTP 接口

所有路径均位于同一服务。写请求携带配置允许的精确 `Origin`，JSON 载荷使用 `application/json`，浏览器同源请求携带 `stagelink_session` Cookie。示例中的 ID、凭据和时间仅表示字段格式。

| 方法与路径 | 请求与身份 | 成功响应 |
| --- | --- | --- |
| GET /api/health | 无需会话，探测 SQLite | 200 `{"ok":true}` |
| POST /api/login | `{username,password}` | 200 会话与 HttpOnly Cookie |
| GET /api/session | 已登录 | 200 `{role,actorId,activityId,stationId}` |
| POST /api/logout | 当前会话 | 204，清理 Cookie 和服务端会话 |
| GET /api/activities | 负责人 | 200 自己的活动数组 |
| POST /api/activities | 负责人，`{name,kind,location,startsAt,description}` | 201 活动，含 id；startsAt 可空，用带时区的 ISO 时间 |
| POST /api/activities/:id/stations | 活动负责人，`{name,description}` | 201 岗位，新岗位默认 NOT_READY |
| POST /api/activities/:id/stations/:sid/invite | 活动负责人 | 200 `{url,expiresAt}`；时间为 Unix 毫秒 |
| POST /api/join | `{token}`，来自一次性链接的 fragment | 200 绑定岗位和活动的会话与 Cookie |
| GET /api/activities/:id/snapshot | 活动会话 | 200 授权视图与 throughSeq |
| GET /api/activities/:id/requests/:requestId | 当前会话，只能核实自己在此活动提交的现场操作 | 200 原始 result；没有该请求时返回 404 REQUEST_NOT_FOUND |
| GET /api/activities/:id/records?beforeSeq=N | 活动会话；游标可省 | 200 事件数组，按 seq 倒序，最多 100 条；下一页传最后一条的 seq |

负责人会话的 activityId 和 stationId 均为空；岗位的 actorId 是其 stationId。岗位无权创建活动或邀请他人，读取快照和记录时按岗位过滤。密码采用加盐 scrypt 派生；服务器只持久化会话及邀请令牌的摘要。生成新邀请会替换同岗位之前未使用的邀请，新设备成功兑换时注销旧岗位身份。完整邀请链接只交给对应岗位。

快照的 `tasks` 每行表示一个岗位目标，`id` 为指令 ID。同一条多岗位指令在负责人快照里有多行，行标识为 `(id, stationId)`；岗位会话仅能读取自己的行与记录。请求核实接口返回整次发布的原始结果及一个 `commandId`，不会为各目标生成不同指令 ID。发布仍通过 WebSocket 完成，载荷与原请求重试规则见[消息协议](protocol.md)。

错误响应为 `{"code":"FORBIDDEN","message":"当前身份不能执行此操作"}` 的形式。400 表示输入无效，401 表示未登录/会话到期/登录失败，403 表示来源或权限不符、邀请不可用，409 包含活动内重名岗位等冲突，429 表示登录或加入尝试过多。当前按 IP 对登录和加入分别限制，每分钟各 20 次。现场指令相关业务错误由 WebSocket result 返回，见[消息协议](protocol.md)。
