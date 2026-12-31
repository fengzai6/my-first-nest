# 对外接口的 API Key 认证与管理

## 用脚本查询本人最近一次手动发起的附件清理状态

你在「附件管理」提交了清理任务，想让服务器上的监控脚本判断它是否完成。给脚本单独签发一把个人 API Key，只授权它读取清理状态。提交清理和管理密钥都由你登录后操作。

### 在个人设置创建密钥

1. 用提交清理任务的账户登录，打开「个人设置 → API Keys」（`/settings?tab=api-keys`），点击「创建密钥」。
2. 名称填「清理监控」，只勾选「读取附件清理状态」（`attachment-cleanup:read`），按页面标注的时区选择未来的到期时间。该选项要求账户当前拥有 `attachment:read` 权限或 `SuperAdmin` 特殊角色。
3. 创建后记下密钥 ID，点击「复制密钥」，把**仅展示一次**的明文存入部署环境的密钥管理工具。勾选「我已保存密钥」后关闭窗口。

### 从脚本所在的环境读取状态

将明文注入环境变量 `API_KEY`。`API_BASE_URL` 填服务地址，省略 `/api` 和末尾斜杠，例如本机默认的 `http://127.0.0.1:3000`。跨主机调用使用 HTTPS。

```bash
printf 'X-API-Key: %s\n' "$API_KEY" |
  curl -sS -i --fail-with-body -H @- \
    "$API_BASE_URL/api/external/attachment-cleanups/latest"
```

`-H @-` 让 curl 从标准输入读取请求头，`-i` 显示 HTTP 状态和响应头。`--fail-with-body` 在 HTTP 错误时保留响应体，并以非零状态退出。

密钥只放在一个 `X-API-Key` 请求头中。把密钥拼进 URL 可能让它进入代理日志和浏览器历史。关闭 `curl -v` 和 Shell 命令跟踪，避免在 CI 日志里打印请求头和签发响应。

**没有匹配记录时，HTTP 200 返回 `{"job":null}`。** 脚本可以报告「暂无手动清理记录」。确需执行清理时，用同一账户在「后台管理 → 附件管理 → 最近清理任务」点击「触发清理」，提交成功后再查询。Web 按钮还需要 `attachment:manage` 权限。这项操作会物理删除超过保留期的软删除附件和孤儿附件。

例如，任务 `11` 完成后，查询返回 HTTP 200 和以下 JSON。

```json
{
  "job": {
    "id": "11",
    "status": "completed",
    "progress": 100,
    "createdAt": "2026-10-01T01:00:00.000Z",
    "finishedAt": "2026-10-01T01:01:00.000Z"
  }
}
```

附件管理页展示全站最近一次清理。外部接口只查密钥所属账户手动提交的清理，排除定时任务、其他账户的任务和软删除记录，再按创建时间倒序取第一条，时间相同取 ID 较大的任务。超级管理员也只看本人的记录。响应只含上面五个任务字段，提交人、任务参数、错误详情和清理结果留在系统内。

### 判断监控结果

**HTTP 200 表示查询成功，`job.status` 仍可能是 `failed`。** 监控脚本应分别判断请求和任务的结果。

1. 先看 HTTP 状态。请求失败时按错误码处理，任务结果暂时未知。
2. 收到 `200` 后检查 `job` 是否为 `null`。有记录时按字符串核对 `job.id`。轮询期间若 ID 变化，后续状态属于另一次提交。
3. 用 `job.status` 判断清理结果。`queued`、`delayed`、`active` 表示等待或执行中，可稍后再查。`completed` 表示完成，`failed` 应报告清理失败，`cancelled` 表示取消。`progress` 是百分比，`finishedAt` 可为 `null`。

### 核对哪把密钥获得了放行

回到「API Keys」，按名称搜索「清理监控」，点击「刷新」，用 ID 定位刚才的密钥。看「授权放行」里的累计次数 `allowedCount` 和最近放行时间 `lastAllowedAt`。新钥初始值分别为 `0` 和 `null`。

守卫在调用业务代码**之前**记录放行。通过校验的调试请求、返回 `{"job":null}` 的查询、放行后读取任务失败的请求都会消耗额度并更新这两个字段。被守卫拒绝的 `401`、`403`、`429` 不更新它们。要确认脚本已部署成功，请检查实际进程收到的 HTTP 状态和响应体。

### 换钥、回退和撤销

