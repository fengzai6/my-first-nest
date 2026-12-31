import { GetApiKeys, GetApiKeyScopes } from "@/services/api/account";
import type { IFindApiKeysQuery } from "@/services/dtos/api-key";
import type { ApiKeyStatus, IApiKey } from "@/services/types/api-key";
import { useUserStore } from "@/stores/user";
import { PlusOutlined, ReloadOutlined } from "@ant-design/icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, App, Button, Empty, Input, Modal, Select, Spin } from "antd";
import { useState } from "react";
import { ApiKeyExamples } from "./examples";
import { KeyTable, STATUS_LABELS } from "./key-table";
import { IssueDialog } from "./issue-dialog";
import { RevokeDialog } from "./revoke-dialog";
import {
  findCurrentKey,
  getListPage,
  isValidKeyName,
  refreshApiKeys,
} from "./logic";

type Dialog =
  | { type: "guide" }
  | { type: "issue"; source?: IApiKey }
  | { type: "revoke"; item: IApiKey };

const statusOptions = Object.entries(STATUS_LABELS).map(([value, label]) => ({
  value,
  label,
}));

export const ApiKeys = () => {
  const [dialog, setDialog] = useState<Dialog>();
  const [review, setReview] = useState("");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState<IFindApiKeysQuery>({
    page: 1,
    pageSize: 20,
  });
  const sessionId = useUserStore((state) => state.sessionId);
  const { message } = App.useApp();
  const client = useQueryClient();
  const queryKey = ["api-keys", sessionId];
  const list = useQuery({
    queryKey: [...queryKey, "list", query],
    queryFn: ({ signal }) => GetApiKeys(query, signal),
    retry: false,
  });
  const catalog = useQuery({
    queryKey: [...queryKey, "scopes"],
    queryFn: ({ signal }) => GetApiKeyScopes(signal),
    retry: false,
  });
  const filtered = Boolean(query.search || query.status);
  const scopes = catalog.isError ? undefined : catalog.data?.scopes;
  const canCreate = scopes?.some((scope) => scope.available);
  const selected =
    dialog?.type === "issue"
      ? dialog.source
      : dialog?.type === "revoke"
        ? dialog.item
        : undefined;
  const current =
    selected && list.isSuccess
      ? findCurrentKey(selected, list.data.list)
      : undefined;
  const reset = (name = "") => {
    setSearch(name);
    setQuery({ page: 1, pageSize: query.pageSize, search: name || undefined });
  };
  const refresh = () => {
    void refreshApiKeys(client, sessionId);
  };
  const close = () => setDialog(undefined);
  const inspect = (name: string, notice: string) => {
    close();
    setReview(notice);
    reset(name);
    refresh();
  };

  const page = getListPage(query, list);
  if (page !== query.page) setQuery({ ...query, page });

  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 basis-72">
          <div className="font-medium">个人 API 密钥</div>
          <p className="mt-1 text-sm text-slate-600">
            {catalog.data &&
              `每把密钥的所有接口共享 ${catalog.data.rateLimitPerMinute} 次 / 60 秒的放行额度。`}
            放行次数包含调试和后续业务失败，请在调用端验证部署结果。
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={!scopes}
            onClick={() => setDialog({ type: "guide" })}
          >
            接入示例
          </Button>
          <Button
            type="primary"
            icon={<PlusOutlined />}
            disabled={!canCreate}
            loading={catalog.isLoading}
            onClick={() => setDialog({ type: "issue" })}
          >
            创建密钥
          </Button>
        </div>
      </div>
      {catalog.isError ? (
        <Alert
          type="warning"
          showIcon
          title="授权范围加载失败，暂时无法签发或轮换。"
          action={
            <Button size="small" onClick={() => void catalog.refetch()}>
              重试
            </Button>
          }
        />
      ) : scopes && !canCreate ? (
        <Alert type="info" showIcon title="此账户暂无可签发的授权范围。" />
      ) : null}
      {review && (
        <Alert
          type="warning"
          showIcon
          title={review}
          closable
          onClose={() => setReview("")}
        />
      )}
      <div className="flex flex-wrap gap-2">
        <Input.Search
          allowClear
          aria-label="按密钥名称搜索"
          placeholder="按密钥名称搜索"
          className="w-full! sm:w-72!"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            if (!event.target.value)
              setQuery({ ...query, page: 1, search: undefined });
          }}
          onSearch={(value) => {
            const name = value.trim();
            if (name && !isValidKeyName(name)) {
              void message.warning("搜索名称最多允许 64 个有效字符");
              return;
            }
            setQuery({ ...query, page: 1, search: name || undefined });
          }}
        />
        <Select<ApiKeyStatus>
          className="w-32"
          allowClear
          aria-label="密钥状态"
          placeholder="全部状态"
          value={query.status}
          options={statusOptions}
          onChange={(status) => setQuery({ ...query, status, page: 1 })}
        />
        <Button
          icon={<ReloadOutlined />}
          loading={list.isFetching || catalog.isFetching}
          onClick={refresh}
        >
          刷新
        </Button>
      </div>
      {list.isError ? (
        <Alert
          showIcon
          type="error"
          title="密钥列表加载失败"
          action={<Button onClick={() => void list.refetch()}>重试</Button>}
        />
      ) : !list.data || (list.isFetching && !list.data.list.length) ? (
        <div className="py-10 text-center">
          <Spin />
        </div>
      ) : !list.data.list.length ? (
        <Empty description={filtered ? "没有匹配的密钥" : "尚未创建密钥"}>
          {filtered && <Button onClick={() => reset()}>清除筛选</Button>}
        </Empty>
      ) : (
        <KeyTable
          data={list.data}
          scopes={scopes}
          onPageChange={(page, pageSize) =>
            setQuery({ ...query, page, pageSize })
          }
          onRotate={(source) => setDialog({ type: "issue", source })}
          onRevoke={(item) => setDialog({ type: "revoke", item })}
        />
      )}
      {dialog?.type === "guide" && (
        <Modal open title="接入示例" footer={null} onCancel={close} width={640}>
          <ApiKeyExamples scopes={catalog.data?.scopes ?? []} />
        </Modal>
      )}
      {dialog?.type === "issue" && (
        <IssueDialog
          source={current ?? dialog.source}
          sourceChanged={Boolean(dialog.source && !current)}
          scopes={scopes}
          onClose={close}
          onInspect={inspect}
          onIssued={() => {
            setReview("");
            reset();
          }}
        />
      )}
      {dialog?.type === "revoke" && !current && (
        <Modal
          open
          title="请重新核对密钥"
          onCancel={close}
          cancelText="取消"
          okText="刷新列表"
          onOk={() => inspect(dialog.item.name, "")}
        >
          无法确认原密钥状态和轮换关系，请刷新列表后重新选择撤销对象。
        </Modal>
      )}
      {dialog?.type === "revoke" && current && (
        <RevokeDialog
          item={current}
          refreshing={list.isFetching}
          onClose={close}
          onInspect={inspect}
          onRevoked={() => {
            close();
            setReview("");
            void message.success("密钥已撤销");
          }}
        />
      )}
    </div>
  );
};
