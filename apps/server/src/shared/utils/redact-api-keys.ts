// NOTE: 路由错误可能把整段 URL 写入异常消息和堆栈，数据库错误也可能包含摘要。
const API_KEY_PATTERN =
  /(?i:([?&](?:x[-_])?api[-_]?key=))[^&\s]*|ak_[\w-]{43}|(?<![a-fA-F0-9])[a-f0-9]{64}(?![a-fA-F0-9])/g;

const redactEncodedApiKeys = (value: string): string => {
  // NOTE: 只在匹配时还原 %XX，每个转义多占两个原文字符。非法转义和无关 URL 片段按原样输出。
  const escapes: number[] = [];
  const decoded = value.replace(
    /%([a-f0-9]{2})/gi,
    (_, hex: string, offset: number) => {
      escapes.push(offset - escapes.length * 2);
      return String.fromCharCode(Number.parseInt(hex, 16));
    },
  );
  let escapeIndex = 0;
  const originalOffset = (index: number) => {
    while (escapeIndex < escapes.length && escapes[escapeIndex] < index) {
      escapeIndex++;
    }
    return index + escapeIndex * 2;
  };

  let result = '';
  let cursor = 0;
  for (const match of decoded.matchAll(API_KEY_PATTERN)) {
    const parameter = match[1];
    const start = originalOffset(match.index + (parameter?.length ?? 0));
    if (start < cursor) continue;

    result += value.slice(cursor, start) + '[REDACTED]';
    cursor = originalOffset(match.index + match[0].length);
    if (parameter) {
      // NOTE: %26 和 %20 仍属于参数值，只有原文中的 & 或空白才结束遮盖。
      while (cursor < value.length && !/[&\s]/.test(value[cursor])) {
        cursor++;
      }
    }
  }
  return result + value.slice(cursor);
};

export const redactApiKeys = (value: string): string => {
  // NOTE: 混合编码的摘要后缀可能恰好是 64 位十六进制，先按完整解码结果匹配。
  const masked = value.includes('%') ? redactEncodedApiKeys(value) : value;
  // NOTE: 截断的 % 转义可能吞掉明文密钥的首字符，还需检查原文中剩余的片段。
  return masked.replace(API_KEY_PATTERN, '$1[REDACTED]');
};