1. 在旧钥到期前点击「开始轮换」，设置新到期时间，点击「签发新密钥」并保存明文。新钥沿用原账户、名称和 scope。两把密钥同时有效，各自到期、独立计数。保留旧钥以备回退。
2. 把各实例的 `API_KEY` 换成新钥并让配置生效。用实际进程重新查询，核对响应，再到「管理轮换」对照双方的 ID、到期时间和放行记录，检查旧钥是否仍有流量。
3. **切换成功**时，确认所有调用端都已切换，选择「撤销旧钥」。**部署失败**时，先把调用端切回仍有效的旧钥，验证通过后选择「撤销新钥」。

确认窗口会列出要撤销和要保留的密钥。若列表刷新后原来的配对已失效，页面会要求重新选择。若两个标签页同时提交相反的选择，先完成的撤销返回 `204`，另一条请求返回 `409`，保留一把有效密钥。此时刷新列表，按 ID 核对保留的是哪一把。

脚本下线时，核对 ID，对该脚本仍有效的每把密钥执行「撤销」。撤销不可恢复，提交后该密钥发起的新请求会收到 `401`。其他密钥和登录会话可继续使用。

## 角色权限变更后，密钥还能用吗

超级管理员在「后台管理 → 角色管理 → 编辑角色」点击「更新」时，勾选的权限会替换该角色的整份权限列表。直接调用 `PATCH /api/roles/:id` 时，省略 `permissions` 会保留原权限，提交 `{"permissions":[]}` 会清空该角色的权限。

- **授予权限后**，账户只要通过一个角色获得「读取附件管理信息」（`attachment:read`），刷新「API Keys」即可选择 `attachment-cleanup:read`。已签发密钥的 scope 保持原值。超级管理员的密钥也需要显式授予该 scope。
- **收回权限后**，若其他角色也未授予 `attachment:read`，且账户没有 `SuperAdmin` 特殊角色，已发密钥下次查询清理状态会收到 `403`。创建或轮换包含该 scope 的密钥也会收到 `403`。仅有 `attachment:manage` 的普通账户同样受限。同一把密钥已获授的 `profile:read` 仍可使用。
- **恢复权限后**，已获授该 scope 且仍有效的密钥可以继续查询。要永久停用某把密钥，在「API Keys」中撤销它。

停用账户会让该账户的所有密钥认证失败。重新启用账户后，仍在有效期内且未撤销的密钥可以按当前权限使用。

## 限频和错误处理

外部请求先经过全局 `AppThrottlerGuard`，同一 IP 访问同一接口默认每 60 秒最多 60 次请求，配置项为 `THROTTLER_TTL`（毫秒）和 `THROTTLER_LIMIT`。同一出口的多个进程共用这份额度。Redis 客户端缺失或运行时计数失败时，这一层会放行。

整合版 Docker 中，Nginx 将 `/api` 请求转发到 `127.0.0.1:3000`（`docker/nginx.conf:40`），由于 Nest 未启用 Express 的 `trust proxy`，不同用户经同一代理访问同一外部路由时可能共享 IP 额度，即使各自的密钥还有余量，也可能先触发全局限频并收到 `429`。

同一把密钥在所有外部接口共享额度，**每个固定 60 秒窗口最多放行 30 次**。窗口从首次放行开始，结束后的下一次放行开启新窗口，累计次数 `allowedCount` 继续递增。例如同一把密钥在窗口内获准读取资料 20 次、读取密钥信息 10 次，窗口结束前再读就会遇到 `429`。响应里的 `X-RateLimit-*` 只反映全局限流器的额度。

| HTTP 状态 | 调用方如何处理                                                                                                                            |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `400`     | 检查 ID、分页和到期时间，移除未知字段、未知或重复的 scope。`expectedPartnerId` 只能传一个十进制 ID 字符串，空值或重复传参都会被拒绝。     |
| `401`     | 检查 `X-API-Key` 是否缺失、重复、格式错误或值无效，再核对到期时间、撤销状态和账户是否停用或软删除。管理请求检查登录令牌。                 |
| `403`     | 核对密钥获授的 scope 和账户当前的业务权限。缺少 scope 需另行创建密钥，账户权限变更后刷新授权范围。                                        |
| `404`     | 轮换或撤销的目标 ID 不存在或属于其他账户。核对当前登录账户和路径中的 ID。                                                                 |
| `409`     | 开始轮换时，目标已过期、已撤销或已有有效配对。条件撤销时，双方已不满足配对条件。刷新列表核对双方状态。                                    |
| `429`     | IP 或密钥达到上限。按 `Retry-After` 给出的秒数等待后再请求。                                                                              |
| `503`     | 对 GET 退避重试。外部请求在守卫校验凭据、权限或额度时遇到服务故障，会在放行前被拒绝。放行后查询任务失败也会返回 `503`，此时已经消耗额度。 |

