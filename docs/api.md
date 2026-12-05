# HTTP 接口

所有路径均位于同一服务。写请求携带配置允许的精确 `Origin`，JSON 载荷使用 `application/json`。负责人和岗位分别使用 `stagelink_manager_session` 和 `stagelink_station_session` Cookie。受保护请求以 `role=manager` 或 `role=station` 选择会话，服务端核对凭据对应的实际角色。旧版 `stagelink_session` 仍可用于原角色。省略 `role` 时须只有一个有效身份。示例中的 ID、凭据和时间仅表示字段格式。

| 方法与路径 | 请求与身份 | 成功响应 |
| --- | --- | --- |
| GET /api/health | 无需会话，探测 SQLite | 200 `{"ok":true}` |
| POST /api/register | 无需会话，用户名去除首尾空白后 1–80 字符，密码 10–200 字符。启用负责人注册码时，请在 `{username,password}` 中加上 `registrationCode` | 201 负责人会话与 HttpOnly Cookie。注册码缺失或错误返回 403 `REGISTRATION_CODE_REQUIRED`，重名返回 409 `USERNAME_TAKEN` |
| POST /api/login | `{username,password}` | 200 会话与 HttpOnly Cookie |
| GET /api/session | 已登录 | 200 `{role,actorId,activityId,stationId}`，负责人另含 username |
| POST /api/logout | 当前页面选择的会话 | 204，清理该角色的 Cookie 和服务端会话 |
| GET /api/activities | 负责人 | 200 自己的活动数组 |
| POST /api/activities | 负责人，`{name,kind,location,startsAt,description}` | 201 活动，含 id；startsAt 可空，用带时区的 ISO 时间 |
| POST /api/activities/:id/stations | 活动负责人，`{name,description}` | 201 岗位，保留兼容准备字段，新岗位默认 NOT_READY |
| POST /api/activities/:id/stations/:sid/remove | 活动负责人，`{}` | 204，归档岗位，撤销该岗邀请与会话。重复删除同一岗位也返回 204 |
| POST /api/activities/:id/stations/:sid/invitations | 活动负责人，`{count,requestId}`，整数 1–100，请求编号为随机 UUID | 200 `{invitations:[{memberId,name,url,expiresAt,inviteVersion}]}`。首次生成名额，重试仅返回这一批仍有效的原链接 |
| POST /api/activities/:id/stations/:sid/invitations/:memberId/renew | 活动负责人，`{}`；成员须属于该活动、岗位 | 200 `{memberId,name,url,expiresAt,inviteVersion}`，为同一成员补发邀请，应到人数保持不变 |
| POST /api/activities/:id/stations/:sid/invitations/:memberId/replace | 活动负责人，`{}`，更换该岗位已加入且仍在册的成员 | 200 `{memberId,name,url,expiresAt,inviteVersion}`，返回新成员的 ID 和一次性邀请。原成员会话与邀请立即失效。重复更换同一原成员不会额外增加名额。 |
| POST /api/activities/:id/stations/:sid/invitations/:memberId/withdraw | 活动负责人，`{}`，撤回指定岗位尚未加入的名额 | 204，对应邀请立即失效，应到人数减少。重复撤回返回 204。成员已经加入时返回 409 MEMBER_JOINED |
| POST /api/activities/:id/stations/:sid/invitations/:memberId/retire | 活动负责人，`{}`，移出已加入的指定成员 | 204，应到人数减少一人，原会话和邀请失效，保留历史到岗及回执。重复移出返回 204；已换下或尚未加入返回 409。 |
| POST /api/activities/:id/stations/:sid/invite | 旧单人入口，活动负责人 | 200 一份人员邀请，含 `{url,expiresAt}`；每次新增一人，不替换同岗其他人 |
| POST /api/join/preview | `{token}`，浏览器可携带当前岗位会话 | 200，返回当前浏览器的成员身份（可为空）和邀请状态。可用邀请附活动、岗位名称及 purpose（join 新成员加入，recover 原成员恢复）。预览不会兑换邀请或切换身份 |
| POST /api/join | `{token,name?,expectedActorId?}`，token 来自一次性链接 fragment，name 为去除首尾空白后的 1–80 字符称呼 | 200，设置该成员的岗位会话。新版页面提交预览时的成员 ID，未登录时传 `null`。身份已变更时返回 409 `STATION_SESSION_CHANGED`，页面重新核对后可再提交 |
| GET /api/activities/:id/snapshot | 活动会话 | 200 授权视图与 throughSeq |
| GET /api/activities/:id/requests/:requestId | 当前会话，只能核实自己在此活动提交的现场操作 | 200 原始 result；没有该请求时返回 404 REQUEST_NOT_FOUND |
| GET /api/activities/:id/records?beforeSeq=N | 活动会话；游标可省 | 200 事件数组，按 seq 倒序，最多 100 条；下一页传最后一条的 seq |
| GET /api/activities/:id/recap.csv?role=manager | 该活动的负责人 | 200，下载 UTF-8 CSV。按岗位列出到岗人数、指令进度、个人回执、困难记录和改令信息。包含已删除岗位的历史，时间列使用 UTC |

