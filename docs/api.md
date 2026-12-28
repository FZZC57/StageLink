# HTTP 接口

写请求必须携带服务端允许的 `Origin`，JSON 请求体使用 `application/json`。以下示例中的 ID、凭据和时间只表示字段格式。

## 会话和权限

负责人使用 `stagelink_manager_session` Cookie，工作人员使用 `stagelink_station_session` Cookie。旧版 `stagelink_session` 在有效期内仍可用于原角色。两种身份都已登录时，请用 `?role=manager` 或 `?role=station` 指明要使用的身份，省略参数会收到 `400 ROLE_REQUIRED`。服务端仍会校验所选身份的 Cookie 和活动权限。

负责人会话的 `activityId` 和 `stationId` 均为 `null`。工作人员的 `actorId` 是成员 ID，`stationId` 是所属岗位 ID。工作人员只能查看本岗信息，点名指令还要求本人在收件名单中。每个人只能查询自己提交的操作结果。

负责人密码使用随机盐和 scrypt 派生。会话和邀请的凭据只在数据库中保存摘要。浏览器通过 HttpOnly Cookie 发送会话凭据，邀请链接中的一次性凭据由加入页面单独提交。

## 账号、活动与岗位

| 方法与路径 | 请求与身份 | 成功响应 |
| --- | --- | --- |
| GET /api/health | 无需会话，探测 SQLite | 200 `{"ok":true}` |
| POST /api/register | 无需会话，用户名去除首尾空白后 1–80 字符，密码 10–200 字符。启用负责人注册码时，请在 `{username,password}` 中加上 `registrationCode` | 201 负责人会话与 HttpOnly Cookie。注册码缺失或错误返回 403 `REGISTRATION_CODE_REQUIRED`，重名返回 409 `USERNAME_TAKEN` |
| POST /api/login | `{username,password}` | 200 会话与 HttpOnly Cookie |
| GET /api/session | 已登录 | 200 `{role,actorId,activityId,stationId}`，负责人另含 username |
| POST /api/logout | 当前页面选择的会话 | 204，清理该角色的 Cookie 和服务端会话 |
| GET /api/activities | 负责人 | 200 自己的活动数组 |
| POST /api/activities | 负责人，必填 `name`，可选 `kind`、`location`、`startsAt`、`description` | 201 活动，含 id。`startsAt` 可为 `null` 或带时区的 ISO 时间 |
| POST /api/activities/:id/stations | 活动负责人，必填 `name`，可选 `description` | 201 岗位，新岗位默认 `NOT_READY`，尚无工作人员 |
| POST /api/activities/:id/stations/:sid/remove | 活动负责人，`{}` | 204，归档岗位，撤销该岗邀请与会话。重复删除同一岗位也返回 204 |

## 邀请、补发和换人

| 方法与路径 | 请求与身份 | 成功响应 |
| --- | --- | --- |
| POST /api/activities/:id/stations/:sid/invitations | 活动负责人，`count` 为 1–100 的整数，可选 `requestId` 为 UUID | 200 `{invitations:[{memberId,name,url,expiresAt,inviteVersion}]}`。带编号重试时仅返回这批仍有效的链接 |
| POST /api/activities/:id/stations/:sid/invitations/:memberId/renew | 活动负责人，`{}`；成员须属于该活动、岗位 | 200 `{memberId,name,url,expiresAt,inviteVersion}`，为同一成员补发邀请，应到人数保持不变 |
| POST /api/activities/:id/stations/:sid/invitations/:memberId/replace | 活动负责人，`{}`，更换该岗位已加入且仍在册的成员 | 200 `{memberId,name,url,expiresAt,inviteVersion}`，返回新成员的 ID 和一次性邀请。原成员会话与邀请立即失效。重复更换同一原成员不会额外增加名额。 |
| POST /api/activities/:id/stations/:sid/invitations/:memberId/withdraw | 活动负责人，`{}`，撤回指定岗位尚未加入的名额 | 204，对应邀请立即失效，应到人数减少。重复撤回返回 204。成员已经加入时返回 409 MEMBER_JOINED |
| POST /api/activities/:id/stations/:sid/invitations/:memberId/retire | 活动负责人，`{}`，移出已加入的指定成员 | 204，应到人数减少一人，原会话和邀请失效，保留历史到岗及回执。重复移出返回 204；已换下或尚未加入返回 409。 |
| POST /api/activities/:id/stations/:sid/invite | 旧单人入口，活动负责人 | 200 一份人员邀请，含 `{url,expiresAt}`；每次新增一人，不替换同岗其他人 |
| POST /api/join/preview | `{token}`，可携带当前工作人员会话 | 200 `{current, invitation}`。`current` 为当前成员资料或 `null`，`invitation.state` 为 `available`、`current` 或 `unavailable`。可用邀请另含活动名、岗位名及 `purpose`（`join` 加入，`recover` 恢复） |
| POST /api/join | `{token,name?,expectedActorId?}`，token 来自一次性链接 fragment，name 为去除首尾空白后的 1–80 字符称呼 | 200，设置该成员的岗位会话。新版页面提交预览时的成员 ID，未登录时传 `null`。身份已变更时返回 409 `STATION_SESSION_CHANGED`，页面重新核对后可再提交 |

