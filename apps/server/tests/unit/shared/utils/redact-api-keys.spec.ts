import { redactApiKeys } from '@/shared/utils/redact-api-keys';
import { describe, expect, it } from 'vitest';

describe('redactApiKeys', () => {
  it('masks fully and partly encoded keys in paths and unrelated parameters', () => {
    const encoded = '%61%6B%5f' + '%41'.repeat(43);
    const mixed = 'a%6b_%2d%5F' + 'Z'.repeat(41);
    const path = '/api/%E7%8C%AB/' + encoded + '?q=' + mixed + '&page=2';

    expect(redactApiKeys(path)).toBe(
      '/api/%E7%8C%AB/[REDACTED]?q=[REDACTED]&page=2',
    );
  });

  it('masks whole values of encoded API key parameter names up to the next raw separator', () => {
    const path =
      '/path?%61pi%4Bey=short%20value%26more&X%2dAPi%5fK%65Y=%zz&ok=a+b';

    expect(redactApiKeys(path)).toBe(
      '/path?%61pi%4Bey=[REDACTED]&X%2dAPi%5fK%65Y=[REDACTED]&ok=a+b',
    );
  });

  it('masks encoded digests and keys beside malformed escapes in an error', () => {
    const digest = '%62'.repeat(64);
    const key = 'ak%5F' + 'A'.repeat(43);
    const text = 'Cannot GET /%ZZ/%2F' + digest + '/' + key + '?q=%E0%A4%A';

    expect(redactApiKeys(text)).toBe(
      'Cannot GET /%ZZ/%2F[REDACTED]/[REDACTED]?q=%E0%A4%A',
    );
  });

  it('masks a digest between non-hex word characters in plain text', () => {
    const digest = '0123456789abcdef'.repeat(4);

    expect(redactApiKeys('hash_' + digest + 'z')).toBe('hash_[REDACTED]z');
  });

  it('preserves encoded non-hex boundaries around a masked digest', () => {
    const path = '/%zz/%7A' + '%62'.repeat(64) + '%5F?q=%';

    expect(redactApiKeys(path)).toBe('/%zz/%7A[REDACTED]%5F?q=%');
  });

  it('preserves hexadecimal runs of other lengths', () => {
    const digest = 'a'.repeat(64);
    const text = ['a'.repeat(63), 'F' + digest, digest + '0', '%62'.repeat(65)];

    expect(redactApiKeys(text.join('/'))).toBe(text.join('/'));
  });

  it('masks an entire mixed digest even when its encoded suffix looks like a raw digest', () => {
    const digest = '0%31' + 'b'.repeat(62);

    expect(redactApiKeys('/api/' + digest)).toBe('/api/[REDACTED]');
  });

  it('keeps masking raw tokens when a preceding incomplete escape consumes their first bytes', () => {
    const key = 'ak_' + 'Z'.repeat(43);
    const digest = 'a'.repeat(64);

    expect(redactApiKeys('/%1' + key + '?q=%' + digest)).toBe(
      '/%1[REDACTED]?q=%[REDACTED]',
    );
  });

  it('preserves ordinary URLs byte for byte, including invalid percent sequences', () => {
    const path =
      '/%E7%8C%AB/%zz?search=a%20b+%26%3D%2F&%61piKeyId=42%&ref=AK_' +
      'Z'.repeat(43);

    expect(redactApiKeys(path)).toBe(path);
  });
});
