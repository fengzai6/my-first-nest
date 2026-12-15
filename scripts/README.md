# 运行环境与依赖升级

## 版本边界

开发机通过 `nvm use` 选择 Node.js 24，CI 和 Docker 使用同一主版本。Corepack 根据根目录 `packageManager` 选择 Yarn，安装时以 `yarn.lock` 为准。升级依赖时保留 24 小时发布冷却期；已锁定的版本用 `yarn install --immutable` 复现。

TypeScript 保持在 6.0 系列。直接采用 TypeScript 7 可以使用新版编译器，但当前 `typescript-eslint` 的对等依赖要求低于 6.1，Nest Swagger 也只声明支持 5 和 6。再次升级前先核对这两处。

`.github/renovate.json` 按 NestJS、数据库驱动、队列、缓存和构建插件分组，不自动合并。仓库需要接入 Renovate 才会发起更新。调整 Node、TypeScript 或 PostgreSQL 版本线时，同时更新 `allowedVersions`。

## 跨工作区约束

- 服务端的 `module: node20` 指 TypeScript 的模块解析和输出规则，运行环境仍是 Node 24。保留 CommonJS 输出，使用支持 `require(esm)` 的 Node 加载 NestJS 12，数据库脚本也使用相同的解析方式。
- TypeORM 1 的普通查询使用对象形式的 `relations` 和 `select`，`findTrees` 仍使用字符串数组。`role_permissions` 和 `user_roles` 的反向外键显式指定 `NO ACTION`，与初始化迁移一致，避免同步时改为级联操作。
- BullMQ 6 按连接配置创建客户端时需要显式安装 `ioredis`。缓存使用 Keyv 6 和 `@redis/client`，两套客户端的连接生命周期独立。
- Vite 8 使用 `@rolldown/plugin-babel` 和 `reactCompilerPreset` 接入现有 React Compiler。React 插件 6 不再接受内嵌的 `babel` 配置。
- Docker 构建阶段继承已安装依赖的工作区。Yarn 可以将所有依赖提升到根目录，因此不能假设每个应用都有独立的 `node_modules`。

## 验证顺序

先检查类型与对等依赖，再运行前后端单测及三个工作区的构建。服务端集成测试会清空数据表，必须使用独立的 PostgreSQL 17 测试库。队列和缓存验证使用隔离的 Redis，不能复用开发环境的队列。

比对迁移结构时使用新建的空库，执行 `db:migrate` 后、启动开发服务器前查看 `schema:log`。开发配置会执行自动同步，不能用同步后的库判断迁移是否完整。以同一套迁移为基线，TypeORM 0.3.28 和 1.1.4 都报告 29 条差异，忽略空白后语句一致。它们不是本次升级需要执行的迁移。