负责人会话的 activityId 和 stationId 均为空；工作人员会话仍使用 `role:station`，但 `actorId` 为具体成员 ID，`stationId` 为所属岗位。工作人员无权创建活动或邀请他人，读取快照和记录时按岗位过滤，核实操作结果则按成员身份隔离。密码采用加盐 scrypt 派生；服务器只持久化会话及邀请令牌的摘要。每份完整邀请链接只交给一个人，同岗多位成员加入时不会互相注销会话。省略 name 时保留成员原有称呼，新建未加入成员使用「待加入人员 N」作为占位名称。

批量邀请在一个事务中保存批次、名额、一次性邀请及事件。负责人首次点击生成时创建请求编号，原请求重试沿用同一编号、岗位和人数。已被领取、补发、撤回或过期的原链接会从重试响应中剔除。如同岗位复用编号时更改人数，返回 409 `REQUEST_CONFLICT`。旧版调用可省略请求编号，每次成功调用都会新增名额。

房间快照只包含邀请的版本及有效期。负责人同一标签页中保存待核实的批次编号及人数，刷新后可点「重试原批次」取回仍有效的链接。结果已确认后清除待核实批次，之后需要重新分发时可在对应名额上补发。已加入成员兑换补发邀请须填写原称呼，否则返回 409 `MEMBER_NAME_MISMATCH`，邀请仍可使用。成功兑换后保留本人首次到岗和回执，并替换旧会话。

删除岗位后，负责人快照的 `archivedStations` 提供归档岗位的 ID 和原名，可用于筛选历史任务与个人回执。到岗统计和新指令仅使用在用岗位。活动中可以重建同名岗位，新岗位具有独立 ID。

撤回与兑换各自在 SQLite 写事务里核对成员状态。同一名额同时收到两个请求时，先成功的操作决定结果。撤回成功只记录一次 `staff.invitation_withdrawn` 事件。人员快照的 `hasJoined` 表示成员曾经兑换过邀请，退出、掉线和补发都会保留这个标记。旧服务端省略该字段时，客户端隐藏撤回操作。

快照的 `tasks` 每行表示一个岗位目标，行标识为 `(id, stationId)`。`memberReceipts` 返回新指令发布时该岗收件人的个人确认时间，负责人可读全部，岗位成员仅可读本人。历史指令缺少个人记录时返回 `null`。消息、状态与重试约定见[现场协议](protocol.md)。

快照包含 `attendance:[{stationId,invitedCount,arrivedCount}]` 与 `staff:[{id,stationId,name,invitedAt,arrivedAt,inviteExpiresAt,inviteVersion,hasJoined}]`。负责人可查整场活动，岗位成员只可查本站。`inviteExpiresAt` 为空表示当前没有待兑换邀请。每次生成或补发时，响应和人员快照都带有同一个公开的 `inviteVersion`，用于识别需收起的旧二维码。兑换仍须使用链接中的一次性凭据。连接省略版本号的旧服务时，浏览器按有效期变动收起旧链接。旧库迁移成员用 `invitedAt:0` 表示历史时间未知。工作人员通过 WebSocket `arrive` 确认到岗，此前 `arrivedAt` 为空。

错误响应为 `{"code":"FORBIDDEN","message":"当前身份不能执行此操作"}` 的形式。400 表示输入无效，401 表示未登录、会话到期或登录失败，403 表示来源或权限不符、邀请不可用，409 包含用户名已使用、活动内重名岗位等冲突。注册和登录按来源 IP 限流，每分钟分别为 5 次和 20 次。加入岗位时，同一来源每分钟最多尝试 20 次无效或格式有误的邀请，每份有效邀请另有独立的每分钟 20 次尝试额度。超过对应额度返回 429。同一校园网下的成员使用各自的有效邀请可以同时加入。现场指令相关业务错误由 WebSocket result 返回，见[消息协议](protocol.md)。
