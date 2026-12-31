import { IssueApiKey } from "@/services/api/account";
import type { ICreateApiKeyDto } from "@/services/dtos/api-key";
import type {
  IApiKey,
  IApiKeyScope,
  IIssuedApiKey,
} from "@/services/types/api-key";
import { CopyOutlined } from "@ant-design/icons";
import { Alert, App, Button, Checkbox, Form, Input, Modal } from "antd";
import { useEffect, useState } from "react";
import { useBeforeUnload, useBlocker } from "react-router";
import { ApiKeyExamples } from "./examples";
import {
  canIssueScopes,
  createIssueGuard,
  isValidKeyName,
  parseKeyExpiry,
} from "./logic";
import { formatTime, KeyIdentifier } from "./usage";
import { useKeyWrite, type IKeyDialogProps } from "./use-key-write";

interface IIssueDialogProps extends IKeyDialogProps {
  source?: IApiKey;
  sourceChanged: boolean;
  scopes?: IApiKeyScope[];
  onIssued: () => void;
}

const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const expiryError = "请选择有效且晚于当前时间的本地时间";

export const IssueDialog = ({
  source,
  sourceChanged,
  scopes,
  onClose,
  onIssued,
  onInspect,
}: IIssueDialogProps) => {
  const [form] = Form.useForm<ICreateApiKeyDto>();
  const selected: string[] = Form.useWatch("scopes", form) ?? [];
  const [issued, setIssued] = useState<IIssuedApiKey>();
  const [saved, setSaved] = useState(false);
  const [copyState, setCopyState] = useState<"pending" | "copied" | "failed">();
  const { message } = App.useApp();
  const { write, pending, failure, needsReview, isCurrent } = useKeyWrite();
  const guard = createIssueGuard(pending, !!issued && !saved, isCurrent);
  const blocker = useBlocker(guard.shouldBlock);
  useBeforeUnload(guard.beforeUnload);
  const canRotate =
    !sourceChanged && (!source || canIssueScopes(source.scopes, scopes ?? []));

  const submit = (values: ICreateApiKeyDto) => {
    if (!scopes || !canRotate || issued) return;
    const expiresAt = parseKeyExpiry(values.expiresAt);
    if (!expiresAt) {
      form.setFields([{ name: "expiresAt", errors: [expiryError] }]);
      return;
    }
    const input = source
      ? { id: source.id, expiresAt }
      : { name: values.name.trim(), scopes: values.scopes, expiresAt };
    void write(
      () => IssueApiKey(input),
      (result) => {
        setIssued(result);
        onIssued();
      },
    );
  };

  const copy = async () => {
    if (!issued || !isCurrent()) return;
    setCopyState("pending");
    try {
      await navigator.clipboard.writeText(issued.apiKey);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  };

  useEffect(() => {
    if (blocker.state !== "blocked") return;
    blocker.reset();
    void message.warning("请等待签发完成，确认已保存密钥后再离开。");
  }, [blocker, message]);

  if (issued) {
    // NOTE: autoSize 会把明文复制到挂在 document.body 上的隐藏测量框，弹窗卸载后仍保留。
    const secretField = (
      <Input.TextArea
        autoFocus
        readOnly
        autoComplete="off"
        spellCheck={false}
        aria-label="密钥明文"
        className="font-mono! break-all"
        rows={2}
        value={issued.apiKey}
        onFocus={(event) => event.target.select()}
      />
    );
    return (
      <Modal
        open
        title={source ? "新密钥已签发" : "密钥已创建"}
        width={640}
        closable={false}
        mask={{ closable: false }}
        keyboard={false}
        footer={
          <Button type="primary" disabled={!saved} onClick={onClose}>
            关闭
          </Button>
        }
      >
        <div className="space-y-4">
          <div>
            <div className="font-medium break-all">{issued.name}</div>
            <KeyIdentifier item={issued} />
            <div className="text-xs text-slate-500">
              到期 {formatTime(issued.expiresAt)}
            </div>
          </div>
          <Alert
            type="warning"
            showIcon
            title="密钥明文只显示这一次，请立即保存到安全位置。"
          />
          <div className="space-y-2">
            {secretField}
            <div
              className="flex flex-wrap items-center gap-2"
              aria-live="polite"
            >
              <Button
                icon={<CopyOutlined />}
                onClick={() => void copy()}
                loading={copyState === "pending"}
              >
                {copyState === "copied" ? "已复制" : "复制密钥"}
              </Button>
              {copyState === "failed" && (
                <span className="text-amber-700">
                  复制失败，请选中上方明文手动复制。
                </span>
              )}
            </div>
          </div>
          {source && (
            <Alert
              type="info"
              showIcon
              title="新旧密钥各自到期，可单独撤销"
              description={
                <>
                  <KeyIdentifier item={source} />
                  <div>旧钥到期 {formatTime(source.expiresAt)}</div>
                  所有调用端切换并验证后，再到「管理轮换」撤销旧钥。需要回退时，请先切回旧钥并验证调用成功，再撤销新钥。
                </>
              }
            />
          )}
          <Checkbox
            checked={saved}
            onChange={(event) => setSaved(event.target.checked)}
          >
            我已保存密钥，确认关闭后无法再次查看明文
          </Checkbox>
          <ApiKeyExamples scopes={scopes ?? []} codes={issued.scopes} />
        </div>
      </Modal>
    );
  }

  const inspect = () => {
    const name = source?.name ?? form.getFieldValue("name").trim();
    const notice =
      failure?.kind === "unknown"
        ? `请核对「${name}」的创建时间和 ID。若密钥已签发但未收到明文，请撤销该密钥后重新签发。`
        : "";
    onInspect(name, notice);
  };

  return (
    <Modal
      open
      title={source ? "开始轮换" : "创建密钥"}
      width={580}
      onCancel={onClose}
      closable={!pending}
      keyboard={!pending}
      mask={{ closable: false }}
      cancelText="取消"
      cancelButtonProps={{ disabled: pending }}
      okText={needsReview ? "刷新列表核对" : source ? "签发新密钥" : "创建密钥"}
      onOk={needsReview ? inspect : () => form.submit()}
      okButtonProps={{ disabled: !needsReview && (!scopes || !canRotate) }}
      confirmLoading={pending}
    >
      {source && (
        <Alert
          className="mb-4!"
          type="info"
          showIcon
          title="新密钥沿用原名称和授权范围"
          description={
            <>
              <KeyIdentifier item={source} />
              新旧密钥各自到期。部署验证完成后，请手动撤销旧钥。
            </>
          }
        />
      )}
      <Form<ICreateApiKeyDto>
        form={form}
        layout="vertical"
        onFinish={submit}
        disabled={pending || needsReview}
        initialValues={{ name: source?.name, scopes: source?.scopes ?? [] }}
      >
        <Form.Item
          name="name"
          label="密钥名称"
          required
          rules={[
            {
              validator: (_, value: string | undefined) =>
                isValidKeyName(value ?? "")
                  ? Promise.resolve()
                  : Promise.reject(
                      new Error(
                        "请输入 1 至 64 个有效字符，首尾空格不计入长度",
                      ),
                    ),
            },
          ]}
        >
          <Input
            placeholder="例如：附件清理监控"
            autoComplete="off"
            readOnly={!!source}
          />
        </Form.Item>
        <Form.Item
          name="scopes"
          label="授权范围"
          required
          rules={[
            {
              validator: (_, codes: string[]) =>
                canIssueScopes(codes, scopes ?? [])
                  ? Promise.resolve()
                  : Promise.reject(
                      new Error("请至少选择一个可用权限，并移除不可用权限"),
                    ),
            },
          ]}
        >
          <Checkbox.Group
            className="flex! flex-col gap-3"
            disabled={!!source || pending || needsReview}
          >
            {scopes?.map((scope) => (
              <Checkbox
                key={scope.code}
                value={scope.code}
                disabled={
                  !!source ||
                  pending ||
                  needsReview ||
                  (!scope.available && !selected.includes(scope.code))
                }
              >
                <span className="font-medium">{scope.label}</span>{" "}
                <code className="text-xs break-all">{scope.code}</code>
                {!scope.available && (
                  <span className="ml-1 text-amber-700">当前账号权限不足</span>
                )}
                <span className="block text-xs text-slate-600">
                  {scope.description}
                </span>
                <code className="block text-xs break-all text-slate-500">
                  GET {scope.path}
                </code>
              </Checkbox>
            ))}
          </Checkbox.Group>
        </Form.Item>
        <Form.Item
          name="expiresAt"
          label={`${source ? "新密钥" : ""}到期时间（${timeZone}）`}
          required
          rules={[
            {
              validator: (_, value: string) =>
                parseKeyExpiry(value)
                  ? Promise.resolve()
                  : Promise.reject(new Error(expiryError)),
            },
          ]}
        >
          <Input type="datetime-local" step={1} />
        </Form.Item>
      </Form>
      {(!scopes || !canRotate) && (
        <Alert
          showIcon
          type="warning"
          title={
            sourceChanged
              ? "密钥状态或轮换关系已变化，请刷新列表后重新选择。"
              : "原授权范围不可用，请刷新后核对账户权限。"
          }
        />
      )}
      {failure && (
        <Alert
          type={needsReview ? "warning" : "error"}
          showIcon
          title={failure.message}
        />
      )}
    </Modal>
  );
};
