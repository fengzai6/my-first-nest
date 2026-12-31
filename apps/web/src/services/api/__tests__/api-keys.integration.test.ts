import axios, { AxiosError, type InternalAxiosRequestConfig } from "axios";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";

vi.mock("antd", () => ({ message: { error: vi.fn() } }));

const originalAdapter = axios.defaults.adapter;
const input = {
  name: "清理进度",
  scopes: ["attachment-cleanup:read"],
  expiresAt: "2099-10-10T00:00:00.000Z",
};
const issued = {
  ...input,
  id: "9007199254740995",
  keyHint: "ak_…test",
  createdAt: "2026-10-10T00:00:00.000Z",
  status: "active",
  revokedAt: null,
  allowedCount: 0,
  lastAllowedAt: null,
  replacesKeyId: null,
  rotationPartner: null,
  apiKey: "ak_" + "x".repeat(39) + "test",
};

const loadAccount = async () => {
  const { useUserStore } = await import("@/stores/user");
  useUserStore.getState().setJwtToken({
    accessToken: "account-session",
    expiresAt: Date.now() + 120_000,
  });
  return import("../account");
};

beforeEach(() => {
  vi.resetModules();
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
});

afterEach(() => {
  axios.defaults.adapter = originalAdapter;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("以登录账户签发，轮换只提交新到期时间并保留字符串 ID", async () => {
  const requests: InternalAxiosRequestConfig[] = [];
  const replacement = {
    ...issued,
    id: "9007199254740997",
    replacesKeyId: issued.id,
    rotationPartner: {
      id: issued.id,
      role: "previous",
      keyHint: issued.keyHint,
      expiresAt: issued.expiresAt,
      lastAllowedAt: null,
      allowedCount: 0,
    },
    apiKey: "ak_" + "y".repeat(39) + "test",
  };
  axios.defaults.adapter = async (config) => {
    requests.push(config);
    const data = requests.length === 1 ? issued : replacement;
    return { config, data, status: 200, statusText: "OK", headers: {} };
  };
  const { IssueApiKey } = await loadAccount();
  await expect(IssueApiKey(input)).resolves.toEqual(issued);
  await expect(IssueApiKey({ ...input, id: issued.id })).resolves.toEqual(
    replacement,
  );
  expect(
    requests.map(({ url, data, method }) => [method, url, JSON.parse(data)]),
  ).toEqual([
    ["post", "/account/api-keys", input],
    [
      "post",
      "/account/api-keys/9007199254740995/rotate",
      { expiresAt: input.expiresAt },
    ],
  ]);
  for (const request of requests) {
    expect(request.headers.get("Authorization")).toBe("Bearer account-session");
    expect(request.headers.has("X-API-Key")).toBe(false);
  }
  expect(localStorage.getItem("USER_STORE")).not.toContain(issued.apiKey);
});

it("其他标签已换号但存储事件尚未到达时丢弃签发结果", async () => {
  axios.defaults.adapter = async (config) => {
    localStorage.setItem(
      "USER_STORE",
      JSON.stringify({
        state: { jwtToken: { accessToken: "second" }, sessionId: "other" },
      }),
    );
    return { config, data: issued, status: 200, statusText: "OK", headers: {} };
  };
  const { IssueApiKey } = await loadAccount();
  await expect(IssueApiKey(input)).rejects.toThrow();
  const { useUserStore } = await import("@/stores/user");
  expect(useUserStore.getState().jwtToken).toBeNull();
  expect(localStorage.getItem("USER_STORE")).toContain("second");
});

it("签发超时只发送一次", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  let attempts = 0;
  axios.defaults.adapter = async (config) => {
    attempts++;
    throw new AxiosError("timeout", "ECONNABORTED", config);
  };
  const { IssueApiKey } = await loadAccount();
  await expect(IssueApiKey(input)).rejects.toMatchObject({
    code: "ECONNABORTED",
  });
  expect(attempts).toBe(1);
});

it("签发缺少明文或撤销未返回 204 时保留结果未知状态", async () => {
  axios.defaults.adapter = async (config) => ({
    config,
    status: 200,
    statusText: "OK",
    headers: {},
    data: {},
  });
  const { IssueApiKey, RevokeApiKey } = await loadAccount();
  await expect(IssueApiKey(input)).rejects.toThrow();
  await expect(RevokeApiKey(issued.id)).rejects.toThrow();
});

it("按名称和状态查询本人密钥，仅撤销所选 ID", async () => {
  const requests: InternalAxiosRequestConfig[] = [];
  axios.defaults.adapter = async (config) => {
    requests.push(config);
    return config.method === "delete"
      ? { config, headers: {}, status: 204, statusText: "No Content", data: "" }
      : {
          config,
          headers: {},
          status: 200,
          statusText: "OK",
          data: { list: [], page: 2, pageSize: 10, total: 0 },
        };
  };
  const { GetApiKeys, RevokeApiKey } = await loadAccount();
  await GetApiKeys({ search: "清理", status: "active", page: 2, pageSize: 10 });
  await RevokeApiKey(issued.id);
  await RevokeApiKey("9007199254740997", issued.id);
  expect(requests[1].params).toBeUndefined();
  expect(requests).toMatchObject([
    {
      method: "get",
      url: "/account/api-keys",
      params: { search: "清理", status: "active", page: 2, pageSize: 10 },
    },
    { method: "delete", url: "/account/api-keys/9007199254740995" },
    {
      method: "delete",
      url: "/account/api-keys/9007199254740997",
      params: { expectedPartnerId: "9007199254740995" },
    },
  ]);
});

it("撤销在途时退出再回到密钥页，204 只刷新同会话的新列表，旧弹窗不回调", async () => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let revoked = false;
  axios.defaults.adapter = async (config) => {
    await pending;
    revoked = true;
    return {
      config,
      headers: {},
      status: 204,
      statusText: "No Content",
      data: "",
    };
  };
  const { RevokeApiKey } = await loadAccount();
  const { useUserStore } = await import("@/stores/user");
  const { completeKeyWrite } =
    await import("@/pages/settings/components/api-keys/use-key-write");
  const { sessionId } = useUserStore.getState();
  const client = new QueryClient();
  const queryKey = ["api-keys", sessionId, "list", { page: 1, pageSize: 20 }];
  const request = RevokeApiKey(issued.id);
  const observer = new QueryObserver(client, {
    queryKey,
    queryFn: async () => (revoked ? "revoked" : "active"),
  });
  const unsubscribe = observer.subscribe(() => {});
  let notified = false;
  try {
    await observer.refetch();
    expect(observer.getCurrentResult().data).toBe("active");
    finish();
    await request;
    completeKeyWrite(client, sessionId, false, () => {
      notified = true;
    });
    await vi.waitFor(() =>
      expect(observer.getCurrentResult().data).toBe("revoked"),
    );
    expect(notified).toBe(false);
  } finally {
    unsubscribe();
  }
});
