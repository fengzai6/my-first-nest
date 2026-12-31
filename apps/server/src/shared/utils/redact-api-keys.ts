// NOTE: 路由错误可能把整段 URL 写入异常消息和堆栈，数据库错误也可能包含摘要。
const API_KEY_PATTERN =
  /(?i:([?&](?:x[-_])?api[-_]?key=))[^&\s]*|ak_[\w-]{43}|(?<![a-fA-F0-9])[a-f0-9]{64}(?![a-fA-F0-9])/g;

// NOTE: 截断的 % 或 %X 最多吞掉两个字符。仅预查后缀，避免跳过其内部的完整匹配。
// NOTE: 若前一字节已解码为十六进制字符，优先按完整连续串判断，保留合法短串。
const TOKEN_SUFFIX =
  /(?=(k_[\w-]{43}|(?<![a-fA-F0-9])[a-f0-9]{62,63}(?![a-fA-F0-9])))/;
const ENCODED_PATTERN = new RegExp(
  API_KEY_PATTERN.source + '|' + TOKEN_SUFFIX.source,
  'g',
);

const recoverPrefix = (escape: string, suffix: string): number => {
  if (!/^%[a-fA-F0-9]{2}$/.test(escape)) return 0;
  if (suffix.startsWith('k')) return escape.endsWith('a') ? 1 : 0;

  const missing = 64 - suffix.length;
  return /^[a-f0-9]+$/.test(escape.slice(-missing)) ? missing : 0;
};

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
  for (const match of decoded.matchAll(ENCODED_PATTERN)) {
    const [token, parameter, suffix] = match;
    let start = originalOffset(match.index + (parameter?.length ?? 0));
    if (start < cursor) continue;

    if (suffix) {
      const missing = recoverPrefix(value.slice(start - 3, start), suffix);
      if (!missing) continue;
      start -= missing;
    }

    result += value.slice(cursor, start) + '[REDACTED]';
    cursor = originalOffset(match.index + (suffix ?? token).length);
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
  // NOTE: 即使解码后是短串，原文仍可能包含完整的明文摘要。
  return masked.replace(API_KEY_PATTERN, '$1[REDACTED]');
};
