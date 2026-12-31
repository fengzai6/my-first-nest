# 附件模块

附件模块统一处理文件上传、元数据持久化、业务绑定和内容访问。上传文件默认保存在本地磁盘，`IAttachmentStorage` 隔离存储实现，后续接入 OSS 时替换驱动即可，业务服务不需要改动。

## 存储方式

- `Attachment` 保存原始文件名、存储 key、MIME、大小、可见性、业务关联和上传人。
- `LocalAttachmentStorageService` 将 Multer 临时文件迁移到 `UPLOAD_DIR`，存储 key 使用 `YYYY/MM/<snowflake-id>.<extension>`。
- `storageProvider` 记录文件当前所在的存储提供方，便于后续本地存储与对象存储并存。
- 删除附件只软删除元数据；存储文件保留给后续清理任务处理。

## 访问规则

- 公开附件通过 `GET /api/attachments/content/:id` 直接读取，不需要登录。
- 私有附件通过 `GET /api/attachments/:id/signed-url` 获取签名 URL。
- 签名 URL 包含附件 ID、用户 ID、过期时间和 HMAC 签名，默认有效期 300 秒。
- 只有上传者或超级管理员可以获取私有附件签名 URL、更新未绑定附件的可见性或删除未绑定附件。
- 文档等业务附件由业务模块完成权限校验后签发 URL。
- 已绑定附件禁止通过通用删除或头像绑定接口操作。
- 浏览器的 `<img>` 请求不会携带 Bearer Token，因此私有图片必须使用签名 URL，不能直接使用受保护接口地址。

## 限制

- 通用附件单文件不超过 10 MiB，单次最多 5 个。
- 支持图片、PDF、Office 文档和常见压缩包。
- 头像只允许 JPEG、PNG、WebP，单文件不超过 2 MB，并强制公开。

### 上传并发与临时空间

`POST /api/attachments` 通过认证和全局限频后，`AttachmentUploadInterceptor` 在 Multer 读取请求体前为登录用户和临时目录各预留一个名额。全局限频统计时间窗口内的请求次数，慢上传可能跨过多个窗口。上传名额一直保留到写入和业务处理结束，Redis 缺失或限频命令失败时仍然生效。

| 环境变量                         | 默认值               | 约束                              | 耗尽时的响应                                 |
| -------------------------------- | -------------------- | --------------------------------- | -------------------------------------------- |
| `UPLOAD_MAX_CONCURRENT_PER_USER` | 5                    | 正整数，按用户 ID 计请求数        | 429 `ATTACHMENT_UPLOAD_CONCURRENCY_EXCEEDED` |
| `UPLOAD_TEMP_QUOTA_BYTES`        | 524288000（500 MiB） | 整数字节，至少 52428800（50 MiB） | 503 `ATTACHMENT_TEMP_QUOTA_EXCEEDED`         |

文档上传器一次最多选 5 个文件，每个文件单独发起一个 POST。用户并发上限默认取 `MAX_ATTACHMENT_COUNT`，让同一批的 5 个请求可以并行上传。调低上限后，超出名额的请求会收到 429。

每个请求按 5 × 10 MiB 预留，即使只上传一张小图也占用 50 MiB。这样可以在首个写入前做出决定，分块传输和带 `Content-Length` 的请求使用同一规则。Multer 校验文件数量和大小，存储引擎在落盘前逐块核对字节数，确保用于判断超限的额外字节也留在内存中。临时目录为空时，默认配额最多容纳 10 个请求。

### 多进程如何共享名额

`AttachmentUploadQuotaService` 在 `<UPLOAD_DIR>/tmp` 下用原子 `mkdir` 争用固定编号的目录。`user-<用户 ID 的十六进制编码>-<编号>` 记录用户并发，`upload-<编号>` 存放一个请求的临时文件。共享该目录的进程需要使用相同的限制和支持原子创建目录的文件系统。各自使用独立本地盘的实例分别计数。

每个上传目录按实际字节数与 50 MiB 中的较大值占用配额，散落文件按实际大小计入，剩余空间向下取整为完整请求数。配额统计临时文件的逻辑字节，文件系统元数据、块分配和已迁移的正式附件另占磁盘空间。

进程内计数器只能看到自己的请求，Redis 计数器在连接故障时又可能与磁盘实际占用脱节。目录预留的代价是每次准入需要检查临时目录，且小文件会保守占用名额。

### 中断和清理

拦截器包住 multipart 解析、DTO 校验和附件保存。响应超时且请求体仍在传输时，Nest 的 `FilesInterceptor` 会终止接收。请求体已到齐、磁盘仍在写入时，拦截器等写入结束后复查响应状态，跳过已超时请求的业务处理。已经开始的保存或回滚要等执行结束。元数据保存失败时，附件服务负责删除本次迁移的正式文件。

所有退出路径都等待存储引擎回调结束，再清理本次上传目录，最后释放用户并发名额。目录清理失败会记录错误，残留目录继续占用配额。

