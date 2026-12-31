import { PostResponseInterceptor } from '@/common/interceptors/post-response.interceptor';
import { TimeoutInterceptor } from '@/common/interceptors/timeout.interceptor';
import { usePipes } from '@/common/pipes';
import { defaultConfig } from '@/config/config.default';
import { getConfig } from '@/config/configuration';
import { AttachmentSignatureService } from '@/modules/attachments/attachment-signature.service';
import { enableUploadShutdown } from '@/modules/attachments/attachment-upload-shutdown';
import { AttachmentsController } from '@/modules/attachments/attachments.controller';
import { AttachmentsService } from '@/modules/attachments/attachments.service';
import { Attachment } from '@/modules/attachments/entities/attachment.entity';
import { AttachmentUploadQuotaService } from '@/modules/attachments/services/attachment-upload-quota.service';
import { LocalAttachmentStorageService } from '@/modules/attachments/services/local-attachment-storage.service';
import { User } from '@/modules/users/entities/user.entity';
import { RedisThrottlerStorage } from '@/shared/throttler/redis-throttler-storage';
import { AppThrottlerGuard } from '@/shared/throttler/throttler.guard';
import { initSnowflake, resetSnowflake } from '@/shared/utils/snowflake';
import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { RedisClientType } from '@redis/client';
import type { NextFunction, Request, Response } from 'express';
import fs from 'fs';
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'fs/promises';
import { ClientRequest, request as httpRequest, Server } from 'http';
import { join, resolve } from 'path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const uploadDir = resolve('.tmp-uploads-' + crypto.randomUUID());
const tempDir = join(uploadDir, 'tmp');
const filePart =
  '--test\r\nContent-Disposition: form-data; name="files"; filename="test.pdf"\r\nContent-Type: application/pdf\r\n\r\n';
const multipart = 'multipart/form-data; boundary=test';
const content = Buffer.from('test attachment');
const save = vi.fn((rows: Attachment[]) => Promise.resolve(rows));
const apps: INestApplication<Server>[] = [];
const streams: ClientRequest[] = [];

const signals = vi.hoisted(() => {
  const { EventEmitter } = process.getBuiltinModule('node:events');
  return Object.assign(new EventEmitter(), { exit: vi.fn() });
});
vi.mock('node:process', () => ({ default: signals }));

const createGate = () => {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
};

const delayNextClose = () => {
  const gate = createGate();
  const close = fs.close;
  const closing = vi
    .spyOn(fs, 'close')
    .mockImplementationOnce((fd, callback) => {
      void gate.promise.then(() => close(fd, callback));
    });
  return { closing, release: gate.release };
};

vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs/promises')>();
  return { ...actual, mkdir: vi.fn(actual.mkdir), rm: vi.fn(actual.rm) };
});

const createApp = async (
  quotaBytes?: number,
  redis: RedisClientType | null = null,
) => {
  if (quotaBytes !== undefined)
    vi.stubEnv('UPLOAD_TEMP_QUOTA_BYTES', String(quotaBytes));
  const configService = new ConfigService({
    default: defaultConfig(),
    development: {},
  });
  const config = getConfig(configService);
  const storage = new LocalAttachmentStorageService(config);
  const repository = {
    create: (data: Partial<Attachment>) =>
      Object.assign(new Attachment(), { id: '42' }, data),
    save,
  };
  const service = new AttachmentsService(
    repository as never,
    {} as never,
    storage,
    {
      getUrlPrefix: () => '/attachments/content',
    } as AttachmentSignatureService,
    {} as never,
    {} as never,
  );
  const module = await Test.createTestingModule({
    controllers: [AttachmentsController],
    providers: [
      { provide: ConfigService, useValue: configService },
      AttachmentUploadQuotaService,
      { provide: AttachmentsService, useValue: service },
    ],
  }).compile();
  const app = module.createNestApplication<INestApplication<Server>>({
    logger: false,
  });
  apps.push(app);
  app.use((req: Request, _res: Response, next: NextFunction) => {
    const id = req.header('x-user-id');
    if (id) req.user = Object.assign(new User(), { id });
    next();
  });
  const guard = new AppThrottlerGuard(
    [{ ttl: 60_000, limit: 60 }],
    new RedisThrottlerStorage(redis),
    new Reflector(),
  );
  await guard.onModuleInit();
  app.useGlobalGuards(guard);
  app.useGlobalInterceptors(
    new PostResponseInterceptor(),
    new TimeoutInterceptor(app),
  );
  usePipes(app);
  await app.listen(0, '127.0.0.1');
  return app;
};

const post = (app: INestApplication<Server>, user = '1') =>
  request(app.getHttpServer()).post('/attachments').set('x-user-id', user);
