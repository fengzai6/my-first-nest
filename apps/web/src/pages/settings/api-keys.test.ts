import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { expect, it } from "vitest";
import { Settings } from "./index";
import type { IApiKey } from "@/services/types/api-key";

const renderSettings = (client: QueryClient) =>
  renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(
        MemoryRouter,
        { initialEntries: ["/settings?tab=api-keys"] },
        createElement(Settings),
      ),
    ),
  );

it("直接访问密钥链接时打开 API Keys 标签", () => {
  expect(renderSettings(new QueryClient())).toMatch(
    /aria-selected="true"[^>]*>API Keys</,
  );
});

it("加载期间不会把空缓存显示成尚未签发", () => {
  const markup = renderSettings(new QueryClient());
  expect(markup).toContain('aria-busy="true"');
  expect(markup).not.toContain("尚未创建");
});

const oldKey: IApiKey = {
  id: "9007199254740993",
  name: "清理监控",
  scopes: ["attachment-cleanup:read"],
  status: "active",
  keyHint: null,
  lastAllowedAt: null,
  allowedCount: 0,
  createdAt: "2026-01-01T12:00:00Z",
  expiresAt: "2099-01-01T12:00:00Z",
  revokedAt: null,
  replacesKeyId: null,
  rotationPartner: {
    id: "9007199254740995",
    role: "replacement",
    keyHint: "ak_…b123",
    expiresAt: "2101-03-03T10:00:00Z",
    lastAllowedAt: "2026-01-02T12:00:00Z",
    allowedCount: 3,
  },
};

const renderKey = (key: IApiKey) => {
  const client = new QueryClient();
  const page = { page: 1, pageSize: 20 };
  client.setQueryData(["api-keys", null, "list", page], {
    ...page,
    list: [key],
    total: 1,
  });
  const row =
    renderSettings(client).match(
      /<tr\b[^>]*\bdata-row-key=[^>]*>.*?<\/tr>/s,
    )?.[0] ?? "";
  // NOTE: Ant Design 默认会在「撤销」这类双字按钮的文字中间插入空格。
  const buttons = Array.from(
    row.matchAll(/<button\b[^>]*>(.*?)<\/button>/gs),
    ([, content]) => content.replace(/<[^>]+>/g, "").replace(/\s/g, ""),
  );
  return { row, buttons };
};

it("仅返回旧钥时，历史 ID 和同名新钥仍可辨认且只能处理现有轮换", () => {
  const { row, buttons } = renderKey(oldKey);
  expect(row).toContain("9007199254740993");
  expect(row).toContain("ak_…b123");
  expect(row).toContain("2101");
  expect(row).toContain("2099");
  expect(buttons).toContain("管理轮换");
  expect(buttons).not.toContain("开始轮换");
  expect(buttons).not.toContain("撤销");
});

it("未配对的有效密钥行显示轮换和撤销按钮", () => {
  const { buttons } = renderKey({ ...oldKey, rotationPartner: null });
  expect(buttons).toContain("开始轮换");
  expect(buttons).toContain("撤销");
});

it.each(["expired", "revoked"] as const)(
  "历史记录 %s 没有轮换和撤销操作",
  (status) => {
    const { row, buttons } = renderKey({
      ...oldKey,
      status,
      rotationPartner: null,
      revokedAt: status === "revoked" ? "2026-05-01T00:00:00Z" : null,
    });
    expect(row).toContain("9007199254740993");
    expect(row).toContain(status === "revoked" ? "已撤销" : "已过期");
    expect(buttons).not.toContain("开始轮换");
    expect(buttons).not.toContain("撤销");
  },
);