创建或轮换超时、连接中断时，先刷新列表按名称、创建时间、ID 和轮换关系核对结果。已签发却没拿到明文时，撤销那把新钥再重新签发。重复提交创建请求可能产生多把同名密钥。

## HTTP 接口速查

### 外部进程用 X-API-Key 读取

| GET 路径                                   | 必需的 scope              | HTTP 200 响应                                                              |
| ------------------------------------------ | ------------------------- | -------------------------------------------------------------------------- |
| `/api/external/attachment-cleanups/latest` | `attachment-cleanup:read` | `job` 为上述状态对象或 `null`                                              |
| `/api/external/profile`                    | `profile:read`            | 所属账户的 `id` 和 `username`                                              |
| `/api/external/key`                        | `key:read`                | 当前密钥的 `id`、`name`、`scopes`、`createdAt`、`expiresAt` 和 `revokedAt` |

Swagger 授权窗口也支持 `X-API-Key`。只获授清理状态的密钥访问后两个接口会收到 `403`。外部接口只认 API Key，同时带上其他账户的 Bearer Token 也按密钥归属查询。

### 登录账户用 JWT 管理

管理接口从 JWT 取得所有者 ID，管理员也只能管理自己的密钥。在管理端将本人的 Access Token 注入 `ACCESS_TOKEN`，用以下命令查询有效的「清理监控」密钥。

```bash
printf 'Authorization: Bearer %s\n' "$ACCESS_TOKEN" |
  curl -sS -i --fail-with-body -H @- -G "$API_BASE_URL/api/account/api-keys" \
    --data-urlencode 'search=清理监控' --data 'status=active&page=1&pageSize=20'
```

