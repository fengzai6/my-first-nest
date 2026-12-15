import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import path from "path";
import { defineConfig } from "vite";
import { compression } from "vite-plugin-compression2";

// https://vite.dev/config/
export default defineConfig(() => {
  return {
    plugins: [
      react(),
      babel({ presets: [reactCompilerPreset()] }),
      tailwindcss(),
      // 构建时预压缩为 .gz 文件，nginx 直接返回无需运行时压缩
      compression({ algorithms: ["gzip"] }),
    ],
    resolve: {
      alias: {
        "@": path.resolve(import.meta.dirname, "./src"),
      },
    },
    server: {
      port: 4174,
      proxy: {
        "/api": {
          target: "http://localhost:3174",
          changeOrigin: true,
        },
        "/admin": {
          target: "http://localhost:3174",
          changeOrigin: true,
        },
        "/socket.io": {
          target: "http://localhost:3174",
          changeOrigin: true,
          ws: true,
        },
      },
    },
  };
});
