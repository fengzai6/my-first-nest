import type { IApiKeyScope } from "@/services/types/api-key";
import { Typography } from "antd";

interface IApiKeyExamplesProps {
  scopes: IApiKeyScope[];
  codes?: string[];
}

export const ApiKeyExamples = ({ scopes, codes }: IApiKeyExamplesProps) => (
  <div className="space-y-3 text-sm">
    <p>
      在服务端设置环境变量 <code>API_BASE_URL</code>（服务地址，不含 /api
      和末尾斜杠）和 <code>API_KEY</code>。curl 通过标准输入读取{" "}
      <code>X-API-Key</code> 请求头。
    </p>
    {scopes.map((scope) => {
      if (codes && !codes.includes(scope.code)) return null;
      const command = String.raw`printf 'X-API-Key: %s\n' "$API_KEY" |
  curl -sS -i --fail-with-body -H @- \
    "$API_BASE_URL${scope.path}"`;
      return (
        <div key={scope.code}>
          <div className="font-medium">
            {scope.label}{" "}
            <code className="text-xs break-all text-slate-500">
              {scope.code}
            </code>
          </div>
          <div className="mb-1 text-slate-600">{scope.description}</div>
          {scope.code === "attachment-cleanup:read" && (
            <div className="mb-1 text-slate-600">
              没有手动提交记录时，返回的 job 为 null。
            </div>
          )}
          {scope.available ? (
            <Typography.Paragraph
              copyable={{ text: command }}
              className="mb-0! rounded-md bg-slate-50 p-3 font-mono! text-xs! leading-5! wrap-anywhere whitespace-pre-wrap! select-text"
            >
              {command}
            </Typography.Paragraph>
          ) : (
            <p className="text-amber-700">当前账号缺少此接口所需权限。</p>
          )}
        </div>
      );
    })}
    {!codes && (
      <p className="text-xs leading-5 text-slate-600">
        401 请检查密钥和有效期。403 请核对授权范围和账号权限。429 请按
        Retry-After 等待后重试。503 表示服务暂时不可用。
      </p>
    )}
  </div>
);
