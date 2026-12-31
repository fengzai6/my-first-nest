import axios from "axios";
import type { QueryClient, UseQueryResult } from "@tanstack/react-query";
import { clampPage } from "@/components/data-table/utils";
import type { IFindApiKeysQuery } from "@/services/dtos/api-key";
import type {
  IApiKey,
  IApiKeyScope,
  IApiKeysPage,
} from "@/services/types/api-key";

export const createIssueGuard = (
  pending: boolean,
  unsaved: boolean,
  isCurrent: () => boolean,
) => {
  const shouldBlock = () => (pending || unsaved) && isCurrent();
  const beforeUnload = (event: BeforeUnloadEvent) => {
    if (!shouldBlock()) return;
    event.preventDefault();
    event.returnValue = true;
  };
  return { shouldBlock, beforeUnload };
};

export const refreshApiKeys = async (
  client: QueryClient,
  sessionId: string | null,
) => {
  const queryKey = ["api-keys", sessionId];
  // NOTE: 列表尚无数据时 invalidateQueries 会复用首次请求，可能读到签发前的快照。
  await client.cancelQueries({ queryKey: [...queryKey, "list"] });
  await client.invalidateQueries({ queryKey });
};

export const getListPage = (
  query: IFindApiKeysQuery,
  list: UseQueryResult<IApiKeysPage>,
) => {
  if (
    !list.isSuccess ||
    !list.isFetchedAfterMount ||
    list.fetchStatus !== "idle"
  )
    return query.page;
  return clampPage(query.page, query.pageSize, list.data.total);
};

export const findCurrentKey = (selected: IApiKey, list: IApiKey[]) =>
  list.find(
    (item) =>
      item.id === selected.id &&
      item.status === "active" &&
      item.rotationPartner?.id === selected.rotationPartner?.id &&
      item.rotationPartner?.role === selected.rotationPartner?.role,
  );

export const getRevocation = (item: IApiKey, targetId: string) => {
  const partner = item.rotationPartner;
  if (item.id === targetId)
    return { target: item, remaining: partner ?? undefined };
  if (partner?.id === targetId) return { target: partner, remaining: item };
};

export const getRotationPair = (key: IApiKey) => {
  const partner = key.rotationPartner;
  if (!partner) return null;
  return partner.role === "previous"
    ? { previous: partner, replacement: key }
    : { previous: key, replacement: partner };
};

export const canIssueScopes = (codes: string[], scopes: IApiKeyScope[]) =>
  codes.length > 0 &&
  codes.every((code) =>
    scopes.some((scope) => scope.code === code && scope.available),
  );

export const parseKeyExpiry = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/.test(value))
    return undefined;
  const date = new Date(value);
  if (!(date.getTime() > Date.now())) return undefined;
  // NOTE: Date 会将夏令时跳过的时间顺延，按目标时刻的偏移还原后须与输入精度内的本地时间一致。
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  if (!local.toISOString().startsWith(value)) return undefined;
  return date.toISOString();
};

export const isValidKeyName = (name: string) =>
  /^[^\0\uD800-\uDFFF]{1,64}$/u.test(name.trim());

export const getWriteFailure = (error: unknown) => {
  const status = axios.isAxiosError(error) ? error.response?.status : undefined;
  if (status === 409 || status === 404) {
    return {
      kind: "refresh",
      message: "密钥状态已变化，请刷新列表核对轮换关系。",
    } as const;
  }
  if (status === 403) {
    return {
      kind: "refresh",
      message: "当前账户权限不足，请刷新可用授权范围。",
    } as const;
  }
  if (status === 401) {
    return {
      kind: "refresh",
      message: "登录状态已失效，请重新登录。",
    } as const;
  }
  if (status === 429) {
    return { kind: "rejected", message: "操作过于频繁，请稍后重试。" } as const;
  }
  if (status && status >= 400 && status < 500 && status !== 408) {
    return {
      kind: "rejected",
      message: "请求被拒绝，请检查输入后重试。",
    } as const;
  }
  return {
    kind: "unknown",
    message: "操作结果待确认，请先刷新列表核对，避免重复提交。",
  } as const;
};
