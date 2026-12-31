import { syncStoredSession } from "@/stores/user";
import type {
  ICreateApiKeyDto,
  IFindApiKeysQuery,
  IRotateApiKeyDto,
} from "../dtos/api-key";
import type { IUpdatePasswordDto, IUpdateUserDto } from "../dtos/user";
import type {
  IApiKeyScopes,
  IApiKeysPage,
  IIssuedApiKey,
} from "../types/api-key";
import type { IUser, IUserPermission } from "../types/user";
import http, { authSession } from "./new-http";

/**
 * 获取当前用户信息
 */
export const GetProfile = async () => {
  const res = await http.get<IUser>("/account/profile");

  return res.data;
};

/**
 * 修改当前用户信息
 */
export const UpdateProfile = async (data: IUpdateUserDto) => {
  const res = await http.patch<IUser>("/account/profile", data);

  return res.data;
};

/**
 * 修改当前用户密码
 */
export const UpdatePassword = async (data: IUpdatePasswordDto) => {
  const res = await http.post("/account/password", data);

  return res.data;
};

/**
 * 获取当前用户权限
 */
export const GetUserPermissions = async () => {
  const res = await http.get<IUserPermission[]>("/account/permissions");

  return res.data;
};

const API_KEYS_PATH = "/account/api-keys";

export const GetApiKeys = async (
  params: IFindApiKeysQuery,
  signal?: AbortSignal,
) => {
  const { data } = await http.get<IApiKeysPage>(API_KEYS_PATH, {
    params,
    signal,
  });
  return data;
};

export const GetApiKeyScopes = async (signal: AbortSignal) => {
  const { data } = await http.get<IApiKeyScopes>(`${API_KEYS_PATH}/scopes`, {
    signal,
  });
  return data;
};

export const IssueApiKey = async (
  input: ICreateApiKeyDto | IRotateApiKeyDto,
) => {
  const { signal } = authSession;
  const { expiresAt } = input;
  const response =
    "id" in input
      ? await http.post<IIssuedApiKey>(`${API_KEYS_PATH}/${input.id}/rotate`, {
          expiresAt,
        })
      : await http.post<IIssuedApiKey>(API_KEYS_PATH, {
          name: input.name,
          scopes: input.scopes,
          expiresAt,
        });
  // NOTE: 跨页换号的 storage 事件可能晚于签发响应，交付明文前再核对一次会话。
  if (signal.aborted || !syncStoredSession()) {
    throw new DOMException("登录会话已切换", "AbortError");
  }
  if (response.status !== 200 || !response.data?.apiKey) {
    throw new Error("未收到完整的签发结果");
  }
  return response.data;
};

export const RevokeApiKey = async (id: string, expectedPartnerId?: string) => {
  const response = await http.delete(`${API_KEYS_PATH}/${id}`, {
    params: expectedPartnerId === undefined ? undefined : { expectedPartnerId },
  });
  if (response.status !== 204) throw new Error("未收到撤销确认");
};
