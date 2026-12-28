import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as wait } from "node:timers/promises";
import type { IJwtToken } from "@/services/types/token";
import { AxiosError, AxiosHeaders } from "axios";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const refreshTokenMock = vi.hoisted(() => vi.fn());
const messageErrorMock = vi.hoisted(() => vi.fn());

vi.mock("../refresh-token", () => ({ RefreshToken: refreshTokenMock }));
vi.mock("antd", () => ({ message: { error: messageErrorMock } }));

interface IRequestRecord {
  authorization: string | undefined;
  lastEventId: string | undefined;
}

const token = (accessToken = "old-access-token", lifetime = 120_000) => ({
  accessToken,
  expiresAt: Date.now() + lifetime,
});

const handshake = (socket: typeof import("../socket-client").socket) =>
  new Promise<string>((resolve, reject) => {
    if (typeof socket.auth !== "function") throw new Error("缺少握手回调");
    socket.auth((data) => {
      if ("token" in data && typeof data.token === "string")
        resolve(data.token);
      else reject(new Error("握手没有携带 token"));
    });
  });

const delayRefresh = () => {
  let finish!: (value: IJwtToken) => void;
  refreshTokenMock.mockReturnValue(
    new Promise<IJwtToken>((resolve) => {
      finish = resolve;
    }),
  );
  return finish;
};

const waitFor = (predicate: () => boolean) =>
  vi.waitUntil(predicate, { interval: 10 });

const createUnauthorizedError = () => {
  const error = new AxiosError("refresh token 已失效");
  error.response = {
    config: { headers: new AxiosHeaders() },
    data: null,
    headers: {},
    status: 401,
    statusText: "Unauthorized",
  };

  return error;
};

const loadAppAssembly = async (initial = token()) => {
  vi.resetModules();
  const { useUserStore } = await import("@/stores/user");
  useUserStore.getState().setJwtToken(initial);
  const client = await import("../new-http");
  const socketClient = await import("../socket-client");
  return { http: client.default, client, useUserStore, ...socketClient };
};

