import {
  AttachmentException,
  AttachmentExceptionCode,
} from '@/common/exceptions/attachment.exception';
import { getConfig } from '@/config/configuration';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Dirent } from 'fs';
import { lstat, mkdir, readdir, rm, rmdir } from 'fs/promises';
import { join, resolve } from 'path';
import { MAX_ATTACHMENT_REQUEST_SIZE } from '../constants/attachment.constants';

@Injectable()
export class AttachmentUploadQuotaService {
  private readonly logger = new Logger(AttachmentUploadQuotaService.name);
  private readonly tempDir: string;
  private readonly maxConcurrentPerUser: number;
  private readonly tempQuotaBytes: number;

  constructor(configService: ConfigService) {
    const { upload } = getConfig(configService);
    this.tempDir = resolve(upload.dir, 'tmp');
    this.maxConcurrentPerUser = upload.maxConcurrentPerUser;
    this.tempQuotaBytes = upload.tempQuotaBytes;
  }

  async withReservation<T>(
    userId: string,
    upload: (directory: string) => Promise<T>,
  ): Promise<T> {
    await mkdir(this.tempDir, { recursive: true });
    const userSlot = await this.claimSlot(
      'user-' + Buffer.from(userId).toString('hex'),
      this.maxConcurrentPerUser,
      AttachmentExceptionCode.UPLOAD_CONCURRENCY_EXCEEDED,
    );
    try {
      const directory = await this.claimSlot(
        'upload',
        await this.getSlotCount(),
        AttachmentExceptionCode.TEMP_QUOTA_EXCEEDED,
      );
      try {
        return await upload(directory);
      } finally {
        // NOTE: 目录本身就是预留凭据。清理失败时保留目录，后续请求仍会计入这份配额。
        await rm(directory, {
          recursive: true,
          force: true,
          maxRetries: 2,
        }).catch((error: unknown) =>
          this.logger.error('附件上传临时目录清理失败', error),
        );
      }
    } finally {
      await rmdir(userSlot).catch((error: unknown) =>
        this.logger.error('附件上传并发名额释放失败', error),
      );
    }
  }

  private async claimSlot(
    prefix: string,
    count: number,
    exhausted: AttachmentExceptionCode,
  ): Promise<string> {
    for (let index = 0; index < count; index++) {
      const path = join(this.tempDir, prefix + '-' + index);
      try {
        // NOTE: 共享目录的多个进程可能同时选中同一编号，只有创建成功者可以写入。
        await mkdir(path, { mode: 0o700 });
        return path;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
    throw new AttachmentException(exhausted);
  }

  private async getSlotCount(): Promise<number> {
    let bytes = this.tempQuotaBytes;
    const occupied: number[] = [];
    const entries = await readdir(this.tempDir, { withFileTypes: true });
    for (const entry of entries) {
      const size = await this.entrySize(entry);
      const slot =
        entry.isDirectory() && /^upload-(0|[1-9]\d*)$/.exec(entry.name);
      if (slot) {
        occupied.push(Number(slot[1]));
        bytes -= Math.max(0, size - MAX_ATTACHMENT_REQUEST_SIZE);
      } else {
        bytes -= size;
      }
    }

    // NOTE: 配额调低后，高编号的残留目录也要占掉一个可用名额。
    let count = Math.floor(bytes / MAX_ATTACHMENT_REQUEST_SIZE);
    for (const index of occupied.sort((a, b) => b - a)) {
      if (index >= count) count--;
    }
    return count;
  }

  private async entrySize(entry: Dirent): Promise<number> {
    const path = join(entry.parentPath, entry.name);
    try {
      if (entry.isFile()) return (await lstat(path)).size;
      if (!entry.isDirectory()) {
        throw new AttachmentException(
          AttachmentExceptionCode.TEMP_QUOTA_EXCEEDED,
        );
      }
      let size = 0;
      for (const child of await readdir(path, { withFileTypes: true })) {
        size += await this.entrySize(child);
      }
      return size;
    } catch (error) {
      // NOTE: 其他上传可能已迁移文件或清理完目录。
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
      throw error;
    }
  }
}
