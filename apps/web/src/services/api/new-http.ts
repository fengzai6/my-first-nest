import queryClient from "@/lib/query-client";
import { syncStoredSession, useUserStore } from "@/stores/user";
import { message } from "antd";
import axios from "axios";
import { createHttpClient } from "fzkit/http-client";
import { createAuthSession, isLoginExpired } from "./auth-session";

const createClient = ({
  credential,
  signal,
  isExpired,
}: ReturnType<typeof createAuthSession>) => {
  const http = createHttpClient({
    axiosConfig: {
      baseURL: "/api",
      headers: { "Content-Type": "application/json" },
      timeout: 10_000,
      signal,
    },
    credential,
    dedupePolicy: { enabled: true },
    onError: (error, context) => {
      if (
        (context.type === "refresh" && isLoginExpired(error)) ||
        (axios.isCancel(error) && isExpired())
      ) {
        return new Error("登录已过期，请重新登录", { cause: error });
      }
      if (signal.aborted || axios.isCancel(error)) return;
      message.error(`HTTP Error: ${error.message || "请求失败"}`);
      console.error("HTTP Error:", { message: error.message });
    },
  });

  http.interceptors.request.use((config) => {
    if (config.data instanceof FormData) config.headers.delete("Content-Type");
    if (config.headers.get("Authorization") === "") return config;
    if (credential && !signal.aborted) syncStoredSession();
    if (config.signal instanceof AbortSignal && config.signal !== signal) {
      config.signal = AbortSignal.any([signal, config.signal]);
    }
    return config;
  });

  const subscribe = http.sse.bind(http);
  http.sse = (url, options) =>
    subscribe(url, {
      ...options,
      signal: options?.signal
        ? AbortSignal.any([signal, options.signal])
        : signal,
    });
  return http;
};

export let authSession = createAuthSession(useUserStore.getState().jwtToken);
export { anonymousSignal } from "@/stores/user";
let http = createClient(authSession);

useUserStore.subscribe(({ jwtToken, sessionId }, previousState) => {
  if (sessionId === previousState.sessionId && authSession.owns(jwtToken))
    return;
  const previous = authSession;
  authSession = createAuthSession(jwtToken);
  http = createClient(authSession);
  void previous.dispose();
  queryClient.clear();
});

export { http as default };