const upload = (app: INestApplication<Server>, user = '1') =>
  post(app, user).attach('files', content, 'test.pdf');

const filesUnder = async (dir: string) => {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => resolve(entry.parentPath, entry.name));
};

const openStream = async (app: INestApplication<Server>, user: string) => {
  const req = httpRequest((await app.getUrl()) + '/attachments', {
    method: 'POST',
    headers: { 'content-type': multipart, 'x-user-id': user },
  });
  req.on('error', () => undefined);
  streams.push(req);
  req.write(filePart + 'one\r\n' + filePart);
  req.write(Buffer.alloc(64 * 1024));
  return req;
};

const startStream = async (app: INestApplication<Server>, user = '1') => {
  const previous = await filesUnder(tempDir);
  const req = await openStream(app, user);
  await vi.waitFor(async () => {
    const paths = await filesUnder(tempDir);
    expect(paths).toHaveLength(previous.length + 2);
    for (const path of paths)
      expect((await stat(path)).size).toBeGreaterThan(0);
  });
  return req;
};

const expectReleased = async (app: INestApplication<Server>) => {
  expect(await readdir(tempDir)).toEqual([]);
  await upload(app).expect(200);
  expect(await readdir(tempDir)).toEqual([]);
};

describe('attachment upload admission and cleanup', () => {
  beforeEach(async () => {
    initSnowflake(0n, 0n);
    vi.stubEnv('UPLOAD_DIR', uploadDir);
    vi.stubEnv('UPLOAD_MAX_CONCURRENT_PER_USER', '1');
    vi.stubEnv('UPLOAD_TEMP_QUOTA_BYTES', '52428800');
    await mkdir(tempDir, { recursive: true });
  });

  afterEach(async () => {
    for (const stream of streams.splice(0)) stream.destroy();
    for (const app of apps.splice(0)) await app.close();
    save.mockReset();
    vi.mocked(mkdir).mockReset();
    vi.mocked(rm).mockReset();
    await rm(uploadDir, { recursive: true, force: true });
    resetSnowflake();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it.each([
    ['SIGTERM', 143],
    ['SIGINT', 130],
  ] as const)(
    'drains the active route on %s without waiting for HTTP shutdown',
    async (signal, code) => {
      const app = await createApp();
      const stream = await startStream(app);
      expect(signals.listenerCount(signal)).toBe(0);
      enableUploadShutdown(app);
      const { closing, release } = delayNextClose();
      signals.exit.mockClear();
      try {
        signals.emit(signal, signal);
        signals.emit(signal, signal);
        await vi.waitFor(() => expect(closing).toHaveBeenCalled());
        expect(signals.exit).not.toHaveBeenCalled();
      } finally {
        release();
      }
      await vi.waitFor(() =>
        expect(signals.exit).toHaveBeenCalledExactlyOnceWith(code),
      );
      expect(stream.destroyed).toBe(true);
      expect(app.getHttpServer().listening).toBe(true);
      expect(await readdir(tempDir)).toEqual([]);
      expect(signals.listenerCount('SIGTERM')).toBe(0);
      expect(signals.listenerCount('SIGINT')).toBe(0);
    },
  );

  it.each([false, true])(
    'finishes the HTTP response before exit when signalled during save (failure: %s)',
    async (fail) => {
      const app = await createApp();
      enableUploadShutdown(app);
      const order: string[] = [];
      app
        .getHttpServer()
        .prependOnceListener('request', (_request, response) => {
          response.once('finish', () => order.push('finish'));
        });
      signals.exit.mockImplementationOnce(() => order.push('exit'));
      const gate = createGate();
      save.mockImplementationOnce(async (rows) => {
        await gate.promise;
        if (fail) throw new Error('metadata write failed');
        return rows;
      });
      const pending = upload(app).then((response) => response);
      try {
        await vi.waitFor(() => expect(save).toHaveBeenCalled());
        signals.emit('SIGTERM', 'SIGTERM');
      } finally {
        gate.release();
      }
      const response = await pending;
      expect(response.status).toBe(fail ? 500 : 200);
      if (!fail) expect(response.body).toMatchObject([{ id: '42' }]);
      expect(order).toEqual(['finish', 'exit']);
      expect(await readdir(tempDir)).toEqual([]);
    },
  );

  it('accepts five concurrent single-file posts by default and rejects the sixth', async () => {
    vi.stubEnv('UPLOAD_MAX_CONCURRENT_PER_USER', undefined);
    vi.stubEnv('UPLOAD_TEMP_QUOTA_BYTES', undefined);
    const app = await createApp();
    const gate = createGate();
    const requests = Array.from({ length: 5 }, () => {
      save.mockImplementationOnce(async (rows) => {
        await gate.promise;
        return rows;
      });
      return upload(app).then((response) => response.status);
    });
    let statuses: number[];
    try {
      await vi.waitFor(async () =>
        expect(await filesUnder(uploadDir)).toHaveLength(5),
      );
      await upload(app).expect(429);
    } finally {
      gate.release();
      statuses = await Promise.all(requests);
    }
    expect(statuses).toEqual([200, 200, 200, 200, 200]);
    expect(await readdir(tempDir)).toEqual([]);
  });

  it('closes partial uploads before shutdown and preserves reservations owned by another instance', async () => {
    const first = await createApp(104_857_600);
    const other = await createApp(104_857_600);
    const live = await startStream(other, '2');
    const otherFiles = await filesUnder(tempDir);
    const partial = await startStream(first);
    const { closing, release } = delayNextClose();
    let stopped = false;
    const shutdown = first.close().then(() => {
      stopped = true;
    });
    try {
      await vi.waitFor(() => expect(partial.destroyed).toBe(true));
      await vi.waitFor(() => expect(closing).toHaveBeenCalled());
      await upload(other, '3').expect(503);
      expect(stopped).toBe(false);
    } finally {
      release();
      partial.destroy();
      await shutdown;
    }
    expect((await filesUnder(tempDir)).toSorted()).toEqual(
      otherFiles.toSorted(),
    );
    const restarted = await createApp(104_857_600);
    await upload(restarted).expect(200);
    await upload(restarted, '2').expect(429);
    live.destroy();
    await vi.waitFor(async () => expect(await readdir(tempDir)).toEqual([]));
  });

  it('stops admission and waits for pending allocation and metadata persistence during shutdown', async () => {
    const app = await createApp(157_286_400);
    const saving = createGate();
    save.mockImplementationOnce(async (rows) => {
      await saving.promise;
      return rows;
    });
    const pending = upload(app).then((response) => response.status);
    const allocation = createGate();
    try {
      await vi.waitFor(() => expect(save).toHaveBeenCalled());
      const started = createGate();
      vi.mocked(mkdir).mockImplementationOnce(async (path, options) => {
        started.release();
        await allocation.promise;
        return fs.promises.mkdir(path, options);
      });
      const partial = await openStream(app, '2');
      await started.promise;
      let stopped = false;
      const shutdown = app.close().then(() => {
        stopped = true;
      });
      await vi.waitFor(() => expect(partial.destroyed).toBe(true));
      await upload(app, '3').expect(503);
      expect(stopped).toBe(false);
      saving.release();
      expect(await pending).toBe(200);
      expect(stopped).toBe(false);
      allocation.release();
      await shutdown;
    } finally {
      saving.release();
      allocation.release();
    }
    expect(await readdir(tempDir)).toEqual([]);
    expect(await filesUnder(uploadDir)).toHaveLength(1);
  });

  it('limits overlapping chunked uploads by authenticated user across app instances without Redis', async () => {
    const first = await createApp(104_857_600);
    const second = await createApp(104_857_600);
    const stream = await startStream(first);
    await upload(second).expect(429);
    await upload(second, '2').expect(200);
    expect(await filesUnder(tempDir)).toHaveLength(2);
    stream.destroy();
    await vi.waitFor(async () => expect(await readdir(tempDir)).toEqual([]));
    await expectReleased(second);
    const saved = await filesUnder(uploadDir);
    expect(saved).toHaveLength(2);
    for (const path of saved) expect(await readFile(path)).toEqual(content);
  });

  it('keeps both limits when the global throttle command fails and releases the last slot after abort', async () => {
    const redis = {
      pTTL: () => Promise.reject(new Error('redis unavailable')),
    } as unknown as RedisClientType;
    const app = await createApp(52_428_800, redis);
    const stream = await startStream(app);
    await upload(app, '2').expect(503);
    await upload(app).expect(429);
    stream.destroy();
    await vi.waitFor(async () => expect(await readdir(tempDir)).toEqual([]));
    await expectReleased(app);
  });

  it('charges existing temporary data and rolls back a rejected reservation', async () => {
    const app = await createApp(52_428_801);
    const legacy = join(tempDir, 'old-upload');
    await writeFile(legacy, 'ab');
    await upload(app).expect(503);
    expect(await readdir(tempDir)).toEqual(['old-upload']);
    await writeFile(legacy, 'a');
    await upload(app).expect(200);
    expect(await readFile(legacy, 'utf8')).toBe('a');
  });

  it('keeps a failed cleanup charged while freeing the user limit', async () => {
    const app = await createApp();
    vi.mocked(rm).mockRejectedValueOnce(
      Object.assign(new Error('cleanup failed'), { code: 'EACCES' }),
    );
    await post(app).attach('files', content, 'invalid.txt').expect(400);
    expect(await filesUnder(tempDir)).toHaveLength(1);
    await upload(app).expect(503);
    expect(await filesUnder(tempDir)).toHaveLength(1);
  });

  it.each(['disconnect', 'timeout'])(
    'waits for the last writer on %s during a chunked upload',
    async (reason) => {
      const app = await createApp();
      if (reason === 'timeout')
        app.get(ConfigService).set('default.server.timeout', 0.5);
      const stream = await startStream(app);
      const { closing, release } = delayNextClose();
      try {
        if (reason === 'timeout') {
          const status = await new Promise<number | undefined>(
            (resolve, reject) => {
              stream.once('response', (response) => {
                response.resume();
                resolve(response.statusCode);
              });
              stream.once('error', reject);
            },
          );
          expect(status).toBe(504);
          expect(stream.writableEnded).toBe(false);
        } else {
          stream.destroy();
        }
        await vi.waitFor(() => expect(closing).toHaveBeenCalled());
        await upload(app).expect(429);
        await upload(app, '2').expect(503);
      } finally {
        release();
      }
      await vi.waitFor(async () => expect(await readdir(tempDir)).toEqual([]));
      expect(await filesUnder(uploadDir)).toEqual([]);
      await expectReleased(app);
    },
  );

  it('skips persistence when the response times out after the body arrived but before disk close', async () => {
    const app = await createApp();
    app.get(ConfigService).set('default.server.timeout', 0.3);
    const { release } = delayNextClose();
    try {
      await upload(app).expect(504);
      await upload(app).expect(429);
      await upload(app, '2').expect(503);
    } finally {
      release();
    }
    await vi.waitFor(async () => expect(await readdir(tempDir)).toEqual([]));
    expect(await filesUnder(uploadDir)).toEqual([]);
    await expectReleased(app);
  });

  it('cleans files before responding to DTO and business validation failures', async () => {
    const app = await createApp();
    await upload(app).field('visibility', 'invalid').expect(400);
    expect(await readdir(tempDir)).toEqual([]);
    await post(app).attach('files', content, 'invalid.txt').expect(400);
    await expectReleased(app);
  });

  it('rolls back migrated files and frees capacity after attachmentRepository.save fails', async () => {
    const app = await createApp();
    const gate = createGate();
    save.mockImplementationOnce(async () => {
      await gate.promise;
      throw new Error('metadata write failed');
    });
    const pending = upload(app)
      .attach('files', content, 'two.pdf')
      .then((response) => response.status);
    try {
      await vi.waitFor(async () => {
        expect(await filesUnder(uploadDir)).toHaveLength(2);
        expect(await filesUnder(tempDir)).toHaveLength(0);
      });
      await upload(app).expect(429);
      await upload(app, '2').expect(503);
    } finally {
      gate.release();
    }
    expect(await pending).toBe(500);
    expect(await filesUnder(uploadDir)).toEqual([]);
    await expectReleased(app);
  });

  it('releases all temporary files after a malformed multipart body', async () => {
    const app = await createApp();
    await post(app)
      .set('content-type', multipart)
      .send(filePart + 'one\r\n' + filePart + 'partial')
      .expect(400);
    await expectReleased(app);
  });

  it('removes partially written data when the disk write stream fails', async () => {
    const app = await createApp();
    const create = fs.createWriteStream;
    vi.spyOn(fs, 'createWriteStream').mockImplementationOnce((path) => {
      const stream = create(path);
      stream.once('open', () => stream.destroy(new Error('write failed')));
      return stream;
    });
    await upload(app).expect(500);
    expect(await filesUnder(uploadDir)).toEqual([]);
    await expectReleased(app);
  });

  it('accepts five files including exactly 10 MiB and releases after either Multer limit', async () => {
    const app = await createApp();
    const writers = vi.spyOn(fs, 'createWriteStream');
    const five = () => {
      const req = post(app);
      for (let i = 0; i < 4; i++) req.attach('files', content, 'small.pdf');
      return req.attach('files', Buffer.alloc(10_485_760), 'large.pdf');
    };
    await five().expect(200);
    await five().attach('files', content, 'sixth.pdf').expect(400);
    await post(app)
      .attach('files', Buffer.alloc(10_485_761), 'over.pdf')
      .expect(413);
    const sizes = writers.mock.results.map((result) => {
      if (result.type !== 'return')
        throw new Error('Could not open upload file');
      return result.value.bytesWritten;
    });
    expect(Math.max(...sizes)).toBe(10_485_760);
    expect(await filesUnder(uploadDir)).toHaveLength(5);
    await expectReleased(app);
  });
});
