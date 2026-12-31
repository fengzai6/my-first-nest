import {
  API_KEY_SCOPE_METADATA,
  type ApiKeyScope,
} from '@/common/constants/api-key';
import { ApiKeyGuard } from '@/common/guards/api-key.guard';
import {
  ApiKeysService,
  type IApiKeyPrincipal,
} from '@/modules/api-keys/api-keys.service';
import { type ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';

const requestContext = (scope?: ApiKeyScope) => {
  const handler = () => undefined;
  if (scope) Reflect.defineMetadata(API_KEY_SCOPE_METADATA, scope, handler);
  const request = { headers: { 'x-api-key': 'ak_' + 'A'.repeat(43) } };
  const context = {
    getHandler: () => handler,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  return { context, request };
};

const principal: IApiKeyPrincipal = {
  key: {
    id: '2',
    name: 'client',
    scopes: ['profile:read'],
    createdAt: new Date('2026-01-01'),
    expiresAt: new Date('2099-01-01'),
    revokedAt: null,
  },
  profile: { id: '1', username: 'owner' },
};

describe('ApiKeyGuard', () => {
  it('fails closed before looking up credentials if no scope was declared', async () => {
    const { context } = requestContext();
    const authenticate = vi
      .fn()
      .mockRejectedValue(new Error('unexpected lookup'));
    const guard = new ApiKeyGuard(new Reflector(), {
      authenticate,
    } as unknown as ApiKeysService);

    await expect(guard.canActivate(context)).rejects.toThrow(
      ForbiddenException,
    );
    expect(authenticate).not.toHaveBeenCalled();
  });

  it('only attaches an API principal to a route with the required scope', async () => {
    const authenticate = vi.fn().mockResolvedValue(principal);
    const guard = new ApiKeyGuard(new Reflector(), {
      authenticate,
    } as unknown as ApiKeysService);
    const allowed = requestContext('profile:read');
    const denied = requestContext('key:read');

    await expect(guard.canActivate(allowed.context)).resolves.toBe(true);
    expect(allowed.request).toHaveProperty('apiKey', principal);
    expect(allowed.request).not.toHaveProperty('user');
    await expect(guard.canActivate(denied.context)).rejects.toThrow(/key:read/);
    expect(denied.request).not.toHaveProperty('apiKey');
  });
});
