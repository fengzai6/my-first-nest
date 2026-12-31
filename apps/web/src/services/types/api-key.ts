export type ApiKeyStatus = "active" | "expired" | "revoked";

export interface IApiKeyUsage {
  id: string;
  keyHint: string | null;
  expiresAt: string;
  lastAllowedAt: string | null;
  allowedCount: number;
}

export interface IApiKey extends IApiKeyUsage {
  name: string;
  scopes: string[];
  status: ApiKeyStatus;
  createdAt: string;
  revokedAt: string | null;
  replacesKeyId: string | null;
  rotationPartner: (IApiKeyUsage & { role: "previous" | "replacement" }) | null;
}

export interface IIssuedApiKey extends IApiKey {
  apiKey: string;
}

export interface IApiKeysPage {
  list: IApiKey[];
  total: number;
  page: number;
  pageSize: number;
}

export interface IApiKeyScope {
  code: string;
  label: string;
  description: string;
  path: string;
  available: boolean;
}

export interface IApiKeyScopes {
  rateLimitPerMinute: number;
  scopes: IApiKeyScope[];
}
