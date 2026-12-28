import type { IJwtToken } from "@/services/types/token";
import axios, { AxiosError, type InternalAxiosRequestConfig } from "axios";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("antd", () => ({ message: { error: vi.fn() } }));

const token = (sub: string, lifetime = 120_000): IJwtToken => ({
  accessToken:
    "header." +
    Buffer.from(
      JSON.stringify({ sub, exp: Math.trunc((Date.now() + lifetime) / 1000) }),
    ).toString("base64url") +
    ".signature",
  expiresAt: Date.now() + lifetime,
});

const credentials = { username: "test", password: "test" };
const delayLogin = () => {
  let resolve!: (value: IJwtToken) => void;
  const pending = new Promise<IJwtToken>((finish) => {
    resolve = finish;
  });
  login = () => pending;
  return resolve;
};
const originalAdapter = axios.defaults.adapter;
const requests: InternalAxiosRequestConfig[] = [];
let refresh: () => Promise<IJwtToken>;
let login: () => Promise<IJwtToken>;

const load = async (initial = token("first")) => {
  const { useUserStore } = await import("@/stores/user");
  useUserStore.getState().setJwtToken(initial);
  const { default: http, authSession } = await import("../new-http");
  return { useUserStore, http, authSession, ...(await import("../auth")) };
};

const storedState = () =>
  JSON.parse(localStorage.getItem("USER_STORE") ?? "null")?.state;

const persist = (jwtToken: IJwtToken | null, sessionId?: string) => {
  const value = JSON.stringify({ state: { jwtToken, sessionId }, version: 0 });
  localStorage.setItem("USER_STORE", value);
  return value;
};

const notify = (newValue: string) =>
  window.dispatchEvent(
    Object.assign(new Event("storage"), {
      key: "USER_STORE",
      storageArea: localStorage,
      newValue,
    }),
  );

const failRefresh = (status: number, headers: Record<string, string> = {}) => {
  throw new AxiosError("refresh failed", undefined, undefined, undefined, {
    config: requests[requests.length - 1],
    data: null,
    headers,
    status,
    statusText: "Error",
  });
};

beforeEach(() => {
  vi.resetModules();
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  vi.stubGlobal("window", new EventTarget());
  requests.length = 0;
  refresh = async () => token("first");
  login = async () => token("second");
  axios.defaults.adapter = async (config) => {
    requests.push(config);
    const data =
      config.url === "/auth/refresh-token" ? await refresh() : await login();
    return { config, data, headers: {}, status: 200, statusText: "OK" };
  };
});

