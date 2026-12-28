# 前端共享登录凭据

同一页面中的 HTTP、任务 SSE 和 Socket.IO 使用同一个 `fzkit/session` 凭据实例。实例属于一次登录，而不是某个请求或某个协议。不同标签页之间不合并刷新。

## 续期与写回

`auth-session.ts` 用 `createCredential<IJwtToken>` 接收完整的 `{ accessToken, expiresAt }`，由 `resolve` 提取协议需要的字段。首次读取来自 Zustand 的登录数据，随后客户端使用内存快照。开发环境在过期前 10 秒、其他环境在过期前 60 秒进入续期窗口。没有后台定时器，下一次读取才触发续期，并发读取等待同一次结果。

`RefreshToken` 通过独立 Axios 实例请求 `/auth/refresh-token`，由浏览器携带 HttpOnly Cookie。它只返回数据。如果用绑定同一凭据的客户端刷新，请求可能等待自己完成。`store.write` 将完整结果写回 Zustand，再由库发布新快照，续期不清除用户资料和查询缓存。

## 401 的处理边界

- 登录和注册显式使用空鉴权头，不等待旧账号续期。刷新接口的 401 才表示登录失效；网络故障或服务端临时错误保留登录状态。
- HTTP 只自动重放一次不带请求体的 GET、HEAD、OPTIONS。上传和创建任务先等待必要的续期，若发送后仍收到 401，交由调用方处理。客户端无法判断重复提交是否会创建第二份数据。
- 任务 SSE 在 GET 建连时可恢复一次。传输中断后可携带 `Last-Event-ID` 重连，任务状态以服务端快照为准。续期失败时订阅关闭，页面可手动重试。
- Socket.IO 每次握手保存实际使用的原始快照。收到 `exception` 401 时调用 `recover(used)`，迟到的拒绝可复用 HTTP 已更新的凭据，即使 token 字符串相同。服务端发送 `connected` 才表示认证通过；此前再次拒绝就停止重连，避免无限刷新。

## 退出和切换账号

`new-http.ts` 监听登录状态变化。凭据写回保留同一实例；新登录或退出则切换 HTTP 客户端、中止旧请求和订阅、断开旧 Socket，并清除查询缓存。旧凭据停用后不能再写入新账号的存储。业务模块通过 ES 模块的实时绑定使用当前客户端，不在模块初始化时缓存它的方法。

运行 `yarn workspace @my-first-nest/web test new-http.integration.test.ts` 验证并发恢复、写请求、SSE 游标和换号隔离。Socket.IO 握手与重连在该测试中由回调和连接方法替身驱动。
