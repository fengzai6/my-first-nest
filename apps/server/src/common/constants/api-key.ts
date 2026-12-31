export const API_KEY_HEADER = 'X-API-Key';
export const API_KEY_SCOPE_METADATA = 'apiKeyScope';

export const API_KEY_SCOPE = {
  PROFILE_READ: 'profile:read',
  KEY_READ: 'key:read',
  ATTACHMENT_CLEANUP_READ: 'attachment-cleanup:read',
} as const;

export type ApiKeyScope = (typeof API_KEY_SCOPE)[keyof typeof API_KEY_SCOPE];
