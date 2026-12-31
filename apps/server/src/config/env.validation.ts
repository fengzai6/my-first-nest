import {
  DEFAULT_UPLOAD_MAX_CONCURRENT_PER_USER,
  DEFAULT_UPLOAD_TEMP_QUOTA_BYTES,
  MAX_ATTACHMENT_REQUEST_SIZE,
} from '@/modules/attachments/constants/attachment.constants';
import * as Joi from 'joi';

export const validationSchema = Joi.object({
  // Database
  DATABASE_URL: Joi.string(),
  DATABASE_HOST: Joi.string(),
  DATABASE_PORT: Joi.number().port().default(5432),
  DATABASE_USERNAME: Joi.string(),
  DATABASE_PASSWORD: Joi.string(),
  DATABASE_NAME: Joi.string(),
  DATABASE_SYNCHRONIZE: Joi.boolean().default(false),

  // Initial Admin User
  DEFAULT_ADMIN_USERNAME: Joi.string().required(),
  DEFAULT_ADMIN_PASSWORD: Joi.string().required(),

  // JWT
  JWT_SECRET: Joi.string().required(),
  JWT_ACCESS_EXPIRES_IN: Joi.number().default(3600),
  JWT_REFRESH_EXPIRES_IN: Joi.number().default(604800),

  // Server
  PORT: Joi.number().port(),

  // Swagger
  SWAGGER_OPEN: Joi.boolean().default(true),

  // Snowflake ID Generator
  WORKER_ID: Joi.number().integer().min(0).max(31).default(0),
  DATACENTER_ID: Joi.number().integer().min(0).max(31).default(0),

  // Redis (可选；未配置时缓存模块降级为内存 store)
  REDIS_URL: Joi.string().uri({ scheme: ['redis', 'rediss'] }),
  REDIS_HOST: Joi.string(),
  REDIS_PORT: Joi.number().port().default(6379),
  REDIS_PASSWORD: Joi.string().allow(''),
  REDIS_DB: Joi.number().integer().min(0).max(15).default(0),
  REDIS_DEFAULT_TTL: Joi.number().integer().min(0).default(300),
  REDIS_KEY_PREFIX: Joi.string().default('my-first-nest:'),

  // Throttler (限流)
  THROTTLER_TTL: Joi.number().integer().min(1000).default(60000),
  THROTTLER_LIMIT: Joi.number().integer().min(1).default(60),

  // Logging
  LOG_RETENTION_DAYS: Joi.number().integer().min(1).default(30),
  LOG_BATCH_SIZE: Joi.number().integer().min(1).max(500).default(50),
  LOG_FLUSH_INTERVAL_MS: Joi.number().integer().min(100).default(5000),
  SEQ_ENABLED: Joi.boolean().default(false),
  SEQ_URL: Joi.when('SEQ_ENABLED', {
    is: true,
    then: Joi.when('SEQ_API_KEY', {
      is: Joi.string().min(1).required(),
      then: Joi.string()
        .uri({ scheme: ['https'] })
        .required(),
      otherwise: Joi.string()
        .uri({ scheme: ['http', 'https'] })
        .required(),
    }),
    otherwise: Joi.when('SEQ_API_KEY', {
      is: Joi.string().min(1).required(),
      then: Joi.string()
        .uri({ scheme: ['https'] })
        .optional(),
      otherwise: Joi.string()
        .uri({ scheme: ['http', 'https'] })
        .optional(),
    }),
  }),
  SEQ_API_KEY: Joi.string().allow(''),
  SEQ_TIMEOUT_MS: Joi.number().integer().min(100).default(5000),

  // Attachment cleanup
  ATTACHMENT_CLEANUP_RETENTION_DAYS: Joi.number().integer().min(1).default(7),
  ATTACHMENT_CLEANUP_BATCH_SIZE: Joi.number()
    .integer()
    .min(1)
    .max(1000)
    .default(100),

  // Attachment
  UPLOAD_MAX_CONCURRENT_PER_USER: Joi.number()
    .integer()
    .min(1)
    .default(DEFAULT_UPLOAD_MAX_CONCURRENT_PER_USER),
  UPLOAD_TEMP_QUOTA_BYTES: Joi.number()
    .integer()
    .min(MAX_ATTACHMENT_REQUEST_SIZE)
    .default(DEFAULT_UPLOAD_TEMP_QUOTA_BYTES),
  UPLOAD_SIGNATURE_SECRET: Joi.string()
    .invalid(
      'my-first-nest-upload-signature-secret',
      'your-upload-signature-secret',
    )
    .required(),

  // Node Environment
  NODE_ENV: Joi.string()
    .valid('development', 'production', 'test')
    .default('development'),
})
  .xor('DATABASE_URL', 'DATABASE_HOST') // 使用 URL 或单独的连接参数
  .with('DATABASE_HOST', [
    'DATABASE_PORT',
    'DATABASE_USERNAME',
    'DATABASE_PASSWORD',
    'DATABASE_NAME',
  ])
  .oxor('REDIS_URL', 'REDIS_HOST'); // Redis 连接二选一，也可都不提供
