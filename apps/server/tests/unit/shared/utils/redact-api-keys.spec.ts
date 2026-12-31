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

  it('masks a mixed key attached to an incomplete escape in a path', () => {
    const key = 'ak%5f' + 'Z'.repeat(43);

    expect(redactApiKeys('/%1' + key)).toBe('/%1[REDACTED]');
  });

  it('recovers one or two leading digest characters consumed by an escape', () => {
    const digest = 'ab%63' + '0'.repeat(61);

    expect(redactApiKeys('/%' + digest + '?q=%1' + digest)).toBe(
      '/%[REDACTED]?q=%1[REDACTED]',
    );
  });

  it('preserves a short decoded hex run but masks complete decoded and raw digests', () => {
    const short = '%31' + 'b'.repeat(30) + '%61' + 'c'.repeat(31);
    const raw = '31' + 'b'.repeat(62);

    expect(redactApiKeys('/' + short + '/' + short + '0/%' + raw)).toBe(
      '/' + short + '/[REDACTED]/%[REDACTED]',
    );
  });

  it('masks mixed credentials in query values and preserves unrelated escaping', () => {
    const key = 'a%6B_' + 'Q'.repeat(42) + '%2D';
    const path = '/%ZZ?q=%F' + key + '&%61piKey=%1' + key + '&keep=%2F';

    expect(redactApiKeys(path)).toBe(
      '/%ZZ?q=%F[REDACTED]&%61piKey=[REDACTED]&keep=%2F',
    );
  });

  it('preserves ordinary escapes followed by short or non-hex lookalikes', () => {
    const path = '/%1ak%5f' + 'Z'.repeat(42) + '?q=%2F' + '%61'.repeat(63);

    expect(redactApiKeys(path)).toBe(path);
    const slug = '/%2Fk_' + 'Z'.repeat(43);
    expect(redactApiKeys(slug)).toBe(slug);
  });

  it('preserves ordinary URLs byte for byte, including invalid percent sequences', () => {
    const path =
      '/%E7%8C%AB/%zz?search=a%20b+%26%3D%2F&%61piKeyId=42%&ref=AK_' +
      'Z'.repeat(43);

    expect(redactApiKeys(path)).toBe(path);
  });
});
