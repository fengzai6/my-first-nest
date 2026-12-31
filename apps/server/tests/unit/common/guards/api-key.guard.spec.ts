import {
  API_KEY_SCOPE_METADATA,
  type ApiKeyScope,
} from '@/common/constants/api-key';
import { requestContextStorage } from '@/common/context/request-context';
import { ApiKeyGuard } from '@/common/guards/api-key.guard';
import type { ApiKeyAccessService } from '@/modules/api-keys/api-key-access.service';
import {
  ApiKeysService,
  type IApiKeyPrincipal,
} from '@/modules/api-keys/api-keys.service';
import {
  type ExecutionContext,
  ForbiddenException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';

const requestContext = (scope?: ApiKeyScope) => {
  const handler = () => undefined;
  if (scope) Reflect.defineMetadata(API_KEY_SCOPE_METADATA, scope, handler);
  const request = { headers: { 'x-api-key': 'ak_' + 'A'.repeat(43) } };
  const headers = new Map<string, string>();
  const context = {
    getHandler: () => handler,
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => ({
        setHeader: (name: string, value: string) => headers.set(name, value),
      }),
    }),
  } as unknown as ExecutionContext;
  return { context, request, headers };
};

const principalWith = (scopes: ApiKeyScope[]): IApiKeyPrincipal => ({
  key: {
    id: '2',
    name: 'client',
    scopes,
    createdAt: new Date('2026-01-01'),
    expiresAt: new Date('2099-01-01'),
    revokedAt: null,
  },
  profile: { id: '1', username: 'owner' },
});

const principal = principalWith(['profile:read']);

const makeGuard = (
  authenticate = vi.fn().mockResolvedValue(principal),
  authorize = vi.fn().mockResolvedValue(null),
) =>
  new ApiKeyGuard(
    new Reflector(),
    { authenticate } as unknown as ApiKeysService,
    { authorize } as unknown as ApiKeyAccessService,
  );

describe('ApiKeyGuard', () => {
  it('fails closed before looking up credentials if no scope was declared', async () => {
    const { context } = requestContext();
    const authenticate = vi
      .fn()
      .mockRejectedValue(new Error('unexpected lookup'));
    const guard = makeGuard(authenticate);

    await expect(guard.canActivate(context)).rejects.toThrow(
      ForbiddenException,
    );
    expect(authenticate).not.toHaveBeenCalled();
  });

  it('only attaches an API principal to a route with the required scope', async () => {
    const guard = makeGuard();
    const allowed = requestContext('profile:read');
    const denied = requestContext('key:read');

    await expect(guard.canActivate(allowed.context)).resolves.toBe(true);
    expect(allowed.request).toHaveProperty('apiKey', principal);
    expect(allowed.request).not.toHaveProperty('user');
    await expect(guard.canActivate(denied.context)).rejects.toThrow(/key:read/);
    expect(denied.request).not.toHaveProperty('apiKey');
  });

  it('attributes a scope refusal to the authenticated key before the handler', async () => {
    const { context } = requestContext('key:read');
    const audit = {
      requestId: 'request',
      startedAt: Date.now(),
      method: 'GET',
      url: '/api/external/key',
      ip: '127.0.0.1',
    };
    await requestContextStorage.run(audit, async () => {
      await expect(makeGuard().canActivate(context)).rejects.toThrow(
        ForbiddenException,
      );
    });
    expect(audit).toMatchObject({
      userId: '1',
      apiKeyId: '2',
      apiKeyScope: 'key:read',
    });
  });

  it('honors a live permission refusal before exposing the principal', async () => {
    const { context, request } = requestContext('attachment-cleanup:read');
    const guard = makeGuard(
      vi.fn().mockResolvedValue(principalWith(['attachment-cleanup:read'])),
      vi.fn().mockRejectedValue(new ForbiddenException()),
    );
    await expect(guard.canActivate(context)).rejects.toThrow(
      ForbiddenException,
    );
    expect(request).not.toHaveProperty('apiKey');
  });

  it('uses the database retry delay on quota refusal', async () => {
    const { context, request, headers } = requestContext('profile:read');
    const guard = makeGuard(undefined, vi.fn().mockResolvedValue(13));
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: 429,
    });
    expect(headers.get('Retry-After')).toBe('13');
    expect(request).not.toHaveProperty('apiKey');
  });

  it('rejects a key revoked during authorization as unauthenticated', async () => {
    const { context } = requestContext('profile:read');
    const guard = makeGuard(
      undefined,
      vi.fn().mockRejectedValue(new UnauthorizedException()),
    );
    await expect(guard.canActivate(context)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it.each(['authentication', 'authorization'])(
    'fails closed on database failure during %s',
    async (phase) => {
      const { context, request } = requestContext('profile:read');
      const failure = vi.fn().mockRejectedValue(new Error('database offline'));
      const guard =
        phase === 'authentication'
          ? makeGuard(failure)
          : makeGuard(undefined, failure);
      await expect(guard.canActivate(context)).rejects.toThrow(
        ServiceUnavailableException,
      );
      expect(request).not.toHaveProperty('apiKey');
    },
  );
});
