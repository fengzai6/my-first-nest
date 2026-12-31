import { DataTable } from "@/components/data-table";
import type {
  ApiKeyStatus,
  IApiKey,
  IApiKeyScope,
  IApiKeysPage,
} from "@/services/types/api-key";
import { Button, Grid, Pagination, Tag, Tooltip } from "antd";
import type { ColumnsType } from "antd/es/table";
import { canIssueScopes } from "./logic";
import { formatTime, KeyIdentifier, KeyUsage } from "./usage";

export const STATUS_LABELS: Record<ApiKeyStatus, string> = {
  active: "有效",
  expired: "已过期",
  revoked: "已撤销",
};

const statusColors = {
  active: "success",
  expired: "warning",
  revoked: "default",
};

interface IKeyTableProps {
  data: IApiKeysPage;
  scopes?: IApiKeyScope[];
  onPageChange: (page: number, pageSize: number) => void;
  onRotate: (item: IApiKey) => void;
  onRevoke: (item: IApiKey) => void;
}

const identity = (item: IApiKey) => {
  const partner = item.rotationPartner;
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium break-all">{item.name}</span>
        <Tag color={statusColors[item.status]}>
          {STATUS_LABELS[item.status]}
        </Tag>
      </div>
      <KeyIdentifier item={item} />
      {partner ? (
        <div className="text-xs text-blue-700">
          <div>
            {partner.role === "previous"
              ? "轮换中 · 此为新钥，旧钥为"
              : "轮换中 · 此为旧钥，新钥为"}
          </div>
          <KeyIdentifier item={partner} />
          <div>到期 {formatTime(partner.expiresAt)}</div>
        </div>
      ) : item.replacesKeyId ? (
        <div className="text-xs break-all text-slate-500">
          轮换自 ID {item.replacesKeyId}
        </div>
      ) : null}
    </div>
  );
};

const dates = (item: IApiKey) => (
  <div className="text-xs leading-5 text-slate-500 tabular-nums">
    <div>创建 {formatTime(item.createdAt)}</div>
    <div>到期 {formatTime(item.expiresAt)}</div>
    {item.revokedAt && <div>撤销 {formatTime(item.revokedAt)}</div>}
  </div>
);

export const KeyTable = ({
  data,
  scopes,
  onPageChange,
  onRotate,
  onRevoke,
}: IKeyTableProps) => {
  const compact = !Grid.useBreakpoint().lg;
  const scopeTags = (item: IApiKey) => (
    <div className="flex flex-wrap gap-1">
      {item.scopes.map((code) => {
        const scope = scopes?.find((entry) => entry.code === code);
        const unavailable = scopes && !scope?.available;
        return (
          <Tooltip key={code} title={scope?.description}>
            <Tag
              color={unavailable ? "warning" : undefined}
              className="m-0! whitespace-normal!"
            >
              {scope?.label ?? code}
              {unavailable && " · 暂不可用"}
            </Tag>
          </Tooltip>
        );
      })}
    </div>
  );

  const actions = (item: IApiKey) => {
    if (item.status !== "active") return null;
    if (item.rotationPartner) {
      return <Button onClick={() => onRevoke(item)}>管理轮换</Button>;
    }
    const canRotate = scopes && canIssueScopes(item.scopes, scopes);
    return (
      <div className="flex flex-wrap gap-2">
        <Tooltip
          title={canRotate ? undefined : "请刷新授权范围，确认原权限均可用"}
        >
          <Button disabled={!canRotate} onClick={() => onRotate(item)}>
            开始轮换
          </Button>
        </Tooltip>
        <Button danger onClick={() => onRevoke(item)}>
          撤销
        </Button>
      </div>
    );
  };

  const columns: ColumnsType<IApiKey> = compact
    ? [
        {
          title: "密钥与授权",
          key: "summary",
          render: (_, item) => (
            <div className="space-y-3">
              {identity(item)}
              {scopeTags(item)}
              {dates(item)}
              <KeyUsage item={item} />
              {actions(item)}
            </div>
          ),
        },
      ]
    : [
        {
          title: "密钥",
          key: "identity",
          width: 250,
          render: (_, item) => identity(item),
        },
        {
          title: "授权范围",
          key: "scopes",
          width: 160,
          render: (_, item) => scopeTags(item),
        },
        {
          title: "有效期",
          key: "dates",
          width: 194,
          render: (_, item) => dates(item),
        },
        {
          title: "授权放行",
          key: "usage",
          width: 190,
          render: (_, item) => <KeyUsage item={item} />,
        },
        {
          title: "操作",
          key: "actions",
          width: 188,
          fixed: "right",
          render: (_, item) => actions(item),
        },
      ];

  return (
    <>
      <DataTable
        columns={columns}
        rowKey="id"
        dataSource={data.list}
        page={data.page}
        pageSize={data.pageSize}
        total={data.total}
        onPaginationChange={onPageChange}
        fitHeight={false}
        scrollX={compact ? undefined : 982}
        showPagination={!compact}
      />
      {compact && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          共 {data.total} 条
          <Pagination
            simple
            size="small"
            current={data.page}
            pageSize={data.pageSize}
            total={data.total}
            onChange={onPageChange}
          />
        </div>
      )}
    </>
  );
};
