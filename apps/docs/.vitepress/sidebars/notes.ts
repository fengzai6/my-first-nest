import type { DefaultTheme } from "vitepress";

const notes: DefaultTheme.SidebarMulti = {
  "/notes/": [
    {
      text: "介绍",
      link: "/notes/intro",
    },
    {
      text: "开发笔记",
      items: [
        { text: "运行环境与依赖升级", link: "/notes/runtime" },
        { text: "用户认证", link: "/notes/user-auth" },
        { text: "API Key 认证与管理", link: "/notes/api-keys" },
        { text: "前端共享登录凭据", link: "/notes/web-credential" },
        { text: "用户权限", link: "/notes/user-permission" },
        { text: "Redis 缓存", link: "/notes/redis-cache" },
        { text: "日志系统", link: "/notes/logging" },
        { text: "附件上传", link: "/notes/attachments" },
        { text: "资料文档附件", link: "/notes/documents" },
      ],
    },
  ],
};

export default notes;
