import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { AxiosError, AxiosHeaders } from "axios";
import { createMemoryRouter } from "react-router";
import { assert, describe, expect, it, vi } from "vitest";
import type {
  IApiKey,
  IApiKeyScope,
  IApiKeysPage,
} from "@/services/types/api-key";
import {
  createIssueGuard,
  getListPage,
  refreshApiKeys,
  getRotationPair,
  findCurrentKey,
  getRevocation,
  canIssueScopes,
  getWriteFailure,
  isValidKeyName,
  parseKeyExpiry,
} from "./logic";

it("纽约春季跳时拒绝不存在的本地时间，保留跳时前后的分钟和秒", () => {
  vi.stubEnv("TZ", "America/New_York");
  const now = vi
    .spyOn(Date, "now")
    .mockReturnValue(Date.parse("2027-03-14T06:00:00Z"));
  try {
    expect(parseKeyExpiry("2027-03-14T01:00")).toBeUndefined();
    expect(parseKeyExpiry("2027-03-14T01:59")).toBe("2027-03-14T06:59:00.000Z");
    expect(parseKeyExpiry("2027-03-14T03:00:01")).toBe(
      "2027-03-14T07:00:01.000Z",
    );
    expect(parseKeyExpiry("2027-03-14T02:30")).toBeUndefined();
    expect(parseKeyExpiry("2027-03-14T02:59:59")).toBeUndefined();
  } finally {
    now.mockRestore();
    vi.unstubAllEnvs();
  }
});

describe("签发离开保护", () => {
  it.each([
    { pending: true, unsaved: false },
    { pending: false, unsaved: true },
  ])(
    "保护站内后退、切换和刷新，换号后允许退出 $pending/$unsaved",
    async ({ pending, unsaved }) => {
      let current = true;
      const guard = createIssueGuard(pending, unsaved, () => current);
      const router = createMemoryRouter([{ path: "*" }], {
        initialEntries: ["/", "/settings?tab=api-keys"],
      });
      try {
        router.getBlocker("issue", guard.shouldBlock);
        await router.navigate(-1);
        expect(router.state.location.search).toBe("?tab=api-keys");
        await router.navigate("/settings?tab=profile");
        expect(router.state.location.search).toBe("?tab=api-keys");
        const event = new Event("beforeunload", { cancelable: true });
        Object.defineProperty(event, "returnValue", { writable: true });
        guard.beforeUnload(event);
        expect(event.defaultPrevented).toBe(true);
        current = false;
        const exit = new Event("beforeunload", { cancelable: true });
        guard.beforeUnload(exit);
        expect(exit.defaultPrevented).toBe(false);
        await router.navigate("/login");
        expect(router.state.location.pathname).toBe("/login");
      } finally {
        router.dispose();
      }
    },
  );

  it("未提交或已确认保存时允许离开", () => {
    expect(createIssueGuard(false, false, () => true).shouldBlock()).toBe(
      false,
    );
  });
});

const active: IApiKey = {
  id: "31",
  name: "同步",
  status: "active",
  keyHint: null,
  scopes: ["profile:read"],
  createdAt: "2026-08-01T10:00:00Z",
  expiresAt: "2030-08-01T10:00:00Z",
  revokedAt: null,
  lastAllowedAt: "2026-08-02T10:00:00Z",
  allowedCount: 5,
  replacesKeyId: "12",
  rotationPartner: null,
};

const other = {
  id: "74",
  expiresAt: "2031-10-10T10:00:00Z",
  keyHint: "ak_…2345",
  lastAllowedAt: null,
  allowedCount: 0,
};

describe("按登录会话刷新密钥列表", () => {
  const pendingPage = () => {
    let resolve!: (value: IApiKeysPage) => void;
    const promise = new Promise<IApiKeysPage>((finish) => {
      resolve = finish;
    });
    return { promise, resolve };
  };

  it("首次 GET 在途时签发，旧响应不能覆盖签发后的列表", async () => {
    const client = new QueryClient();
    const page = { page: 1, pageSize: 20 };
    const queryKey = ["api-keys", "first", "list", page];
    const previous = pendingPage();
    let issued = false;
    const observer = new QueryObserver(client, {
      queryKey,
      queryFn: () =>
        issued
          ? Promise.resolve({ ...page, total: 1, list: [active] })
          : previous.promise,
    });
    const unsubscribe = observer.subscribe(() => {});
    try {
      expect(observer.getCurrentResult().isLoading).toBe(true);
      issued = true;
      const refreshed = refreshApiKeys(client, "first");
      previous.resolve({ ...page, total: 0, list: [] });
      await refreshed;
      expect(observer.getCurrentResult().data?.list).toEqual([active]);
    } finally {
      unsubscribe();
    }
  });

  it("重回曾经空的第二页时，等本轮 GET 成功再校正页码", async () => {
    const client = new QueryClient();
    const page = { page: 2, pageSize: 20 };
    const queryKey = ["api-keys", "first", "list", page];
    const empty = { ...page, total: 20, list: [] };
    client.setQueryData(queryKey, empty);
    const next = pendingPage();
    const observer = new QueryObserver(client, {
      queryKey,
      queryFn: () => next.promise,
    });
    const unsubscribe = observer.subscribe(() => {});
    try {
      expect(getListPage(page, observer.getCurrentResult())).toBe(2);
      next.resolve({ ...page, total: 21, list: [active] });
      expect(
        getListPage(page, await observer.refetch({ cancelRefetch: false })),
      ).toBe(2);
      client.setQueryData(queryKey, empty);
      expect(getListPage(page, observer.getCurrentResult())).toBe(1);
    } finally {
      unsubscribe();
    }
  });
});

