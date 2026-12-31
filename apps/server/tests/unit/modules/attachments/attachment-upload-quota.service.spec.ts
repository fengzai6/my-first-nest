import { AttachmentException } from '@/common/exceptions/attachment.exception';
import { AttachmentUploadQuotaService } from '@/modules/attachments/services/attachment-upload-quota.service';
import { ConfigService } from '@nestjs/config';
import { mkdir, mkdtemp, readdir, rm, truncate, writeFile } from 'fs/promises';
import { join, resolve } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('AttachmentUploadQuotaService', () => {
  let dir: string;
  let tempDir: string;

  const createService = (
    maxConcurrentPerUser: number,
    tempQuotaBytes: number,
  ) =>
    new AttachmentUploadQuotaService(
      new ConfigService({
        default: { upload: { dir, maxConcurrentPerUser, tempQuotaBytes } },
        development: {},
      }),
    );

  beforeEach(async () => {
    dir = await mkdtemp(resolve('.tmp-upload-quota-'));
    tempDir = join(dir, 'tmp');
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it.each([
    { users: ['1', '1', '1', '1'], quota: 209_715_200, rejected: 429 },
    { users: ['1', '2', '3', '4'], quota: 104_857_600, rejected: 503 },
  ])(
    'atomically admits two contenders and rejects the excess with $rejected',
    async ({ users, quota, rejected }) => {
      const results: number[] = [];
      let release!: () => void;
      const waiting = new Promise<void>((resolve) => {
        release = resolve;
      });
      const attempts = users.map((id) =>
        createService(2, quota)
          .withReservation(id, () => {
            results.push(200);
            return waiting;
          })
          .catch((error: unknown) => {
            if (!(error instanceof AttachmentException)) throw error;
            results.push(error.getStatus());
          }),
      );
      try {
        await vi.waitFor(() => expect(results).toHaveLength(4));
        expect(results.toSorted((a, b) => a - b)).toEqual([
          200,
          200,
          rejected,
          rejected,
        ]);
      } finally {
        release();
        await Promise.all(attempts);
      }
      expect(await readdir(tempDir)).toEqual([]);
    },
  );

  it('charges stale higher slots after a reduction in quota', async () => {
    await mkdir(join(tempDir, 'upload-4'), { recursive: true });
    await mkdir(join(tempDir, 'upload-1'));
    const service = createService(1, 104_857_600);
    await expect(
      service.withReservation('1', () => Promise.resolve()),
    ).rejects.toMatchObject({ status: 503 });
    expect((await readdir(tempDir)).toSorted()).toEqual([
      'upload-1',
      'upload-4',
    ]);
  });

  it('counts residual data exceeding a single reservation', async () => {
    const staleDir = join(tempDir, 'upload-0');
    await mkdir(staleDir, { recursive: true });
    const file = join(staleDir, 'orphan');
    await writeFile(file, '');
    await truncate(file, 52_428_801);
    const service = createService(1, 104_857_600);
    await expect(
      service.withReservation('1', () => Promise.resolve()),
    ).rejects.toMatchObject({ status: 503 });
    expect(await readdir(tempDir)).toEqual(['upload-0']);
  });
});
