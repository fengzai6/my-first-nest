# ===========================================
# 基础镜像
# ===========================================
FROM node:24-slim AS base
RUN corepack enable
WORKDIR /app

# ===========================================
# 依赖安装阶段
# ===========================================
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json ./apps/web/
RUN pnpm install --frozen-lockfile

# ===========================================
# 构建阶段
# ===========================================
FROM deps AS builder
COPY apps/web ./apps/web
RUN pnpm web:build

# ===========================================
# 运行阶段 (Nginx)
# ===========================================
FROM nginx:1.31.11-alpine AS runner

# 复制构建产物到 Nginx 目录
COPY --from=builder /app/apps/web/dist /usr/share/nginx/html

# 复制 Nginx 配置
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf

# 暴露端口
EXPOSE 80

CMD ["nginx", "-g", "daemon off;"]
