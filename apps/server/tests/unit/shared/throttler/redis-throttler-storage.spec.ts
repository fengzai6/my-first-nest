import { RedisThrottlerStorage } from '@/shared/throttler/redis-throttler-storage';
import { AppThrottlerGuard } from '@/shared/throttler/throttler.guard';
import { Reflector } from '@nestjs/core';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host';
import { RedisClientType } from '@redis/client';
import { beforeEach, describe, expect, it, MockInstance, vi } from 'vitest';

type MockRedis = {
  eval: MockInstance<
    (
      script: string,
      options: {
        keys: string[];
        arguments: string[];
      },
    ) => Promise<number>
  >;
  pTTL: MockInstance<(key: string) => Promise<number>>;
  set: MockInstance<
    (
      key: string,
      value: string,
      options: {
        PX: number;
      },
    ) => Promise<string>
  >;
};

const createRedis = (): MockRedis => ({
  eval: vi.fn(() => Promise.resolve(1)),
  pTTL: vi.fn(() => Promise.resolve(1000)),
  set: vi.fn(() => Promise.resolve('OK')),
});

describe('RedisThrottlerStorage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should degrade to unlimited when redis client is missing', async () => {
    const storage = new RedisThrottlerStorage(null);

    await expect(
      storage.increment('ip', 1000, 10, 5000, 'default'),
    ).resolves.toEqual({
      totalHits: 0,
      timeToExpire: 1,
      isBlocked: false,
      timeToBlockExpire: 0,
    });
  });

  it('should return blocked status when block key exists', async () => {
    const redis = createRedis();
    const storage = new RedisThrottlerStorage(
      redis as unknown as RedisClientType,
    );

    redis.pTTL.mockResolvedValueOnce(3001);

    await expect(
      storage.increment('ip', 1000, 10, 5000, 'default'),
    ).resolves.toEqual({
      totalHits: 11,
      timeToExpire: 1,
      isBlocked: true,
      timeToBlockExpire: 4,
    });
    expect(redis.eval).not.toHaveBeenCalled();
  });

  it('should increment hits and allow request under limit', async () => {
    const redis = createRedis();
    const storage = new RedisThrottlerStorage(
      redis as unknown as RedisClientType,
    );

    redis.pTTL.mockResolvedValueOnce(-2).mockResolvedValueOnce(900);
    redis.eval.mockResolvedValue(2);

    await expect(
      storage.increment('ip', 1000, 10, 5000, 'default'),
    ).resolves.toEqual({
      totalHits: 2,
      timeToExpire: 1,
      isBlocked: false,
      timeToBlockExpire: 0,
    });
  });

  it.each([-2, -1, 0])('计数 pTTL 为 %i 时返回零秒', async (ttl) => {
    const redis = createRedis();
    const storage = new RedisThrottlerStorage(
      redis as unknown as RedisClientType,
    );
    redis.pTTL.mockResolvedValueOnce(-2).mockResolvedValueOnce(ttl);
    await expect(
      storage.increment('ip', 1000, 10, 5000, 'default'),
    ).resolves.toMatchObject({ timeToExpire: 0, isBlocked: false });
  });

  it('守卫将首次超限和剩余阻塞时间以秒写入 Retry-After', async () => {
    const redis = createRedis();
    redis.pTTL
      .mockResolvedValueOnce(-2)
      .mockResolvedValueOnce(900)
      .mockResolvedValueOnce(44_001);
    redis.eval.mockResolvedValue(11);
    const guard = new AppThrottlerGuard(
      [{ ttl: 60_000, limit: 10 }],
      new RedisThrottlerStorage(redis as unknown as RedisClientType),
      new Reflector(),
    );
    await guard.onModuleInit();
    const setHeader = vi.fn();
    const context = new ExecutionContextHost(
      [{ ip: '127.0.0.1', headers: {} }, { setHeader }],
      AppThrottlerGuard,
      () => undefined,
    );
    for (const seconds of [60, 45]) {
      await expect(guard.canActivate(context)).rejects.toMatchObject({
        status: 429,
      });
      expect(setHeader).toHaveBeenLastCalledWith('Retry-After', seconds);
    }
    expect(redis.eval).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      expect.objectContaining({ arguments: ['60000'] }),
    );
  });

  it('should set block key when hits exceed limit', async () => {
    const redis = createRedis();
    const storage = new RedisThrottlerStorage(
      redis as unknown as RedisClientType,
    );

    redis.pTTL.mockResolvedValueOnce(-2).mockResolvedValueOnce(800);
    redis.eval.mockResolvedValue(11);

    await expect(
      storage.increment('ip', 1000, 10, 5000, 'default'),
    ).resolves.toMatchObject({
      totalHits: 11,
      isBlocked: true,
      timeToExpire: 1,
      timeToBlockExpire: 5,
    });
    expect(redis.set).toHaveBeenCalledWith('throttle:block:default:ip', '1', {
      PX: 5000,
    });
  });

  it('should degrade to unlimited when redis command fails', async () => {
    const redis = createRedis();
    const storage = new RedisThrottlerStorage(
      redis as unknown as RedisClientType,
    );

    redis.pTTL.mockRejectedValue(new Error('redis down'));

    await expect(
      storage.increment('ip', 1000, 10, 5000, 'default'),
    ).resolves.toEqual({
      totalHits: 0,
      timeToExpire: 1,
      isBlocked: false,
      timeToBlockExpire: 0,
    });
  });
});