describe("跨页轮换", () => {
  const paired: IApiKey = {
    ...active,
    rotationPartner: { ...other, role: "replacement" },
  };

  it("刷新后按 ID 读取最新放行信息，按选定目标确定保留 ID", () => {
    const latest = findCurrentKey(paired, [
      { ...active, id: "90" },
      {
        ...paired,
        allowedCount: 7,
        rotationPartner: { ...other, role: "replacement", allowedCount: 4 },
      },
    ]);
    assert.isDefined(latest);
    expect(getRevocation(latest, "31")).toMatchObject({
      target: { id: "31", allowedCount: 7 },
      remaining: { id: "74", allowedCount: 4 },
    });
    expect(getRevocation(latest, "74")).toMatchObject({
      target: { id: "74", allowedCount: 4 },
      remaining: { id: "31", allowedCount: 7 },
    });
    expect(getRevocation(latest, "90")).toBeUndefined();
  });

  it("配对消失、换人、角色变化或失效时，原确认不能降级为直接撤销", () => {
    expect(findCurrentKey(paired, [])).toBeUndefined();
    expect(findCurrentKey(paired, [active])).toBeUndefined();
    expect(findCurrentKey(active, [paired])).toBeUndefined();
    expect(
      findCurrentKey(paired, [{ ...paired, status: "expired" }]),
    ).toBeUndefined();
    expect(
      findCurrentKey(paired, [
        {
          ...paired,
          rotationPartner: { ...other, id: "81", role: "replacement" },
        },
      ]),
    ).toBeUndefined();
    expect(
      findCurrentKey(paired, [
        { ...paired, rotationPartner: { ...other, role: "previous" } },
      ]),
    ).toBeUndefined();
    expect(getRevocation(active, "31")?.remaining).toBeUndefined();
  });

  it("旧钥曾经参与过另一轮轮换，按本次对方角色确定撤销目标", () => {
    const pair = getRotationPair({
      ...active,
      rotationPartner: { ...other, role: "replacement" },
    });
    expect(pair?.previous).toMatchObject({ id: "31", allowedCount: 5 });
    expect(pair?.replacement).toMatchObject({ id: "74", allowedCount: 0 });
  });

  it("从新钥所在页也能拿到旧钥 ID 和放行记录", () => {
    const pair = getRotationPair({
      ...active,
      ...other,
      replacesKeyId: "31",
      rotationPartner: { ...active, role: "previous" },
    });
    expect(pair?.previous).toMatchObject({
      id: "31",
      keyHint: null,
      allowedCount: 5,
    });
    expect(pair?.replacement.id).toBe("74");
  });

  it("仅有历史替换关系时不阻止再次轮换", () => {
    expect(getRotationPair(active)).toBeNull();
  });
});

it("所有所选权限都必须仍可用，不能自动丢弃失效的授权", () => {
  const scope: IApiKeyScope = {
    code: "profile:read",
    label: "账户",
    description: "账户资料",
    path: "/api/external/profile",
    available: true,
  };
  expect(canIssueScopes(["profile:read"], [scope])).toBe(true);
  expect(canIssueScopes(["profile:read", "key:read"], [scope])).toBe(false);
  expect(
    canIssueScopes(["profile:read"], [{ ...scope, available: false }]),
  ).toBe(false);
  expect(canIssueScopes([], [scope])).toBe(false);
});

it("按去空白后的 Unicode 码点校验名称", () => {
  expect(isValidKeyName("  " + "😀".repeat(64))).toBe(true);
  expect(isValidKeyName("a".repeat(63) + "❤️")).toBe(false);
  expect(isValidKeyName(" ")).toBe(false);
  expect(isValidKeyName("ab\0")).toBe(false);
  expect(isValidKeyName("ab\ud800")).toBe(false);
});

it.each([
  [400, "rejected"],
  [409, "refresh"],
  [403, "refresh"],
  [408, "unknown"],
  [503, "unknown"],
])("写入响应 %i 识别为 %s", (status, expected) => {
  const error = new AxiosError(
    "request failed",
    undefined,
    undefined,
    undefined,
    {
      config: { headers: new AxiosHeaders() },
      headers: {},
      data: {},
      status: Number(status),
      statusText: "Error",
    },
  );
  expect(getWriteFailure(error).kind).toBe(expected);
});

it("断连后无法断定写入失败", () => {
  expect(getWriteFailure(new AxiosError("network")).kind).toBe("unknown");
});
