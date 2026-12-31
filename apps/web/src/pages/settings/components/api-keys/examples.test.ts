import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ApiKeyExamples } from "./examples";

it("仅展示已授权的路径，curl 从标准输入读请求头，参数中只出现服务地址", () => {
  const markup = renderToStaticMarkup(
    createElement(ApiKeyExamples, {
      scopes: [
        {
          code: "key:read",
          label: "密钥",
          description: "读取元数据",
          path: "/api/external/key",
          available: true,
        },
        {
          code: "attachment-cleanup:read",
          label: "附件清理",
          description: "本人手动提交",
          path: "/api/external/attachment-cleanups/latest",
          available: true,
        },
      ],
      codes: ["attachment-cleanup:read"],
    }),
  );
  const text = markup.replaceAll("&#x27;", "'").replaceAll("&quot;", '"');
  expect(text).toContain(
    String.raw`printf 'X-API-Key: %s\n' "$API_KEY" |
  curl -sS -i --fail-with-body -H @- \
    "$API_BASE_URL/api/external/attachment-cleanups/latest"`,
  );
  expect(text).not.toMatch(/curl[^<]*\$API_KEY/);
  expect(markup).not.toContain("/api/external/key");
  expect(markup).not.toContain("/api/api/");
});
