import { ApiKeyAccessService } from '@/modules/api-keys/api-key-access.service';
import { CreateApiKeyDto } from '@/modules/api-keys/dto/create-api-key.dto';
import { Permission } from '@/modules/permissions/entities/permission.entity';
import { PermissionsService } from '@/modules/permissions/permissions.service';
import {
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { validate } from 'class-validator';
import { DataSource } from 'typeorm';
import { describe, expect, it, vi } from 'vitest';

describe('API key scopes', () => {
  it('accepts explicit cleanup status access alongside both existing scopes', async () => {
    const dto = Object.assign(new CreateApiKeyDto(), {
      name: '监控服务',
      scopes: ['profile:read', 'key:read', 'attachment-cleanup:read'],
      expiresAt: '2099-01-01T00:00:00Z',
    });
    expect(await validate(dto)).toEqual([]);
  });
});

describe('ApiKeyAccessService', () => {
  const setup = () => {
    const dataSource = new DataSource({ type: 'postgres' });
    const permissions = new PermissionsService(
      dataSource.getRepository(Permission),
    );
    return {
      dataSource,
      access: new ApiKeyAccessService(dataSource, permissions),
    };
  };

  it('requires a grant lookup only for business scopes and refuses unknown stored scopes', async () => {
    const { access } = setup();
    await expect(
      access.assertScopesAvailable('1', ['profile:read', 'key:read']),
    ).resolves.toBeUndefined();
    await expect(
      access.assertScopesAvailable('1', ['attachment-cleanup:read']),
    ).rejects.toThrow(ServiceUnavailableException);
    const legacy = Object.assign(new CreateApiKeyDto(), {
      scopes: ['obsolete:read'],
    });
    await expect(
      access.assertScopesAvailable('1', legacy.scopes),
    ).rejects.toThrow(ForbiddenException);
  });

  it.each([
    { allowed: false, retryAfter: null },
    { allowed: false, retryAfter: -1 },
    { allowed: false, retryAfter: 1.5 },
    { allowed: 'false', retryAfter: 30 },
  ])('fails closed on an invalid quota decision %o', async (decision) => {
    const { dataSource, access } = setup();
    vi.spyOn(dataSource.manager, 'sql').mockResolvedValue([decision]);
    await expect(access.authorize('1', '2', 'profile:read')).rejects.toThrow(
      ServiceUnavailableException,
    );
  });
});
