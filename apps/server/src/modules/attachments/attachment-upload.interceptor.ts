import {
  BadRequestException,
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  OnModuleDestroy,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { randomUUID } from 'crypto';
import type { Request, Response } from 'express';
import { diskStorage, MulterError, StorageEngine } from 'multer';
import { from, lastValueFrom, Observable } from 'rxjs';
import { Readable } from 'stream';
import { finished } from 'stream/promises';
import {
  MAX_ATTACHMENT_COUNT,
  MAX_ATTACHMENT_SIZE,
} from './constants/attachment.constants';
import { AttachmentUploadQuotaService } from './services/attachment-upload-quota.service';

interface IUpload {
  directory: string;
  writes: Promise<unknown>[];
}

const uploads = new WeakMap<Request, IUpload>();
const disk = diskStorage({
  destination: (_request, file, callback) => callback(null, file.destination),
  filename: (_request, _file, callback) => callback(null, randomUUID()),
});

// NOTE: Multer 2.5 为识别恰好等于上限的文件会多读一个字节，这个字节也不能写进预留空间。
async function* limitFileSize(source: AsyncIterable<Buffer>) {
  let size = 0;
  for await (const chunk of source) {
    size += chunk.length;
    if (size > MAX_ATTACHMENT_SIZE) throw new MulterError('LIMIT_FILE_SIZE');
    yield chunk;
  }
}

const storage: StorageEngine = {
  _handleFile(request, file, callback) {
    const upload = uploads.get(request);
    if (!upload) return callback(new Error('Missing upload reservation'));

    const limitedFile = {
      ...file,
      destination: upload.directory,
      stream: Readable.from(limitFileSize(file.stream), { objectMode: false }),
    };
    const write = new Promise<Partial<Express.Multer.File> | undefined>(
      (resolve, reject) => {
        disk._handleFile(request, limitedFile, (error: Error | null, info) => {
          if (error) reject(error);
          else resolve(info);
        });
      },
    );
    upload.writes.push(write);
    void write.then((info) => callback(null, info), callback);
  },
  _removeFile(request, file, callback) {
    disk._removeFile(request, file, callback);
  },
};

const AttachmentFilesInterceptor = FilesInterceptor(
  'files',
  MAX_ATTACHMENT_COUNT,
  { storage, limits: { fileSize: MAX_ATTACHMENT_SIZE } },
);

@Injectable()
export class AttachmentUploadInterceptor
  implements NestInterceptor, OnModuleDestroy
{
  private readonly files: NestInterceptor<unknown, unknown> =
    new AttachmentFilesInterceptor();
  private readonly active = new Map<Request, Promise<void>>();
  private shuttingDown = false;

  constructor(private readonly quota: AttachmentUploadQuotaService) {}

  onModuleDestroy(): Promise<void> {
    return this.drain();
  }

  async drain(): Promise<void> {
    this.shuttingDown = true;
    for (const request of this.active.keys()) {
      if (!request.complete) request.destroy();
    }
    await Promise.allSettled(this.active.values());
  }

  intercept(
    context: ExecutionContext,
    next: CallHandler<unknown>,
  ): Observable<unknown> {
    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    const userId = request.user?.id;
    if (!userId) throw new UnauthorizedException();

    const ensureActive = () => {
      if (
        request.readableAborted ||
        response.destroyed ||
        response.writableEnded
      ) {
        if (!request.complete) request.destroy();
        throw new BadRequestException('附件上传已中断');
      }
      if (this.shuttingDown) {
        response.setHeader('Connection', 'close');
        throw new ServiceUnavailableException('附件上传服务正在关闭');
      }
    };

    ensureActive();
    const reservation = this.quota.withReservation(
      userId,
      async (directory) => {
        ensureActive();
        const upload: IUpload = { directory, writes: [] };
        uploads.set(request, upload);
        try {
          const handler = await this.files.intercept(context, next);
          // NOTE: 请求体已收完时，等待磁盘关闭期间也可能超时，此时不能再订阅业务处理。
          ensureActive();
          return await lastValueFrom(handler);
        } finally {
          uploads.delete(request);
          // NOTE: 客户端中断时，Multer 可能在存储引擎的写入回调之前就返回。
          await Promise.allSettled(upload.writes);
        }
      },
    );
    // NOTE: Nest 在拦截器返回后才写响应。只有停机需要同时等资源释放和响应结束。
    const drained = Promise.allSettled([
      reservation,
      finished(response, { cleanup: true }),
    ]).then(() => {
      this.active.delete(request);
    });
    this.active.set(request, drained);
    return from(reservation);
  }
}
