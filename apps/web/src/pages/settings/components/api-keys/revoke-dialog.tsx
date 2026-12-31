import { RevokeApiKey } from "@/services/api/account";
import type { IApiKey } from "@/services/types/api-key";
import { Alert, Button, Modal } from "antd";
import { useState } from "react";
import { getRevocation, getRotationPair } from "./logic";
import { formatTime, KeyIdentifier, KeyUsage } from "./usage";
import { useKeyWrite, type IKeyDialogProps } from "./use-key-write";

interface IRevokeDialogProps extends IKeyDialogProps {
  item: IApiKey;
  refreshing: boolean;
  onRevoked: () => void;
}

export const RevokeDialog = ({
  item,
  refreshing,
  onClose,
  onInspect,
  onRevoked,
}: IRevokeDialogProps) => {
  const pair = getRotationPair(item);
  const [targetId, setTargetId] = useState(pair ? undefined : item.id);
  const { write, pending, failure, needsReview } = useKeyWrite();

  if (pair && !targetId) {
    return (
      <Modal open title="管理轮换" width={600} footer={null} onCancel={onClose}>
        <div className="space-y-3">
          <div className="font-medium break-all">{item.name}</div>
          <p>
            所有调用端切换并验证后，请撤销旧钥。部署失败时请先切回旧钥并验证调用成功，再撤销新钥。
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {(["previous", "replacement"] as const).map((role) => {
              const key = pair[role];
              const label = role === "previous" ? "旧钥" : "新钥";
              return (
                <div
                  key={key.id}
                  className="flex min-w-0 flex-col items-start gap-3 rounded-lg border p-4"
                >
                  <div className="font-medium">
                    {label}
                    {key.id === item.id && "（当前行）"}
                  </div>
                  <KeyIdentifier item={key} />
                  <div className="text-xs text-slate-600">
                    到期 {formatTime(key.expiresAt)}
                  </div>
                  <KeyUsage item={key} />
                  <Button
                    danger
                    className="mt-auto"
                    disabled={refreshing}
                    onClick={() => setTargetId(key.id)}
                  >
                    撤销{label}
                  </Button>
                </div>
              );
            })}
          </div>
          <p className="text-xs text-slate-500">
            放行次数含调试及后续业务失败。请在调用端核实切换情况，并留意旧钥是否仍有请求。
          </p>
        </div>
      </Modal>
    );
  }
  const selection = targetId && getRevocation(item, targetId);
  if (!selection) return null;
  const { target, remaining } = selection;
  const revokingPrevious = target.id === pair?.previous.id;
  const label = pair ? (revokingPrevious ? "旧钥" : "新钥") : "密钥";
  const confirm = () => {
    if (needsReview) {
      const notice =
        failure?.kind === "unknown"
          ? `请核对「${item.name}」下 ID ${target.id} 的撤销状态。`
          : "";
      onInspect(item.name, notice);
      return;
    }
    if (refreshing) return;
    void write(() => RevokeApiKey(target.id, remaining?.id), onRevoked);
  };

  return (
    <Modal
      open
      title={`确认撤销${label}`}
      onCancel={onClose}
      onOk={confirm}
      cancelText="取消"
      okText={needsReview ? "刷新列表核对" : `撤销${label}`}
      closable={!pending}
      keyboard={!pending}
      mask={{ closable: false }}
      cancelButtonProps={{ disabled: pending }}
      okButtonProps={{
        danger: !needsReview,
        disabled: refreshing && !needsReview,
      }}
      confirmLoading={pending}
    >
      <div className="space-y-3">
        <div className="font-medium break-all">{item.name}</div>
        <KeyIdentifier item={target} />
        <div>到期 {formatTime(target.expiresAt)}</div>
        <KeyUsage item={target} />
        {remaining && (
          <div className="rounded-md bg-slate-50 p-3">
            <div>保留{revokingPrevious ? "新钥" : "旧钥"}</div>
            <KeyIdentifier item={remaining} />
            <div>到期 {formatTime(remaining.expiresAt)}</div>
            <KeyUsage item={remaining} />
          </div>
        )}
        <Alert
          type="warning"
          showIcon
          title={`撤销不可恢复，仍使用此${label}的请求将立即失效。`}
          description={
            remaining &&
            "请确认所有调用端已完成切换。两把密钥仍有效且配对一致时才会执行撤销。"
          }
        />
        {failure && (
          <Alert
            showIcon
            type={needsReview ? "warning" : "error"}
            title={failure.message}
          />
        )}
      </div>
    </Modal>
  );
};
