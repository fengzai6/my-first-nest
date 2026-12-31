import { GlobalExceptionsFilter } from '@/common/filters/global-exception.filter';
import {
  requestContextStorage,
  type IRequestContext,
} from '@/common/context/request-context';
import {
  ErrorException,
  ErrorExceptionCode,
} from '@/common/exceptions/error.exception';
import { LOG_CATEGORY } from '@/shared/log/constants/log.constants';
import type { ILogWriteOptions } from '@/shared/log/interfaces/log.interface';
import { ArgumentsHost, BadRequestException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const createHost = (url = '/api/test') => {
  const json = vi.fn();
  const status = vi.fn(() => ({ json }));
  const request = {
    method: 'GET',
    originalUrl: url,
    url,
    ip: '127.0.0.1',
  };
  const host = {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => ({ status }),
    }),
  } as unknown as ArgumentsHost;

  return { host, json, status };
};

const createFilter = () => {
  const logger = {
    error:
      vi.fn<
        (message: string, error?: unknown, options?: ILogWriteOptions) => void
      >(),
  };

  return {
    filter: new GlobalExceptionsFilter(logger as never),
    logger,
  };
};

describe('GlobalExceptionsFilter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should format custom base exception', () => {
    const { filter } = createFilter();
    const { host, json, status } = createHost();

    filter.catch(new ErrorException(ErrorExceptionCode.USER_NOT_FOUND), host);

    expect(status).toHaveBeenCalledWith(404);
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: ErrorExceptionCode.USER_NOT_FOUND,
        message: '用户不存在',
        path: '/api/test',
        statusCode: 404,
      }),
    );
  });

  it('should join validation exception messages', () => {
    const { filter } = createFilter();
    const { host, json, status } = createHost();

    filter.catch(
      new BadRequestException({
        message: ['name should not be empty', 'age must be number'],
        error: 'Bad Request',
      }),
      host,
    );

    expect(status).toHaveBeenCalledWith(400);
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'Bad Request',
        message: 'name should not be empty, age must be number',
      }),
    );
  });

  it('redacts API credentials in the error path and message', () => {
    const { filter } = createFilter();
    const secret = 'ak_' + 'A'.repeat(43);
    const digest = 'b'.repeat(64);
    const { host, json } = createHost('/api/external/key?apiKey=' + secret);

    filter.catch(new BadRequestException(secret + ' ' + digest), host);

    const body = JSON.stringify(json.mock.calls);
    expect(body).toContain('/api/external/key');
    expect(body).not.toContain(secret);
    expect(body).not.toContain(digest);
  });

  it('redacts encoded credentials in both the path and the echoed routing error', () => {
    const { filter } = createFilter();
    const key = '%61k%5f' + 'a'.repeat(42) + '%2D';
    const path = '/api/' + key + '?%61pi%4Bey=short%20value&keep=%zz';
    const { host, json } = createHost(path);

    filter.catch(new BadRequestException('Cannot GET ' + path), host);

    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({
        path: '/api/[REDACTED]?%61pi%4Bey=[REDACTED]&keep=%zz',
        message: 'Cannot GET /api/[REDACTED]?%61pi%4Bey=[REDACTED]&keep=%zz',
      }),
    );
  });

  it('should expose non-production error message for unknown errors', () => {
    const { filter, logger } = createFilter();
    const { host, json, status } = createHost();
    const requestContext: IRequestContext = {
      requestId: 'request-id',
      startedAt: 0,
      method: 'GET',
      url: '/api/test',
      ip: '127.0.0.1',
    };

    requestContextStorage.run(requestContext, () =>
      filter.catch(new Error('boom'), host),
    );

    expect(status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'Error',
        message: 'boom',
      }),
    );
    expect(logger.error).toHaveBeenCalledWith(
      'HTTP request failed',
      expect.any(Error),
      expect.objectContaining({
        category: LOG_CATEGORY.HTTP,
        statusCode: 500,
        context: { code: 'Error' },
      }),
    );
    expect(logger.error.mock.calls[0]?.[2]?.duration).toEqual(
      expect.any(Number),
    );
  });
});
