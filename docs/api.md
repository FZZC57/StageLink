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
| POST /api/activities/:id/stations | 活动负责人，`{name,description}` | 201 岗位，保留兼容准备字段，新岗位默认 NOT_READY |
| POST /api/activities/:id/stations/:sid/invitations | 活动负责人，`{count}`，整数 1–100 | 200 `{invitations:[{memberId,name,url,expiresAt,inviteVersion}]}`，每份新增一个人员名额 |
| POST /api/activities/:id/stations/:sid/invitations/:memberId/renew | 活动负责人，`{}`；成员须属于该活动、岗位 | 200 `{memberId,name,url,expiresAt,inviteVersion}`，为同一成员补发邀请，应到人数保持不变 |
| POST /api/activities/:id/stations/:sid/invitations/:memberId/withdraw | 活动负责人，`{}`，撤回指定岗位尚未加入的名额 | 204，对应邀请立即失效，应到人数减少。重复撤回返回 204。成员已经加入时返回 409 MEMBER_JOINED |
| POST /api/activities/:id/stations/:sid/invite | 旧单人入口，活动负责人 | 200 一份人员邀请，含 `{url,expiresAt}`；每次新增一人，不替换同岗其他人 |
| POST /api/join | `{token,name?}`，token 来自一次性链接 fragment；name 去除首尾空白后为 1–80 字符的姓名或称呼 | 200 绑定具体成员、岗位与活动的会话及 Cookie；省略 name 兼容旧客户端 |
| GET /api/activities/:id/snapshot | 活动会话 | 200 授权视图与 throughSeq |
| GET /api/activities/:id/requests/:requestId | 当前会话，只能核实自己在此活动提交的现场操作 | 200 原始 result；没有该请求时返回 404 REQUEST_NOT_FOUND |
| GET /api/activities/:id/records?beforeSeq=N | 活动会话；游标可省 | 200 事件数组，按 seq 倒序，最多 100 条；下一页传最后一条的 seq |

负责人会话的 activityId 和 stationId 均为空；工作人员会话仍使用 `role:station`，但 `actorId` 为具体成员 ID，`stationId` 为所属岗位。工作人员无权创建活动或邀请他人，读取快照和记录时按岗位过滤，核实操作结果则按成员身份隔离。密码采用加盐 scrypt 派生；服务器只持久化会话及邀请令牌的摘要。每份完整邀请链接只交给一个人，同岗多位成员加入时不会互相注销会话。省略 name 时保留成员原有称呼，新建未加入成员使用「待加入人员 N」作为占位名称。

批量邀请在一个事务里新增对应成员及一次性邀请；`count` 指该岗位新增工作人员人数，不是来宾名额。补发只替换指定成员的未用邀请，不立即注销其已登录会话；新邀请兑换成功后才替换该成员的旧设备会话，其他同岗成员不受影响。补发保留成员 ID、首次到岗时间及应到人数；使用旧单人入口或再次批量生成则会新增人员。时间均为 Unix 毫秒，邀请期限只控制兑换，不会把人员从应到名单移除。

邀请 token 原文只在生成或补发的响应中返回，不包含在快照里，也不能从持久化摘要还原。页面刷新后需要再次分发时，应补发原成员邀请，不应为同一人新增成员。

撤回与兑换各自在 SQLite 写事务里核对成员状态。同一名额同时收到两个请求时，先成功的操作决定结果。撤回成功只记录一次 `staff.invitation_withdrawn` 事件。人员快照的 `hasJoined` 表示成员曾经兑换过邀请，退出、掉线和补发都会保留这个标记。旧服务端省略该字段时，客户端隐藏撤回操作。

快照的 `tasks` 每行表示一个岗位目标，`id` 为指令 ID。同一条多岗位指令在负责人快照里有多行，行标识为 `(id, stationId)`；岗位会话仅能读取自己的行与记录。请求核实接口返回整次发布的原始结果及一个 `commandId`，不会为各目标生成不同指令 ID。发布仍通过 WebSocket 完成，载荷与原请求重试规则见[消息协议](protocol.md)。

快照包含 `attendance:[{stationId,invitedCount,arrivedCount}]` 与 `staff:[{id,stationId,name,invitedAt,arrivedAt,inviteExpiresAt,inviteVersion,hasJoined}]`。负责人可查整场活动，岗位成员只可查本站。`inviteExpiresAt` 为空表示当前没有待兑换邀请。每次生成或补发时，响应和人员快照都带有同一个公开的 `inviteVersion`，用于识别需收起的旧二维码。兑换仍须使用链接中的一次性凭据。连接省略版本号的旧服务时，浏览器按有效期变动收起旧链接。旧库迁移成员用 `invitedAt:0` 表示历史时间未知。工作人员通过 WebSocket `arrive` 确认到岗，此前 `arrivedAt` 为空。

错误响应为 `{"code":"FORBIDDEN","message":"当前身份不能执行此操作"}` 的形式。400 表示输入无效，401 表示未登录、会话到期或登录失败，403 表示来源或权限不符、邀请不可用，409 包含用户名已使用、活动内重名岗位等冲突。注册、登录和加入分别按 IP 限流，每分钟依次为 5、20、20 次，超过限制返回 429。现场指令相关业务错误由 WebSocket result 返回，见[消息协议](protocol.md)。
