# 快速开始

## 环境要求

- Node.js 24 LTS（24.11.0 起）
- pnpm 12（使用 `corepack enable pnpm` 启用项目指定版本）
- PostgreSQL
- Redis（任务队列）

## 安装依赖

以下命令均在仓库根目录执行。

```bash
$ pnpm install
```

## 配置环境变量

复制服务端的环境变量示例，按需修改 `apps/server/.env` 中的配置。

```bash
$ cp apps/server/.env.example apps/server/.env
```

## 运行项目

```bash
# 服务端开发模式
$ pnpm server:dev

# 构建并启动生产模式的服务端
$ pnpm server:build
$ pnpm --filter @my-first-nest/server run start:prod
```

### 初始化数据库

```bash
$ pnpm --filter @my-first-nest/server run db:init
```

### 数据库生成迁移

```bash
$ pnpm --filter @my-first-nest/server run migration:generate <migration_name>
```

### 客户端

```bash
$ pnpm web:dev
```
