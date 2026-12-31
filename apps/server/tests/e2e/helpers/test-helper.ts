import { AppModule } from '@/app.module';
import { appUse } from '@/common/use';
import { initSnowflake, resetSnowflake } from '@/shared/utils/snowflake';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Server } from 'node:http';
import request from 'supertest';
import { DataSource } from 'typeorm';
import seed from '../../../database/seeds';

export class TestHelper {
  app!: INestApplication<Server>;
  dataSource!: DataSource;
  private initialized = false;

  async init() {
    if (this.initialized) return this;

    // 确保环境变量存在
    process.env.DATABASE_URL =
      process.env.DATABASE_URL || 'postgresql://postgres@localhost/first-nest';
    process.env.UPLOAD_SIGNATURE_SECRET =
      process.env.UPLOAD_SIGNATURE_SECRET || 'e2e-upload-signature-secret';
    // 不设置 REDIS_URL，使用内存缓存

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(CACHE_MANAGER)
      .useFactory({
        factory: () => {
          // 创建一个简单的内存缓存，绕过 Keyv 构造函数的问题
          const store = new Map<string, unknown>();
          return {
            get: (key: string) => Promise.resolve(store.get(key)),
            set: (key: string, value: unknown) => {
              store.set(key, value);
              return Promise.resolve(value);
            },
            del: (key: string) => Promise.resolve(store.delete(key)),
            mdel: (keys: string[]) => {
              keys.forEach((k) => store.delete(k));
              return Promise.resolve(true);
            },
            wrap: async (key: string, fn: () => Promise<unknown>) => {
              if (store.has(key)) return store.get(key);
              const value = await fn();
              store.set(key, value);
              return value;
            },
            stores: [],
          };
        },
      })
      .compile();

    this.app = moduleFixture.createNestApplication<INestApplication<Server>>();
    this.app.setGlobalPrefix('api');
    appUse(this.app);

    // 初始化雪花ID
    initSnowflake(0n, 0n);
    await this.app.init();

    this.dataSource = moduleFixture.get(DataSource);
    this.initialized = true;

    return this;
  }

  async close() {
    if (!this.initialized) return;
    try {
      await this.app.close();
    } finally {
      resetSnowflake();
      this.initialized = false;
    }
  }

  getHttpServer(): Server {
    return this.app.getHttpServer();
  }

  /**
   * 清理指定表的数据（按依赖顺序）
   */
  async cleanDatabase() {
    const entities = this.dataSource.entityMetadatas;

    // 使用 TRUNCATE ... CASCADE 绕过外键约束
    const tableNames = entities.map((e) => `"${e.tableName}"`).join(', ');
    if (tableNames) {
      await this.dataSource.query(`TRUNCATE TABLE ${tableNames} CASCADE`);
    }
  }

  /**
   * 初始化种子数据（权限、角色等）
   */
  async seedDatabase() {
    await seed(this.dataSource);
  }

  /**
   * 注册用户并返回登录后的 token
   */
  async signupAndLogin(user: {
    username: string;
    email: string;
    password: string;
    nickname?: string;
    roles?: string[];
  }) {
    // 注册
    await request(this.getHttpServer())
      .post('/api/auth/signup')
      .send(user)
      .expect(200);

    // 登录
    const loginRes = await request(this.getHttpServer())
      .post('/api/auth/login')
      .send({ username: user.username, password: user.password })
      .expect(200);

    return {
      accessToken: loginRes.body.accessToken as string,
      refreshToken: this.extractRefreshToken(loginRes),
    };
  }

  /**
   * 从 Set-Cookie 中提取 refreshToken
   */
  private extractRefreshToken(res: request.Response): string {
    const cookies = res.headers['set-cookie'] as unknown as
      | string[]
      | undefined;
    if (!cookies) return '';

    const rtCookie = cookies.find((c) => c.startsWith('refreshToken='));
    if (!rtCookie) return '';

    const match = rtCookie.match(/refreshToken=([^;]+)/);
    return match ? match[1] : '';
  }
}