负责人为每位工作人员分发独立的链接。打开链接只会预览邀请。若浏览器已登录成员 A，确认加入成员 B 的岗位后，**同一浏览器的岗位会话会切换到 B**。A 的原有到岗及回执记录仍归 A。需要同时操作两个成员时，请使用不同设备或独立的浏览器配置文件。

## 快照、操作结果和记录

| 方法与路径 | 请求与身份 | 成功响应 |
| --- | --- | --- |
| GET /api/activities/:id/snapshot | 活动会话 | 200 当前身份可见的快照，含 `throughSeq` |
| GET /api/activities/:id/requests/:requestId | 当前会话，只能核实自己在此活动提交的现场操作 | 200 原始 result；没有该请求时返回 404 REQUEST_NOT_FOUND |
| GET /api/activities/:id/records?beforeSeq=N | 活动会话；游标可省 | 200 事件数组，按 seq 倒序，最多 100 条；下一页传最后一条的 seq |
| GET /api/activities/:id/recap.csv?role=manager | 该活动的负责人 | 200，下载 UTF-8 CSV。按岗位列出到岗人数、指令进度、个人回执、困难记录和改令信息。包含已删除岗位的历史，时间列使用 UTC |

## 邀请重试与成员身份

批量邀请在一个事务中保存批次、名额、一次性邀请及事件。网页首次生成时创建 `requestId`，重试时沿用同一编号、岗位和人数。已领取、补发、撤回或过期的原链接不再返回。同一岗位复用编号但更改人数时，接口返回 `409 REQUEST_CONFLICT`。如果没有提供请求编号，每次成功调用都会新增名额。

负责人所在标签页会保留尚未核实的批次编号和人数。刷新后可点「重试原批次」取回有效链接。批次已确认后，需重新发放链接时可直接补发。

网页要求换设备的成员填写原称呼，重名时也无需输入界面上的短编号。接口允许省略 `name`，此时沿用名册上的称呼。若提交的称呼与原成员不符，则返回 `409 MEMBER_NAME_MISMATCH`，邀请仍可用。成功兑换后，原成员的旧会话失效，首次到岗和个人回执保留。

## 快照字段

删除岗位后，负责人快照的 `archivedStations` 提供归档岗位的 ID 和原名，供查阅历史任务和个人回执。到岗统计和新指令只涉及在用岗位。活动中可以重建同名岗位，新岗位使用独立 ID。

撤回与兑换各自在 SQLite 写事务里核对成员状态。同一名额同时收到两个请求时，先成功的操作决定结果。撤回成功只记录一次 `staff.invitation_withdrawn` 事件。人员快照的 `hasJoined` 表示成员曾经兑换过邀请，退出、掉线和补发都会保留这个标记。旧服务端省略该字段时，客户端隐藏撤回操作。

快照的 `tasks` 每行表示一个岗位目标，行标识为 `(id, stationId)`。`memberReceipts` 返回新指令发布时该岗收件人的个人确认时间，负责人可读全部，岗位成员仅可读本人。历史指令缺少个人记录时返回 `null`。消息、状态与重试约定见[现场协议](protocol.md)。

`attendance` 按岗位返回 `stationId`、`invitedCount` 和 `arrivedCount`。`staff` 按在册名额返回 `id`、`stationId`、`name`、`invitedAt`、`arrivedAt`、`inviteExpiresAt`、`inviteVersion` 和 `hasJoined`。

- `arrivedAt` 记录首次到岗时间。工作人员通过 `arrive` 确认本人到岗，或通过 `ready` 上报 `READY` 时补记本人到岗。尚未到岗时该值为 `null`。
- `inviteExpiresAt` 为 `null` 表示没有待兑换邀请。`inviteVersion` 用来识别补发后失效的旧二维码，不能用来兑换邀请。
- `invitedAt: 0` 表示旧库迁移时无法确定最初的邀请时间。

## 错误与限流

错误响应采用 `{"code":"FORBIDDEN","message":"当前身份不能执行此操作"}` 的格式。400 表示输入无效，401 表示未登录、会话到期或登录失败，403 表示来源或权限不符、邀请不可用。用户名已使用、活动内岗位重名等冲突返回 409。

注册和登录按来源 IP 分别限制为每分钟 5 次和 20 次。加入岗位时，同一来源每分钟最多尝试 20 次无效或格式有误的邀请。每份有效邀请另有每分钟 20 次的独立额度。超过对应限制返回 429。同一校园网下的成员可以同时使用各自的有效邀请。
