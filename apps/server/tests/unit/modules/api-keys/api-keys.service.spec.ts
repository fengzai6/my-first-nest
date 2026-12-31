import { ApiKeysService } from '@/modules/api-keys/api-keys.service';
import type { CreateApiKeyDto } from '@/modules/api-keys/dto/create-api-key.dto';
import { ApiKey } from '@/modules/api-keys/entities/api-key.entity';
import { User } from '@/modules/users/entities/user.entity';
import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { instanceToPlain } from 'class-transformer';
import type { Repository } from 'typeorm';
import { afterEach, describe, expect, it, vi } from 'vitest';

const now = new Date('2026-12-31T00:00:00.000Z');
const owner = Object.assign(new User(), { id: '1', isActive: true });
const input = {
  name: 'jobs',
  scopes: ['key:read'],
  expiresAt: '2026-12-31T08:00:00+08:00',
} satisfies CreateApiKeyDto;

const createService = () => {
  const repository = {
    create: (data: Partial<ApiKey>) => Object.assign(new ApiKey(), data),
    save: vi.fn((key: ApiKey) =>
      Promise.resolve(Object.assign(key, { id: '2', createdAt: now })),
    ),
    findAndCount: vi.fn(() => Promise.resolve([[], 0])),
  };
  const service = new ApiKeysService(
    repository as unknown as Repository<ApiKey>,
  );
  return { service, repository };
};

describe('ApiKeysService', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('uses the actual instant for expiry and rejects equality at the boundary', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const { service, repository } = createService();
    await expect(service.create(input, owner)).rejects.toThrow(
      BadRequestException,
    );
    expect(repository.save).not.toHaveBeenCalled();
  });

  it('keeps the secret out of the stored entity and its digest out of generic serialization', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const { service, repository } = createService();
    const created = await service.create(
      { ...input, expiresAt: '2026-12-31T08:00:01+08:00' },
      owner,
    );
    const saved = repository.save.mock.calls[0][0];
    expect(created.expiresAt.toISOString()).toBe('2026-12-31T00:00:01.000Z');
    expect(saved.keyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(saved)).not.toContain(created.apiKey);
    expect(instanceToPlain(saved)).not.toHaveProperty('keyHash');
    expect(created).not.toHaveProperty('keyHash');
  });

  it('rejects all management operations for an inactive account', async () => {
    const { service } = createService();
    const inactive = Object.assign(new User(), { id: '1', isActive: false });
    await expect(service.create(input, inactive)).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(service.findAll({}, inactive)).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(service.revoke('2', inactive)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('rejects unsafe offsets instead of passing an overflowing page to PostgreSQL', async () => {
    const { service } = createService();
    await expect(
      service.findAll({ page: 1e30, pageSize: 100 }, owner),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects missing, duplicated and malformed API key headers before a database query', async () => {
    const { service } = createService();
    const key = 'ak_' + 'A'.repeat(43);
    for (const header of [
      undefined,
      '',
      [key, key],
      key + ', ' + key,
      'Bearer ' + key,
    ]) {
      await expect(service.authenticate(header)).rejects.toThrow(
        UnauthorizedException,
      );
    }
  });
});
