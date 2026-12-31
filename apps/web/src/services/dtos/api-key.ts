import type { ApiKeyStatus } from "../types/api-key";

export interface IFindApiKeysQuery {
  page: number;
  pageSize: number;
  search?: string;
  status?: ApiKeyStatus;
}

export interface ICreateApiKeyDto {
  name: string;
  scopes: string[];
  expiresAt: string;
}

export interface IRotateApiKeyDto {
  id: string;
  expiresAt: string;
}
