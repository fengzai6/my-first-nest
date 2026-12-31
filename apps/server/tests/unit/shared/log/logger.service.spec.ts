import {
  requestContextStorage,
  type IRequestContext,
} from '@/common/context/request-context';
import { LOG_CATEGORY, LOG_LEVEL } from '@/shared/log/constants/log.constants';
import { LoggerService } from '@/shared/log/logger.service';
import { initSnowflake, resetSnowflake } from '@/shared/utils/snowflake';
import * as snowflake from '@/shared/utils/snowflake';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const createLogger = () => {
  const queue = {
    enqueue: vi.fn(),
  };
  const logger = new LoggerService(queue as never);

  return { logger, queue };
};

const createKeyContext = (): IRequestContext => ({
  requestId: 'external-request',
  startedAt: 0,
  method: 'GET',
  url: '/api/external/profile',
  ip: '127.0.0.1',
  userId: 'owner-id',
  apiKeyId: 'key-id',
  apiKeyScope: 'profile:read',
});

describe('LoggerService', () => {
  beforeEach(() => {
    initSnowflake(0n, 0n);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetSnowflake();
  });

  it('writes CLEF JSON and queues an enriched event without awaiting I/O', () => {
    const { logger, queue } = createLogger();
    const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const context: IRequestContext = {
      requestId: 'request-1',
      startedAt: 0,
      method: 'GET',
      url: '/api/cats',
      ip: '127.0.0.1',
      userId: 'user-1',
    };

    requestContextStorage.run(context, () =>
      logger.log('request completed', { category: LOG_CATEGORY.HTTP }),
    );

    expect(queue.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        level: LOG_LEVEL.INFO,
        requestId: 'request-1',
        userId: 'user-1',
        method: 'GET',
        url: '/api/cats',
        context: null,
      }),
    );
    const output = String(write.mock.calls[0]?.[0]);
    expect(output).toContain('"@m":"request completed"');
    expect(output).toContain('"requestId":"request-1"');
    expect(JSON.parse(output)).toMatchObject({
      '@l': 'Info',
      '@m': 'request completed',
      requestId: 'request-1',
      userId: 'user-1',
    });
  });

  it('attributes a successful HTTP event to the key without enriching business logs', () => {
    const { logger, queue } = createLogger();
    const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true);

    requestContextStorage.run(createKeyContext(), () => {
      logger.log('HTTP request completed', { category: LOG_CATEGORY.HTTP });
      logger.log('Read profile', { context: { profileId: 'owner-id' } });
    });

    const expected = {
      requestId: 'external-request',
      userId: 'owner-id',
      context: { apiKeyId: 'key-id', apiKeyScope: 'profile:read' },
    };
    expect(JSON.parse(String(write.mock.calls[0]?.[0]))).toMatchObject(
      expected,
    );
    expect(queue.enqueue).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining(expected),
    );
    expect(queue.enqueue).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ context: { profileId: 'owner-id' } }),
    );
  });

  it('keeps the failure code and request identity when a recognized key is denied', () => {
    const { logger, queue } = createLogger();
    const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const context = { code: 'Forbidden' };

    requestContextStorage.run(createKeyContext(), () => {
      logger.error('HTTP request failed', new Error('Forbidden'), {
        category: LOG_CATEGORY.HTTP,
        statusCode: 403,
        context,
      });
    });

    const expected = {
      requestId: 'external-request',
      userId: 'owner-id',
      statusCode: 403,
      context: {
        code: 'Forbidden',
        apiKeyId: 'key-id',
        apiKeyScope: 'profile:read',
      },
    };
    expect(JSON.parse(String(write.mock.calls[0]?.[0]))).toMatchObject(
      expected,
    );
    expect(queue.enqueue).toHaveBeenCalledWith(
      expect.objectContaining(expected),
    );
    expect(context).toEqual({ code: 'Forbidden' });
  });

  it('reports queue failures without exposing credentials or throwing to the caller', () => {
    const { logger, queue } = createLogger();
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    queue.enqueue.mockImplementation(() => {
      throw new Error('enqueue failed for /api/%61k_' + 'Z'.repeat(43));
    });

    expect(() => logger.log('request completed')).not.toThrow();
    expect(String(stderr.mock.calls[0]?.[0])).toContain(
      'Failed to create or enqueue log: enqueue failed for /api/[REDACTED]',
    );
  });

  it('does not let event construction failures escape to the caller', () => {
    const { logger, queue } = createLogger();
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    vi.spyOn(snowflake, 'generateSnowflakeId').mockImplementation(() => {
      throw new Error('clock moved backwards');
    });

    expect(() => logger.log('request completed')).not.toThrow();
    expect(queue.enqueue).not.toHaveBeenCalled();
    expect(String(stderr.mock.calls[0]?.[0])).toContain(
      'Failed to create or enqueue log',
    );
  });

  it('serializes non-Error values into the stack field', () => {
    const { logger, queue } = createLogger();
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);

    logger.error('request failed', { reason: 'invalid token' });

    expect(queue.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        level: LOG_LEVEL.ERROR,
        stack: '{"reason":"invalid token"}',
      }),
    );
  });

  it('redacts encoded credentials in the URL, message and stack before both log sinks', () => {
    const { logger, queue } = createLogger();
    const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const key = 'ak%5F' + '%42'.repeat(43);
    const url = '/api/' + key + '?x%2Dapi%2Dkey=short%26value&ok=%2F';
    const masked = '/api/[REDACTED]?x%2Dapi%2Dkey=[REDACTED]&ok=%2F';
    const error = new Error(url);
    error.stack = 'Error: ' + url + '\n    at handler';

    logger.error('Cannot GET ' + url, error, {
      category: LOG_CATEGORY.HTTP,
      url,
    });

    expect(JSON.parse(String(write.mock.calls[0]?.[0]))).toMatchObject({
      '@m': 'Cannot GET ' + masked,
      '@x': 'Error: ' + masked + '\n    at handler',
      url: masked,
    });
    expect(queue.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Cannot GET ' + masked,
        stack: 'Error: ' + masked + '\n    at handler',
        url: masked,
      }),
    );
  });

  it('keeps API keys and their digests out of both HTTP log sinks', () => {
    const { logger, queue } = createLogger();
    const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const secret = 'ak_' + 'A'.repeat(43);
    const digest = 'b'.repeat(64);
    const url = '/api/external/profile?apiKey=' + secret;

    logger.error('HTTP request failed', new Error(url + ' ' + digest), { url });

    for (const output of [
      String(write.mock.calls[0]?.[0]),
      JSON.stringify(queue.enqueue.mock.calls),
    ]) {
      expect(output).toContain('/api/external/profile');
      expect(output).not.toContain(secret);
      expect(output).not.toContain(digest);
    }
  });
});
