# 运行环境与依赖升级

## 版本边界

开发机通过 `nvm use` 选择 Node.js 24，CI 和 Docker 使用同一主版本。Nest CLI 依赖的 Angular DevKit 22.2.7 要求 Node.js 24.15.0 起的 24.x 版本，可用 `pnpm audit engines` 核对本机版本。

Corepack 根据根目录 `packageManager` 选择 pnpm。`pnpm-workspace.yaml` 统一管理 `apps/*` 和 `packages/*`，依赖升级保留 24 小时发布冷却期。CI 和 Docker 执行 `pnpm install --frozen-lockfile`，清单与 `pnpm-lock.yaml` 不一致时安装会失败。

`allowBuilds` 允许 `@swc/core`、`argon2` 和 `msgpackr-extract` 执行原生模块安装脚本。`@scarf/scarf` 的安装脚本只用于上报安装统计，工作区禁用该脚本。

TypeScript 保持在 6.0 系列。Nest Swagger 12.1.3 声明支持 TypeScript 5.5 和 6，Nest Schematics 12.0.17 要求 TypeScript 6。升级前先核对这两个包的对等依赖。

`.github/renovate.json` 按 NestJS、数据库驱动、队列、缓存和构建插件分组，不自动合并。仓库需要接入 Renovate 才会发起更新。调整 Node、TypeScript 或 PostgreSQL 版本线时，同时更新 `allowedVersions`。

## 代码检查与格式化

前端和服务端各自声明 `oxlint` 和 `oxlint-tsgolint`，在各自的 `.oxlintrc.json` 启用 `options.typeAware`。Oxlint 用类型信息识别 Promise 和方法调用问题，`pnpm type-check` 通过 `tsc -b` 检查编译器诊断和项目引用。

- 服务端将 Nest DTO 和 TypeORM 实体展开为普通数据时只取自有字段。`no-misused-spread` 列出允许展开的本地类型，其他类实例仍会触发检查。
- 前端启用 React Hooks 规则。路由跳转和查询失效允许发起后继续执行，Vitest 测试可以直接把方法引用传给断言。
- `pnpm lint` 会自动修复并格式化服务端代码。CI 使用 `pnpm --filter @my-first-nest/server run lint:check` 检查同一范围，避免自动修复掩盖提交中的问题。

根目录执行 `pnpm format` 时，Oxfmt 按文件所在目录读取 `.oxfmtrc.json`。服务端使用单引号，前端使用双引号，并依据 `apps/web/src/index.css` 排序 JSX 和 `cn()` 中的 Tailwind 类名。

## 跨工作区约束

- 服务端的 `module: node20` 指 TypeScript 的模块解析和输出规则，运行环境仍是 Node 24。保留 CommonJS 输出，使用支持 `require(esm)` 的 Node 加载 NestJS 12，数据库脚本也使用相同的解析方式。
- TypeORM 1 的普通查询使用对象形式的 `relations` 和 `select`，`findTrees` 仍使用字符串数组。`role_permissions` 和 `user_roles` 的反向外键显式指定 `NO ACTION`，与初始化迁移一致，避免同步时改为级联操作。
- BullMQ 6 按连接配置创建客户端时需要显式安装 `ioredis`。缓存使用 Keyv 6 和 `@redis/client`，两套客户端的连接生命周期独立。
- Vite 8 使用 `@rolldown/plugin-babel` 和 `reactCompilerPreset` 接入现有 React Compiler。React 插件 6 不再接受内嵌的 `babel` 配置。
- pnpm 默认隔离各工作区的依赖，应用直接导入的包要在自己的 `package.json` 里声明。例如服务端直接导入 `express` 和 `socket.io`，即使 Nest 适配器依赖这两个包，测试和运行时也需要从服务端目录解析它们。
- Docker 先复制目标应用的清单安装依赖，再复制源码，便于复用安装层。生产阶段按 `@my-first-nest/server` 筛选生产依赖，运行镜像同时复制 `apps/server/node_modules` 和根目录 `node_modules`，保留指向 `node_modules/.pnpm` 的相对链接。

## 验证顺序

先检查类型与对等依赖，再运行前后端单测及三个工作区的构建。服务端集成测试会清空数据表，必须使用独立的 PostgreSQL 17 测试库。队列和缓存验证使用隔离的 Redis，不能复用开发环境的队列。

比对迁移结构时使用新建的空库，执行 `db:migrate` 后、启动开发服务器前查看 `schema:log`。开发配置会执行自动同步，不能用同步后的库判断迁移是否完整。以同一套迁移为基线，TypeORM 0.3.28 和 1.1.4 都报告 29 条差异，忽略空白后语句一致。它们不是本次升级需要执行的迁移。