| 请求                                    | 参数与响应                                                                                                                                                     |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/account/api-keys/scopes`      | 返回 `rateLimitPerMinute: 30` 和 `scopes` 数组。每项有 `code`、`label`、`description`、`path`、`available`。`path` 已含 `/api`，`available` 表示此刻可否分配。 |
| `POST /api/account/api-keys`            | 以 `application/json` 提交 `name`、`scopes` 和 `expiresAt`。`200` 返回管理项及一次性的 `apiKey`。                                                              |
| `GET /api/account/api-keys`             | 返回 `list`、`total`、`page`、`pageSize`。默认第 1 页，每页 20 条，最多 100 条，按创建时间和 ID 倒序。                                                         |
| `POST /api/account/api-keys/:id/rotate` | 只提交 `{"expiresAt":"2030-12-31T16:00:00+08:00"}`。`200` 返回新钥的管理项及一次性的 `apiKey`。                                                                |
| `DELETE /api/account/api-keys/:id`      | 路径中的 `id` 是要撤销的密钥 ID。可选查询参数 `expectedPartnerId` 是要保留的密钥 ID（字符串）。撤销成功或目标已撤销时返回 `204`，响应体为空。                  |

「清理监控」的创建请求体只申请一个 scope。

```json
{
  "name": "清理监控",
  "scopes": ["attachment-cleanup:read"],
  "expiresAt": "2030-06-30T16:00:00+08:00"
}
```

- `name` 去除首尾空白后须有 1 至 64 个 Unicode 码点。合法代理对按一个码点计数，变体选择符单独计数，因此 `❤️` 占两个码点。禁止 NUL 和未配对的 UTF-16 代理码元。
- `scopes` 至少选一项且互不重复。`expiresAt` 必须晚于当前时间，格式为 `YYYY-MM-DDTHH:mm:ss` 后接 `Z` 或 `±HH:mm`，小时为 00 至 23，秒后可带 1 至 3 位小数。
- 列表先筛选再分页。`search` 按名称做忽略大小写的子串匹配，`%` 和 `_` 按字面搜索。`status` 可选 `active`、`expired`、`revoked`，省略则包含全部状态。已撤销优先于已过期，未撤销且到期时间晚于数据库当前时间的密钥为 `active`。

管理项在 `/api/external/key` 的六个字段上增加 `status`、`keyHint`、`lastAllowedAt`、`allowedCount`、`replacesKeyId` 和 `rotationPartner`。`keyHint` 为 `ak_…` 加末四位，历史密钥可为 `null`。同名或提示相同的密钥用字符串 `id` 区分。

### 如何识别轮换中的另一把密钥

假设旧钥 A 轮换出新钥 B。`replacesKeyId` 记录签发关系，直接创建的密钥该字段为 `null`，B 的值是 A 的 ID。任一方过期或撤销后，B 仍保留这个 ID。

`rotationPartner` 只在双方均为 `active` 时返回对象，包含对方的 `id`、`keyHint`、`expiresAt`、`lastAllowedAt`、`allowedCount` 和 `role`。即使两把密钥分在不同页，也能查看对方的到期时间和放行记录。**`role` 描述对方**，所以 A 看到 `replacement`，B 看到 `previous`。

每把密钥同时只能参与一对轮换。任一方过期或撤销后，这一对的 `rotationPartner` 变为 `null`。只要原有 scope 仍可分配，就可以用仍有效的一方再次轮换。

### 如何撤销一把并保留另一把

假设旧钥 A 的 ID 为 `31`，新钥 B 的 ID 为 `74`。在「管理轮换」中确认撤销时，Web 把**要保留的那把**的 ID 放进 `expectedPartnerId`。

- 切换完成，撤销 A 并保留 B，用 `DELETE /api/account/api-keys/31?expectedPartnerId=74`。
- 部署回退，撤销 B 并保留 A，用 `DELETE /api/account/api-keys/74?expectedPartnerId=31`。

服务端优先判断路径中目标密钥的归属和撤销状态。目标不存在或属于他人时返回 `404`，本人的目标已撤销时仍返回 `204`。传入 `expectedPartnerId` 后，只有两把密钥都属于当前账户、仍有效且互为轮换对象，服务端才会撤销目标。任一方过期，或要保留的密钥已撤销、不存在、属于他人或配对不符时，统一返回 `409` 并提示刷新。

直接撤销或紧急停用可省略 `expectedPartnerId`，服务端只处理路径中的目标，不检查另一把密钥。

## 如何给另一个业务模块接入只读 scope

个人 API Key 代表账户委托给进程的有限权限。全局 JWT 和 RBAC 从 `request.user` 识别登录用户。若把密钥映射成这个用户，原本只需查询清理进度的脚本就可能获得内部管理接口的权限。外部路由单独使用 `request.apiKey`，包含密钥元数据和所属账户的最小资料。

1. 在 `common/constants/api-key.ts` 的 `API_KEY_SCOPE` 声明专用 scope，在 `api-key-access.service.ts` 的 `SCOPE_DETAILS` 登记名称、说明、完整 GET 路径和所需的 `permission`。例如清理状态绑定 `PermissionCode.ATTACHMENT_READ`。`describeScopes` 展示可用性。创建和轮换时服务端复核全部 scope，调用时只复核当前路由所需的 scope。
2. 在业务模块导入 `ApiKeysModule`，注册独立的对外控制器。参照 `BackgroundTasksModule` 的 `ExternalAttachmentCleanupsController`，给 GET 方法加上 `@RequireApiKeyScope(...)` 并传入新 scope。组合装饰器把跳过 JWT、声明 scope、绑定 `ApiKeyGuard` 和 Swagger 安全声明放在一起。单独使用 `@Public()` 会缺少密钥校验。
3. 从 `request.apiKey.profile.id` 取得所有者，在数据库查询中限定归属并显式选取返回字段。例如 `JobRecordService.findLatestManualStatus` 同时限定任务名 `cleanup-attachments`、触发方式 `manual` 和提交人。用 E2E 验证跨账户隔离、权限收回、空记录和返回字段。

## 存储、并发与审计

服务端用 `randomBytes(32)` 生成 256 位随机值，经 Base64URL 编码后加 `ak_` 前缀。认证时对完整密钥计算 SHA-256 摘要，走唯一索引匹配密钥并关联账户。`keyHash` 设置 `select: false` 和 `@Exclude()`，响应显式挑选字段。创建、轮换、列表、授权范围和外部读取的成功响应都带 `Cache-Control: no-store`。

### 为什么把密钥额度放在 PostgreSQL

密钥和账户状态都在 PostgreSQL 中。每次认证直接查库，撤销提交后即可拒绝新请求。所有服务进程共享同一把密钥的固定窗口，多个进程同时争抢最后一次额度时只有一个请求能获准。

查询清理状态时，`ApiKeyAccessService.authorize` 先锁定密钥和账户行，获锁后在同一事务内复核账户是否具有 `SuperAdmin` 角色或 `attachment:read` 权限，再核算额度。如果等待行锁期间提交的撤权使账户失去读取权限，本次请求返回 `403`，不消耗额度。创建和轮换也在获锁后复核所需权限。`profile:read` 和 `key:read` 直接进入额度校验。

核算额度时，服务端复查账户状态、密钥归属、撤销标记和 scope，再按获锁后的数据库时间判断密钥是否到期、窗口是否需要重置。放行时原子更新窗口计数、累计次数和最近放行时间。代价是每次读取都要查库，放行还要写库，同一把密钥的并发请求可能等待行锁。

轮换时，服务端锁定原钥后再查有效配对，避免并发签出两把新钥。条件撤销时，服务端在事务内按 ID 升序锁定双方，再核对配对关系和有效期。这样两个标签页按相反方向撤销时，后取得锁的请求能看到前一次撤销，避免误撤剩下的密钥。重复撤销只保留首次撤销时间。

### 如何追查一次调用

有 `Developer` 或 `SuperAdmin` 特殊角色的用户可在「日志」按用户 ID 和类别筛选，打开详情查看 `context`。

- `Auth` 事件记录创建、轮换、首次撤销及对应的 `apiKeyId`、`replacesKeyId`。
- `HTTP` 日志通过 `userId`、`context.apiKeyId` 和 `context.apiKeyScope` 标明归属和路由所需的 scope。守卫确认密钥身份后就写入请求上下文，因此可以定位已识别密钥的 `403` 和按密钥限频的 `429`。IP 限频先于密钥认证，此时还没有密钥 ID。

应用会遮盖异常响应和日志 URL、消息中的密钥及摘要。

## 部署、数据库升级与回滚

**部署时让 Nest 应用进程与 PostgreSQL 会话使用相同时区，推荐统一为 UTC。** 迁移中的 `api_keys.created_at` 和 `job_runs.created_at` 都是无时区的 `timestamp`。在关闭自动同步的迁移库上，若数据库会话按 UTC 写入，应用按中国标准时间（UTC+8）把历史值解释为本地时间，返回的 `createdAt` 会偏差 8 小时。两端都用 UTC 时，返回时间与写入时刻一致。

密钥的到期时间 `expires_at`、撤销时间 `revoked_at`、限频窗口起点 `window_started_at` 和最近放行时间 `last_allowed_at` 均为 `timestamptz`。任务的 `finished_at` 也带时区。

仅执行迁移并关闭自动同步时，`main` 分支的附件清理任务可能因列名不一致而失败。清理任务查询 `attachments.uploaded_by`，迁移创建的是 `attachments.uploaded_by_id`。此时 API Key 认证和状态查询仍可成功，监控收到 HTTP 200 且 `job.status` 为 `failed` 时，应报告清理失败。

确认 `DATABASE_URL` 指向目标库。对使用迁移管理结构的数据库，在仓库根目录运行 `pnpm --filter @my-first-nest/server run db:migrate`，再启动依赖新列的服务。

`20261231100000-create-api-keys.ts` 建表。`20261231110000-add-api-key-lifecycle.ts` 在原表追加 `key_hint`、`replaces_key_id`、`last_allowed_at`、`allowed_count`、`window_started_at` 和 `window_count`，为替代关系建立索引和自引用外键。历史密钥保留原摘要和 scope，两个计数从 0 开始，其他新增字段为 `null`。摘要无法还原末四位。

回滚前先停止依赖这些列的服务，确认最后执行的是 `AddApiKeyLifecycle20261231110000`。用包含该迁移的版本，在仓库根目录执行一次回滚。`TS_NODE_PROJECT` 指定服务端的 TypeScript 配置，避免加载迁移数据源时因路径别名解析失败而报 `TS2307`。

```bash
TS_NODE_PROJECT=tsconfig.json pnpm --filter @my-first-nest/server run migration:revert
```

这一步移除自引用外键、对应索引和六列，丢失密钥提示、轮换关系、放行记录和窗口计数，保留原表中的各把密钥及撤销状态。继续回滚建表迁移会删除整张 `api_keys` 表。

## 如何验证

E2E 会清空测试表。配置独立的测试数据库和 Redis 后，在仓库根目录运行 `pnpm --filter @my-first-nest/server run test tests/e2e/api-key`。

- `api-keys.e2e-spec.ts` 检查一次性明文、摘要存储、Swagger、跨账户隔离和幂等撤销。测试启动时会自动同步实体，因此迁移用例在事务内重建表、插入历史记录并执行升级与回退，核对实际列、索引顺序、账户级联删除及自引用外键，最后回滚事务。
- `api-key-management.e2e-spec.ts` 检查权限目录、筛选分页、并发轮换、跨页配对、并发条件撤销、回退后再轮换和管理事件。
- `api-key-access.e2e-spec.ts` 检查本人手动任务的精确响应、角色撤权、等待行锁期间的权限变化、跨接口争抢最后一次额度、请求归属及放行前后故障的计数差异。
