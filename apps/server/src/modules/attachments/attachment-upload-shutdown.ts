import type { INestApplication } from '@nestjs/common';
import type { Server } from 'node:http';
import { constants } from 'node:os';
import process from 'node:process';
import { AttachmentUploadInterceptor } from './attachment-upload.interceptor';

const UPLOAD_SHUTDOWN_TIMEOUT_MS = 8_000;

export function enableUploadShutdown(app: INestApplication<Server>) {
  const uploads = app.get(AttachmentUploadInterceptor);
  const server = app.getHttpServer();
  let stopping = false;

  function detach() {
    process.off('SIGTERM', stop);
    process.off('SIGINT', stop);
    server.off('close', detach);
  }

  function stop(signal: NodeJS.Signals) {
    if (stopping) return;
    stopping = true;

    const deadline = setTimeout(exit, UPLOAD_SHUTDOWN_TIMEOUT_MS);
    function exit() {
      clearTimeout(deadline);
      detach();
      // NOTE: 容器 PID 1 或其他信号监听器可能吞掉重发的信号，直接使用标准退出码。
      process.exit(128 + constants.signals[signal]);
    }

    // NOTE: 全局关闭还会等待日志队列和长连接，进程信号只等待上传清理和响应结束。
    void uploads.drain().then(exit, exit);
  }

  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  server.once('close', detach);
}
