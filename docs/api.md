# HTTP 接口

所有路径均位于同一服务。写请求携带配置允许的精确 `Origin`，JSON 载荷使用 `application/json`。负责人和岗位分别使用 `stagelink_manager_session` 和 `stagelink_station_session` Cookie。受保护请求以 `role=manager` 或 `role=station` 选择会话，服务端核对凭据对应的实际角色。旧版 `stagelink_session` 仍可用于原角色。省略 `role` 时须只有一个有效身份。示例中的 ID、凭据和时间仅表示字段格式。

| 方法与路径 | 请求与身份 | 成功响应 |
| --- | --- | --- |
| GET /api/health | 无需会话，探测 SQLite | 200 `{"ok":true}` |
| POST /api/register | 无需会话，`{username,password}`，用户名去除首尾空白后 1–80 字符，密码 10–200 字符 | 201 负责人会话（含 username）与 HttpOnly Cookie，重名返回 409 USERNAME_TAKEN |
| POST /api/login | `{username,password}` | 200 会话与 HttpOnly Cookie |
| GET /api/session | 已登录 | 200 `{role,actorId,activityId,stationId}`，负责人另含 username |
| POST /api/logout | 当前页面选择的会话 | 204，清理该角色的 Cookie 和服务端会话 |
| GET /api/activities | 负责人 | 200 自己的活动数组 |
| POST /api/activities | 负责人，`{name,kind,location,startsAt,description}` | 201 活动，含 id；startsAt 可空，用带时区的 ISO 时间 |
| POST /api/activities/:id/stations | 活动负责人，`{name,description}` | 201 岗位，新岗位默认 NOT_READY |
| POST /api/activities/:id/stations/:sid/invite | 活动负责人 | 200 `{url,expiresAt}`；时间为 Unix 毫秒 |
| POST /api/join | `{token}`，来自一次性链接的 fragment | 200 绑定岗位和活动的会话与 Cookie |
| GET /api/activities/:id/snapshot | 活动会话 | 200 授权视图与 throughSeq |
| GET /api/activities/:id/requests/:requestId | 当前会话，只能核实自己在此活动提交的现场操作 | 200 原始 result；没有该请求时返回 404 REQUEST_NOT_FOUND |
| GET /api/activities/:id/records?beforeSeq=N | 活动会话；游标可省 | 200 事件数组，按 seq 倒序，最多 100 条；下一页传最后一条的 seq |

负责人会话的 activityId 和 stationId 均为空；岗位的 actorId 是其 stationId。岗位无权创建活动或邀请他人，读取快照和记录时按岗位过滤。密码采用加盐 scrypt 派生；服务器只持久化会话及邀请令牌的摘要。生成新邀请会替换同岗位之前未使用的邀请，新设备成功兑换时注销旧岗位身份。完整邀请链接只交给对应岗位。

错误响应为 `{"code":"FORBIDDEN","message":"当前身份不能执行此操作"}` 的形式。400 表示输入无效，401 表示未登录、会话到期或登录失败，403 表示来源或权限不符、邀请不可用，409 包含用户名已使用、活动内重名岗位等冲突。注册、登录和加入分别按 IP 限流，每分钟依次为 5、20、20 次，超过限制返回 429。现场指令相关业务错误由 WebSocket result 返回，见[消息协议](protocol.md)。