服务入口 `main.ts` 从 Nest 取得上传路由使用的拦截器实例，仅在启动服务时注册进程信号监听。收到 `SIGTERM` 或 `SIGINT` 后，本实例停止接受新上传，中断仍在接收的请求，等待在途申请、写入和已开始的业务处理完成清理。共享目录中其他实例的上传可以继续。显式调用 `app.close()` 时，拦截器通过 `onModuleDestroy` 执行相同的上传清理。

Nest 在拦截器返回后才写入 HTTP 响应。拦截器在释放名额后就把结果或异常交给 Nest，停机流程还要等对应响应触发 `finish` 或 `close`。这样，保存期间收到信号的上传仍有机会把附件 ID 发给客户端。如果超时响应或客户端断开先发生，停机仍要等存储清理完成。

全局停机流程可能一直等待日志队列写入或 SSE 长连接关闭。进程信号只等待本实例的上传，最多 8 秒，重复信号共用这次等待。收尾完成或到达时限后，Node 直接以 143（`SIGTERM`）或 130（`SIGINT`）退出，避免容器 PID 1 或额外监听器影响退出。

超过收尾时限或收到 `SIGKILL` 时可能留下用户目录和上传目录。按时间回收会误删仍在写入的慢请求，因此需要等共享该目录的所有进程停止上传，确认目录已闲置后再人工清理。

在仓库根目录执行 `pnpm --filter @my-first-nest/server run test tests/unit/modules/attachments/attachment-upload` 可验证五路并发、分块请求中断、超时期间的延迟关闭、限频降级、落盘回滚和多实例停机后的名额复用。

## 头像关联

头像通过 `bizType = user-avatar` 和 `bizId = userId` 关联用户。用户保存 `avatarAttachmentId` 后，服务端在同一事务中绑定附件、将公开地址写入 `users.avatar`，并软删除该用户之前的头像附件。

业务附件查询不提供通用 HTTP 接口。业务模块先完成业务对象权限校验，再调用 `AttachmentsService.findByBusiness()`。

## 管理入口

- `GET /api/attachments/management`
- `GET /api/attachments/management/:id`
- `GET /api/attachments/management/:id/signed-url`
- `PATCH /api/attachments/management/:id/visibility`
- `POST /api/attachments/management/:id/soft-delete`
- `PATCH /api/attachments/management/bulk/visibility`
- `POST /api/attachments/management/bulk/soft-delete`
- `POST /api/attachments/management/cleanup`
- `GET /api/attachments/management/cleanup/latest`

管理员签名作用域为 `admin`，可以读取正常、未绑定和已软删除附件。普通签名作用域为 `user`，不能读取已软删除附件。已绑定附件不能在管理页修改可见性或删除。

批量修改和批量软删除单次最多 100 条，逐条返回成功或失败结果；部分失败不回滚已成功项。管理接口不返回 `storageKey` 或物理路径。

## 物理清理

附件清理任务处理两类候选：

- 已软删除且 `deletedAt` 超过保留期的附件。
- 从未绑定业务且 `createdAt` 超过保留期的孤儿附件。

先删除物理文件，再硬删除附件元数据。文件不存在视为清理成功；单条失败不会中断整批，失败记录保留到下一次任务重试。

- `ATTACHMENT_CLEANUP_RETENTION_DAYS`：保留天数，默认 `7`，最小 `1`。
- `ATTACHMENT_CLEANUP_BATCH_SIZE`：单次查询最大条数，默认 `100`，范围 `1-1000`。
- 自动触发：每天 `03:00` 提交 `cleanup-attachments`。
- 手动触发：`POST /api/background-tasks/cleanup-attachments` 或 `POST /api/attachments/management/cleanup`。

同名任务已有 `queued`、`delayed` 或 `active` 记录时，自动和手动触发都会跳过或返回冲突。清理任务不提供回收站和人工恢复。

## API

| 方法   | 路径                              | 说明                       |
| ------ | --------------------------------- | -------------------------- |
| POST   | `/api/attachments`                | 上传一个或多个附件         |
| GET    | `/api/attachments/:id/signed-url` | 获取私有附件签名 URL       |
| GET    | `/api/attachments/content/:id`    | 读取公开附件或签名附件内容 |
| PATCH  | `/api/attachments/:id`            | 更新未绑定附件的可见性     |
| DELETE | `/api/attachments/:id`            | 软删除未绑定附件           |

`GET /api/attachments/content/:id` 默认返回 `Content-Disposition: inline`，适合图片等预览场景。传入 `download=1` 时返回 `Content-Disposition: attachment; filename*=UTF-8''<encoded originalName>`，并继续使用附件元数据中的 `Content-Type`。下载参数不会改变公开/私有附件的访问规则：公开附件无需签名，私有附件仍必须携带完整且有效的签名参数。

管理接口需要 `attachment:read` 或 `attachment:manage` 权限。签名 URL 的 `scope=admin` 仅由管理接口签发，普通内容访问使用 `scope=user`。