afterEach(() => {
  axios.defaults.adapter = originalAdapter;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it.each([
  ["换号", token("second")],
  ["空主体", token("")],
  ["无效 JWT", { ...token("first"), accessToken: "invalid" }],
] as const)("提前续期返回%s时停用旧会话，不发出待写请求", async (_, next) => {
  const { http, useUserStore, authSession } = await load(token("first", -1));
  refresh = async () => next;
  await expect(http.post("/write")).rejects.toThrow();
  expect(requests.map(({ url }) => url)).toEqual(["/auth/refresh-token"]);
  expect(authSession.signal.aborted).toBe(true);
  expect(useUserStore.getState().jwtToken).toBeNull();
});

it.each([
  ["换号", token("second")],
  ["退出", null],
] as const)("资料未加载时跨页%s也只停用本页", async (_, next) => {
  const { useUserStore, authSession } = await load();
  const saved = persist(next);
  notify(saved);
  expect(authSession.signal.aborted).toBe(true);
  expect(useUserStore.getState().jwtToken).toBeNull();
  expect(localStorage.getItem("USER_STORE")).toBe(saved);
});

it("同账号重新登录即使凭据相同也取消旧请求并清除缓存", async () => {
  const initial = token("first");
  const { http, authSession, useUserStore } = await load(initial);
  const { default: cache } = await import("@/lib/query-client");
  cache.setQueryData(["profile"], "first");
  const finish = delayLogin();
  const pending = http.get("/profile");
  await vi.waitUntil(() => requests.length === 1);
  vi.resetModules();
  const { useUserStore: other } = await import("@/stores/user");
  other.getState().logout();
  const delayed = localStorage.getItem("USER_STORE")!;
  other.getState().setJwtToken(initial);
  const saved = localStorage.getItem("USER_STORE");
  notify(delayed);
  finish(initial);
  await expect(pending).rejects.toMatchObject({ code: "ERR_CANCELED" });
  expect(authSession.signal.aborted).toBe(true);
  expect(useUserStore.getState().jwtToken).toBeNull();
  expect(cache.getQueryData(["profile"])).toBeUndefined();
  expect(localStorage.getItem("USER_STORE")).toBe(saved);
});

it.each(["新登录", "旧会话迁移"])(
  "没有 randomUUID 时%s仍能生成并持久化独立登录 ID",
  async (scenario) => {
    vi.stubGlobal("crypto", {
      getRandomValues: crypto.getRandomValues.bind(crypto),
    });
    const initial = token("first");
    if (scenario === "旧会话迁移") persist(initial);
    const { useUserStore } = await import("@/stores/user");
    if (scenario === "新登录") useUserStore.getState().setJwtToken(initial);
    const { sessionId, jwtToken } = useUserStore.getState();
    expect(jwtToken).toEqual(initial);
    expect(sessionId).toMatch(/^[0-9a-f]{32}$/);
    expect(storedState().sessionId).toBe(sessionId);
    useUserStore.getState().setJwtToken(initial);
    expect(storedState().sessionId).not.toBe(sessionId);
  },
);

it("旧版会话补写并复用登录 ID，续期保留，重新登录更换，退出清空", async () => {
  const initial = token("first");
  persist(initial);
  const { useUserStore } = await import("@/stores/user");
  const id = storedState().sessionId;
  expect(id).toEqual(expect.any(String));
  expect(useUserStore.getState().jwtToken).toEqual(initial);
  vi.resetModules();
  const { useUserStore: other } = await import("@/stores/user");
  other.getState().renewJwtToken(token("first", 180_000));
  expect(storedState().sessionId).toBe(id);
  other.getState().setJwtToken(initial);
  expect(storedState().sessionId).not.toBe(id);
  notify(localStorage.getItem("USER_STORE")!);
  expect(useUserStore.getState().jwtToken).toBeNull();
  other.getState().logout();
  expect(storedState().sessionId).toBeNull();
});

it("旧续期 401 不删除同凭据新登录，通知未送达也有效", async () => {
  const initial = token("first", -1);
  const { http } = await load(initial);
  let saved: string | undefined;
  refresh = async () => {
    saved = persist(initial, "other-login");
    return failRefresh(401);
  };
  await expect(http.post("/write")).rejects.toThrow();
  expect(localStorage.getItem("USER_STORE")).toBe(saved);
});

it("旧主体无法解析时拒绝续期并停用会话", async () => {
  const { http, authSession } = await load(token("", -1));
  await expect(http.post("/write")).rejects.toThrow();
  expect(authSession.signal.aborted).toBe(true);
  expect(requests).toHaveLength(0);
});

it("迟到的资料不能覆盖另一页的登录", async () => {
  const { useUserStore, authSession } = await load();
  const saved = persist(token("second"));
  const { setUser, user } = useUserStore.getState();
  setUser({ ...user, id: "first" });
  expect(authSession.signal.aborted).toBe(true);
  expect(useUserStore.getState().user.id).toBe("");
  expect(localStorage.getItem("USER_STORE")).toBe(saved);
});

it("旧续期 401 不删除另一页刚更新的同主体凭据", async () => {
  const { http, authSession } = await load(token("first", -1));
  const saved = persist(token("first"), storedState().sessionId);
  refresh = async () => failRefresh(401);
  await expect(http.post("/write")).rejects.toThrow();
  expect(authSession.signal.aborted).toBe(true);
  expect(localStorage.getItem("USER_STORE")).toBe(saved);
});

it("迟到的退出通知不影响同主体续期", async () => {
  const { http, authSession } = await load(token("first", -1));
  const id = storedState().sessionId;
  const previous = persist(null);
  persist(token("first"), id);
  notify(previous);
  await http.post("/write");
  expect(authSession.signal.aborted).toBe(false);
  expect(requests.map(({ url }) => url)).toEqual([
    "/auth/refresh-token",
    "/write",
  ]);
});

it.each([200, 401])(
  "storage 通知到达前旧续期返回 %i 不覆盖另一页的登录",
  async (status) => {
    const { http, useUserStore } = await load(token("first", -1));
    let saved: string | undefined;
    refresh = async () => {
      saved = persist(token("second"));
      if (status === 401) failRefresh(status);
      return token("first");
    };
    await expect(http.post("/write")).rejects.toThrow();
    expect(localStorage.getItem("USER_STORE")).toBe(saved);
    expect(useUserStore.getState().jwtToken).toBeNull();
    expect(requests).toHaveLength(1);
  },
);

it("旧会话续期被拒绝不取消在途登录和注册", async () => {
  const { Login, SignUp, http } = await load(token("first", -1));
  const finish = delayLogin();
  const pending = Promise.all([
    Login(credentials),
    SignUp({ ...credentials, email: "test@example.com" }),
  ]);
  await vi.waitUntil(() => requests.length === 2);
  refresh = async () => failRefresh(401);
  await expect(http.post("/write")).rejects.toThrow();
  finish(token("second"));
  await expect(pending).resolves.toHaveLength(2);
  expect(
    requests.slice(0, 2).every(({ headers }) => !headers.get("Authorization")),
  ).toBe(true);
});

it("跨页自动失效只停用旧会话，不取消本页登录和注册", async () => {
  const { Login, SignUp, authSession } = await load();
  const finish = delayLogin();
  const pending = Promise.all([
    Login(credentials),
    SignUp({ ...credentials, email: "test@example.com" }),
  ]);
  await vi.waitUntil(() => requests.length === 2);
  notify(persist(null));
  expect(authSession.signal.aborted).toBe(true);
  finish(token("second"));
  await expect(pending).resolves.toHaveLength(2);
});

it.each(["显式退出", "新登录生效"])(
  "跨页失效后本页%s仍取消在途匿名请求",
  async (action) => {
    const { Login, useUserStore } = await load();
    notify(persist(null));
    const finish = delayLogin();
    const pending = Login(credentials);
    await vi.waitUntil(() => requests.length === 1);
    if (action === "显式退出") useUserStore.getState().logout();
    else useUserStore.getState().setJwtToken(token("second"));
    finish(token("first"));
    await expect(pending).rejects.toMatchObject({ code: "ERR_CANCELED" });
  },
);

it("只接受最新登录尝试，显式退出取消未完成的登录", async () => {
  const { Login, useUserStore } = await load();
  const finish = delayLogin();
  const first = Login(credentials);
  await vi.waitUntil(() => requests.length === 1);
  const second = Login(credentials);
  await vi.waitUntil(() => requests.length === 2);
  expect(requests[0].signal?.aborted).toBe(true);
  expect(requests[1].signal?.aborted).toBe(false);
  useUserStore.getState().logout();
  finish(token("second"));
  await expect(first).rejects.toMatchObject({ code: "ERR_CANCELED" });
  await expect(second).rejects.toMatchObject({ code: "ERR_CANCELED" });
});

const loadSocket = async (initial: IJwtToken) => {
  const { useUserStore } = await load(initial);
  const { socket, handleRefreshAndReconnect } =
    await import("../socket-client");
  const connect = vi.spyOn(socket, "connect").mockReturnValue(socket);
  const send = vi.fn();
  const handshake = async () => {
    if (typeof socket.auth !== "function") throw new Error("缺少握手回调");
    await socket.auth(send);
  };
  vi.useFakeTimers();
  return { useUserStore, connect, send, handshake, handleRefreshAndReconnect };
};

it("握手提前续期离线时退避重连，恢复后发送新凭据", async () => {
  const { connect, send, handshake } = await loadSocket(token("first", -1));
  refresh = async () => {
    throw new AxiosError("offline", "ERR_NETWORK");
  };
  await handshake();
  expect(send).not.toHaveBeenCalled();
  expect(connect).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000);
  expect(connect).toHaveBeenCalledOnce();
  await handshake();
  await vi.advanceTimersByTimeAsync(1000);
  expect(connect).toHaveBeenCalledOnce();
  refresh = async () => token("first");
  await vi.advanceTimersByTimeAsync(1000);
  expect(connect).toHaveBeenCalledTimes(2);
  await handshake();
  expect(send).toHaveBeenCalledWith({ token: token("first").accessToken });
});

it("握手续期 429 缺少或携带非法 Retry-After 时沿用指数退避", async () => {
  const { connect, handshake } = await loadSocket(token("first", -1));
  refresh = async () => failRefresh(429);
  await handshake();
  await vi.advanceTimersByTimeAsync(999);
  expect(connect).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(connect).toHaveBeenCalledOnce();
  refresh = async () => failRefresh(429, { "retry-after": "45s" });
  await handshake();
  await vi.advanceTimersByTimeAsync(1999);
  expect(connect).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  expect(connect).toHaveBeenCalledTimes(2);
});

it("401 恢复收到 429 时按 Retry-After 等待，连续拒绝停止重连", async () => {
  const { connect, handshake, handleRefreshAndReconnect } = await loadSocket(
    token("first"),
  );
  await handshake();
  refresh = async () => failRefresh(429, { "Retry-After": "45" });
  await handleRefreshAndReconnect();
  refresh = async () => token("first");
  await vi.advanceTimersByTimeAsync(44_999);
  expect(requests).toHaveLength(1);
  expect(connect).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(requests).toHaveLength(2);
  expect(connect).toHaveBeenCalledOnce();
  await handshake();
  await handleRefreshAndReconnect();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(requests).toHaveLength(2);
  expect(connect).toHaveBeenCalledOnce();
});

it("显式退出取消握手续期 429 的等待", async () => {
  const { connect, handshake, useUserStore } = await loadSocket(
    token("first", -1),
  );
  refresh = async () => failRefresh(429, { "retry-after": "45" });
  await handshake();
  useUserStore.getState().logout();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(connect).not.toHaveBeenCalled();
  expect(requests).toHaveLength(1);
});

it("401 后续期 503 时退避重试恢复，连续拒绝不再重连", async () => {
  const { connect, handshake, handleRefreshAndReconnect } = await loadSocket(
    token("first"),
  );
  await handshake();
  refresh = async () => failRefresh(503);
  await handleRefreshAndReconnect();
  expect(connect).not.toHaveBeenCalled();
  refresh = async () => token("first");
  await vi.advanceTimersByTimeAsync(1000);
  expect(requests).toHaveLength(2);
  expect(connect).toHaveBeenCalledOnce();
  await handshake();
  await handleRefreshAndReconnect();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(connect).toHaveBeenCalledOnce();
  expect(requests).toHaveLength(2);
});

it("卸载后在途 Socket 恢复成功也不能重连", async () => {
  const { connect, handshake, handleRefreshAndReconnect } = await loadSocket(
    token("first"),
  );
  const { stopSocket } = await import("../socket-client");
  await handshake();
  let finish!: (value: IJwtToken) => void;
  refresh = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  const recovery = handleRefreshAndReconnect();
  await vi.advanceTimersByTimeAsync(0);
  stopSocket();
  finish(token("first"));
  await recovery;
  expect(connect).not.toHaveBeenCalled();
});

it("换号后旧的 Socket 退避任务不能再刷新或重连", async () => {
  const { connect, handshake, useUserStore } = await loadSocket(
    token("first", -1),
  );
  refresh = async () => failRefresh(503);
  await handshake();
  useUserStore.getState().setJwtToken(token("second"));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(connect).not.toHaveBeenCalled();
  expect(requests).toHaveLength(1);
});
