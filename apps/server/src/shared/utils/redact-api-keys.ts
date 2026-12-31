// NOTE: 路由错误可能把整段 URL 写入异常消息和堆栈，数据库错误也可能包含摘要。
export const redactApiKeys = (value: string): string =>
  value
    .replace(/([?&](?:x[-_])?api[-_]?key=)[^&\s]*/gi, '$1[REDACTED]')
    .replace(/ak_[\w-]{43}|\b[a-f0-9]{64}\b/g, '[REDACTED]');
