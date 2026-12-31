import { validationSchema } from '@/config/env.validation';
import { describe, expect, it } from 'vitest';

const baseEnv = {
  DEFAULT_ADMIN_USERNAME: 'admin',
  DEFAULT_ADMIN_PASSWORD: 'password',
  JWT_SECRET: 'secret',
  DATABASE_HOST: 'localhost',
  DATABASE_PORT: 5432,
  DATABASE_USERNAME: 'postgres',
  DATABASE_PASSWORD: 'postgres',
  DATABASE_NAME: 'test',
  UPLOAD_SIGNATURE_SECRET: 'a-strong-upload-signature-secret',
};

const validateSeqConfig = (seqUrl: string, seqApiKey: string) =>
  validationSchema.validate({
    ...baseEnv,
    SEQ_ENABLED: true,
    SEQ_URL: seqUrl,
    SEQ_API_KEY: seqApiKey,
  });

describe('SEQ validation', () => {
  it('allows an API key over HTTPS', () => {
    expect(
      validateSeqConfig('https://seq.example.com', 'secret').error,
    ).toBeUndefined();
  });

  it('rejects an API key over HTTP', () => {
    expect(
      validateSeqConfig('http://localhost:5341', 'secret').error,
    ).toBeDefined();
  });

  it('allows an HTTP URL without an API key for local development', () => {
    expect(
      validateSeqConfig('http://localhost:5341', '').error,
    ).toBeUndefined();
  });

  it('rejects an enabled Seq without a URL', () => {
    const result = validationSchema.validate({
      ...baseEnv,
      SEQ_ENABLED: true,
    });

    expect(result.error).toBeDefined();
  });
});

describe('attachment upload validation', () => {
  it.each([
    { UPLOAD_MAX_CONCURRENT_PER_USER: 0 },
    { UPLOAD_MAX_CONCURRENT_PER_USER: 1.5 },
    { UPLOAD_TEMP_QUOTA_BYTES: 52_428_799 },
    { UPLOAD_TEMP_QUOTA_BYTES: 52_428_800.5 },
  ])('rejects an unusable upload limit %j', (limits) => {
    const result = validationSchema.validate(
      { ...baseEnv, ...limits },
      { allowUnknown: true },
    );

    expect(result.error).toBeDefined();
  });

  it('allows one full request with a single concurrent upload', () => {
    const result = validationSchema.validate({
      ...baseEnv,
      UPLOAD_MAX_CONCURRENT_PER_USER: '1',
      UPLOAD_TEMP_QUOTA_BYTES: '52428800',
    });

    expect(result.error).toBeUndefined();
  });
});

describe('attachment cleanup validation', () => {
  it('rejects an attachment cleanup batch size above 1000', () => {
    const result = validationSchema.validate({
      ...baseEnv,
      ATTACHMENT_CLEANUP_BATCH_SIZE: 1001,
    });

    expect(result.error).toBeDefined();
  });

  it('uses attachment cleanup defaults', () => {
    const result = validationSchema.validate({ ...baseEnv });

    const value = result.value as Record<string, unknown>;

    expect(value.ATTACHMENT_CLEANUP_RETENTION_DAYS).toBe(7);
    expect(value.ATTACHMENT_CLEANUP_BATCH_SIZE).toBe(100);
  });
});

describe('attachment signature validation', () => {
  it('rejects a missing upload signature secret', () => {
    const envWithoutSecret = Object.fromEntries(
      Object.entries(baseEnv).filter(
        ([key]) => key !== 'UPLOAD_SIGNATURE_SECRET',
      ),
    );

    expect(validationSchema.validate(envWithoutSecret).error).toBeDefined();
  });

  it('accepts an explicit upload signature secret', () => {
    expect(validationSchema.validate({ ...baseEnv }).error).toBeUndefined();
  });

  it('rejects the known placeholder upload signature secret', () => {
    expect(
      validationSchema.validate({
        ...baseEnv,
        UPLOAD_SIGNATURE_SECRET: 'my-first-nest-upload-signature-secret',
      }).error,
    ).toBeDefined();
  });
});