describe("new-http fzkit 业务装配", () => {
  let dedupeGate: Promise<void>;
  let releaseDedupeGate: () => void;
  let dedupeRequestCount: number;
  let server: Server;
  let serverUrl: string;
  let requests: IRequestRecord[];

  const writeJson = (
    response: ServerResponse,
    status: number,
    data: unknown,
  ) => {
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(JSON.stringify(data));
  };

  const handleRequest = async (
    request: IncomingMessage,
    response: ServerResponse,
  ) => {
    const url = new URL(request.url ?? "/", serverUrl);
    const record: IRequestRecord = {
      authorization: request.headers.authorization,
      lastEventId: Array.isArray(request.headers["last-event-id"])
        ? request.headers["last-event-id"][0]
        : request.headers["last-event-id"],
    };
    requests.push(record);

    if (url.pathname.startsWith("/auth/")) {
      writeJson(response, 401, { message: "unauthorized" });
      return;
    }

    if (url.pathname.startsWith("/protected") || url.pathname === "/token") {
      if (
        url.pathname !== "/token" &&
        record.authorization === "Bearer old-access-token"
      ) {
        writeJson(response, 401, { message: "unauthorized" });
        return;
      }

      writeJson(response, 200, { authorization: record.authorization });
      return;
    }

    if (url.pathname === "/error") {
      writeJson(response, 500, { message: "internal server error" });
      return;
    }

    if (url.pathname === "/dedupe") {
      dedupeRequestCount += 1;
      await dedupeGate;
      writeJson(response, 200, { requestCount: dedupeRequestCount });
      return;
    }

    if (url.pathname === "/events") {
      if (record.authorization === "Bearer old-access-token") {
        response.writeHead(401);
        response.end();
        return;
      }

      response.writeHead(200, {
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
        "Content-Type": "text/event-stream",
      });

      if (requests.length === 2) {
        response.end("id: event-1\nevent: update\ndata: refreshed\n\n");
      }
    }
  };

  beforeEach(async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      clear: () => storage.clear(),
      getItem: (key: string) => storage.get(key) ?? null,
      key: (index: number) => [...storage.keys()][index] ?? null,
      get length() {
        return storage.size;
      },
      removeItem: (key: string) => storage.delete(key),
      setItem: (key: string, value: string) => storage.set(key, value),
    });
    dedupeRequestCount = 0;
    dedupeGate = new Promise<void>((resolve) => {
      releaseDedupeGate = resolve;
    });
    requests = [];
    refreshTokenMock.mockReset();
    refreshTokenMock.mockResolvedValue(token("new-access-token"));
    messageErrorMock.mockReset();

    server = createServer((request, response) => {
      void handleRequest(request, response);
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });

    const address = server.address() as AddressInfo;
    serverUrl = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  });

  it("从用户 store 注入 access token", async () => {
    const { http } = await loadAppAssembly();
    http.defaults.baseURL = serverUrl;

    const response = await http.get<{ authorization: string }>("/token");

    expect(response.data.authorization).toBe("Bearer old-access-token");
  });

  it("并发 401 只刷新一次，并以新 token 重放请求", async () => {
    const { http, useUserStore } = await loadAppAssembly();
    http.defaults.baseURL = serverUrl;
    const store = useUserStore.getState();
    store.setUser({ ...store.user, id: "first" });
    const refreshed = token("new-access-token");
    refreshTokenMock.mockResolvedValue(refreshed);

    const [first, second] = await Promise.all([
      http.get<{ authorization: string }>("/protected/first"),
      http.get<{ authorization: string }>("/protected/second"),
    ]);

    expect(refreshTokenMock).toHaveBeenCalledTimes(1);
    expect(first.data.authorization).toBe("Bearer new-access-token");
    expect(second.data.authorization).toBe("Bearer new-access-token");
    expect(useUserStore.getState().jwtToken).toEqual(refreshed);
    expect(useUserStore.getState().user.id).toBe("first");
  });

  it("刷新鉴权失败时只登出一次，并保留业务错误文案", async () => {
    const { http, useUserStore } = await loadAppAssembly();
    http.defaults.baseURL = serverUrl;
    const logout = vi.spyOn(useUserStore.getState(), "logout");
    let rejectRefresh: (error: AxiosError) => void;
    const refreshFailure = new Promise<never>((_, reject) => {
      rejectRefresh = reject;
    });
    refreshTokenMock.mockReturnValue(refreshFailure);

    const requests = Promise.allSettled([
      http.get("/protected/first"),
      http.get("/protected/second"),
    ]);
    await waitFor(() => refreshTokenMock.mock.calls.length === 1);
    rejectRefresh!(createUnauthorizedError());
    const results = await requests;

    expect(logout).toHaveBeenCalledTimes(1);
    expect(messageErrorMock).toHaveBeenCalledExactlyOnceWith(
      "登录已过期，请重新登录",
    );
    expect(useUserStore.getState().jwtToken).toBeNull();
    expect(results.every((result) => result.status === "rejected")).toBe(true);

    const firstFailure = results[0];
    if (firstFailure?.status !== "rejected") {
      throw new Error("预期请求会因 refresh token 失效而失败");
    }

    expect(firstFailure.reason).toMatchObject({
      message: "登录已过期，请重新登录",
    });
  });

  it("登录不使用旧账号的凭据，即使旧 token 已经到期", async () => {
    const { http, useUserStore } = await loadAppAssembly(token("old", -1));
    const { Login } = await import("../auth");
    http.defaults.baseURL = serverUrl;
    const logout = vi.spyOn(useUserStore.getState(), "logout");

    const login = Login({ username: "test", password: "test" });
    await expect(login).rejects.toMatchObject({ response: { status: 401 } });

    expect(requests[0].authorization).toBeFalsy();
    expect(refreshTokenMock).not.toHaveBeenCalled();
    expect(logout).not.toHaveBeenCalled();
  });

  it("HTTP 错误日志仅记录脱敏字段", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    try {
      const { http } = await loadAppAssembly();
      http.defaults.baseURL = serverUrl;

      await expect(http.get("/error")).rejects.toMatchObject({
        response: { status: 500 },
      });

      expect(consoleError).toHaveBeenCalledWith(
        "HTTP Error:",
        expect.objectContaining({ message: expect.any(String) }),
      );
      expect(consoleError.mock.calls.at(-1)?.[1]).not.toHaveProperty("config");
    } finally {
      consoleError.mockRestore();
    }
  });

  it("合并相同的并发 GET 请求", async () => {
    const { http } = await loadAppAssembly();
    http.defaults.baseURL = serverUrl;

    const requests = Promise.all([http.get("/dedupe"), http.get("/dedupe")]);

    await waitFor(() => dedupeRequestCount > 0);
    await wait(20);
    releaseDedupeGate();
    await requests;

    expect(dedupeRequestCount).toBe(1);
  });

  it("SSE 在 401 后刷新重连、续传事件游标，手动关闭不再重连", async () => {
    const { http } = await loadAppAssembly();
    http.defaults.baseURL = serverUrl;
    const closeReasons: string[] = [];

    const subscription = http.sse("/events", {
      lastEventId: "seed-event",
      retryDelay: () => 0,
      onClose: (reason) => {
        closeReasons.push(reason);
      },
    });

    await waitFor(() => requests.length === 3);

    expect(refreshTokenMock).toHaveBeenCalledTimes(1);
    expect(requests[0]).toMatchObject({
      authorization: "Bearer old-access-token",
      lastEventId: "seed-event",
    });
    expect(requests[2]).toMatchObject({
      authorization: "Bearer new-access-token",
      lastEventId: "event-1",
    });

    subscription.close();
    await wait(20);

    expect(requests).toHaveLength(3);
    expect(closeReasons).toEqual(["manual"]);
  });

  it("HTTP 401 与 socket 并发刷新只走一次 RefreshToken", async () => {
    const { http, useUserStore, handleRefreshAndReconnect, socket } =
      await loadAppAssembly();
    const disconnect = vi.spyOn(socket, "disconnect").mockReturnValue(socket);
    const connect = vi.spyOn(socket, "connect").mockReturnValue(socket);
    http.defaults.baseURL = serverUrl;
    expect(await handshake(socket)).toBe("old-access-token");
    const finish = delayRefresh();

    const httpRequest = http.get<{ authorization: string }>("/protected/first");
    await waitFor(() => refreshTokenMock.mock.calls.length === 1);
    const socketRefresh = handleRefreshAndReconnect();
    const duplicate = handleRefreshAndReconnect();
    finish(token("new-access-token"));
    const [httpResponse] = await Promise.all([
      httpRequest,
      socketRefresh,
      duplicate,
    ]);

    expect(refreshTokenMock).toHaveBeenCalledTimes(1);
    expect(httpResponse.data.authorization).toBe("Bearer new-access-token");
    expect(useUserStore.getState().jwtToken?.accessToken).toBe(
      "new-access-token",
    );
    expect(await handshake(socket)).toBe("new-access-token");
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it("POST 收到 401 后不刷新、不重放，也不清空登录状态", async () => {
    const { http, useUserStore } = await loadAppAssembly();
    http.defaults.baseURL = serverUrl;
    const write = http.post("/protected", { name: "report" });
    await expect(write).rejects.toMatchObject({ response: { status: 401 } });
    expect(requests).toHaveLength(1);
    expect(refreshTokenMock).not.toHaveBeenCalled();
    expect(useUserStore.getState().jwtToken?.accessToken).toBe(
      "old-access-token",
    );
  });

  it("上传前等待提前续期，仅用新 token 发送一次", async () => {
    const { http } = await loadAppAssembly(token("old-access-token", 1_000));
    http.defaults.baseURL = serverUrl;
    const body = new FormData();
    body.append("files", new File(["test"], "file.txt"));
    await http.post("/protected", body);
    expect(requests.map((request) => request.authorization)).toEqual([
      "Bearer new-access-token",
    ]);
  });

  it("提前续期临时失败不发送写请求，也不退出登录", async () => {
    const initial = token("old-access-token", 1_000);
    const { http, useUserStore } = await loadAppAssembly(initial);
    http.defaults.baseURL = serverUrl;
    refreshTokenMock.mockRejectedValue(new Error("offline"));
    await expect(http.post("/token")).rejects.toThrow("offline");
    expect(requests).toHaveLength(0);
    expect(useUserStore.getState().jwtToken).toEqual(initial);
  });

  it("旧握手的 401 复用 HTTP 已刷新的快照，即使 token 字符串相同", async () => {
    const { http, useUserStore, handleRefreshAndReconnect, socket } =
      await loadAppAssembly();
    const disconnect = vi.spyOn(socket, "disconnect").mockReturnValue(socket);
    const connect = vi.spyOn(socket, "connect").mockReturnValue(socket);
    http.defaults.baseURL = serverUrl;
    const next = token("old-access-token", 180_000);
    refreshTokenMock.mockResolvedValue(next);
    expect(await handshake(socket)).toBe("old-access-token");
    await expect(http.get("/protected")).rejects.toMatchObject({
      response: { status: 401 },
    });
    await handleRefreshAndReconnect();

    expect(refreshTokenMock).toHaveBeenCalledTimes(1);
    expect(useUserStore.getState().jwtToken).toEqual(next);
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it("退出后旧刷新结果不能覆盖新账号或恢复旧连接", async () => {
    const { client, useUserStore, handleRefreshAndReconnect, socket } =
      await loadAppAssembly();
    const connect = vi.spyOn(socket, "connect").mockReturnValue(socket);
    await handshake(socket);
    const finish = delayRefresh();
    const recovery = handleRefreshAndReconnect();
    await waitFor(() => refreshTokenMock.mock.calls.length === 1);
    useUserStore.getState().logout();
    const other = token("other-account");
    useUserStore.getState().setJwtToken(other);
    finish(token("stale"));
    await recovery;
    expect(connect).not.toHaveBeenCalled();
    expect(useUserStore.getState().jwtToken).toEqual(other);
    client.default.defaults.baseURL = serverUrl;
    const response = await client.default.get("/token");
    expect(response.data.authorization).toBe("Bearer other-account");
  });

  it("SSE 续期失败只关闭当前订阅，临时异常保留登录", async () => {
    const { http, useUserStore } = await loadAppAssembly();
    http.defaults.baseURL = serverUrl;
    refreshTokenMock.mockRejectedValue(new Error("offline"));
    const onError = vi.fn();
    const onClose = vi.fn();
    const subscription = http.sse("/events", { onError, onClose });
    try {
      await waitFor(() => onClose.mock.calls.length > 0);
      expect(onClose).toHaveBeenCalledWith("error");
      expect(onError).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ message: "offline" }),
      );
      expect(requests).toHaveLength(1);
      expect(useUserStore.getState().jwtToken).not.toBeNull();
    } finally {
      subscription.close();
    }
  });

  it("换号时关闭旧订阅并取消在途请求，清除旧用户信息和查询缓存", async () => {
    const { http, useUserStore } = await loadAppAssembly(token("first"));
    const { default: cache } = await import("@/lib/query-client");
    cache.setQueryData(["profile"], "first");
    const store = useUserStore.getState();
    store.setUser({ ...store.user, id: "first" });
    http.defaults.baseURL = serverUrl;
    const stream = http.sse("/events");
    await waitFor(() => requests.length === 1);
    const pending = http.get("/dedupe");
    await waitFor(() => dedupeRequestCount === 1);
    useUserStore.getState().setJwtToken(token("second"));
    releaseDedupeGate();
    await expect(pending).rejects.toMatchObject({ code: "ERR_CANCELED" });
    expect(stream.state).toBe("closed");
    expect(cache.getQueryData(["profile"])).toBeUndefined();
    expect(useUserStore.getState().user.id).toBe("");
  });

  it("新握手再次被拒绝时停止重连，不无限续期", async () => {
    const { handleRefreshAndReconnect, socket } = await loadAppAssembly();
    const connect = vi.spyOn(socket, "connect").mockReturnValue(socket);
    await handshake(socket);
    await handleRefreshAndReconnect();
    await handshake(socket);
    await handleRefreshAndReconnect();
    expect(connect).toHaveBeenCalledOnce();
    expect(refreshTokenMock).toHaveBeenCalledOnce();
  });
});
