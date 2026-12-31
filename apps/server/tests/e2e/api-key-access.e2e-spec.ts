import type { ApiKeyScope } from '@/common/constants/api-key';
import { RoleCode } from '@/common/constants/roles';
import { SpecialRolesEnum } from '@/common/decorators/special-roles.decorator';
import { ApiKeyAccessService } from '@/modules/api-keys/api-key-access.service';
import { ApiKey } from '@/modules/api-keys/entities/api-key.entity';
import { RefreshTokenService } from '@/modules/auth/refresh-token.service';
import { PermissionsService } from '@/modules/permissions/permissions.service';
import { Role } from '@/modules/roles/entities/role.entity';
import { RolesService } from '@/modules/roles/roles.service';
import { User } from '@/modules/users/entities/user.entity';
import { JobRun } from '@/shared/jobs/records/entities/job-run.entity';
import { JobRecordService } from '@/shared/jobs/records/job-record.service';
import { LogQueueService } from '@/shared/log/log-queue.service';
import { useSwagger } from '@/shared/utils/swagger';
import { ForbiddenException } from '@nestjs/common';
import { SwaggerModule } from '@nestjs/swagger';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { QueryRunner } from 'typeorm';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { TestHelper } from './helpers/test-helper';

const management = '/api/account/api-keys';
const latest = '/api/external/attachment-cleanups/latest';
const profile = '/api/external/profile';
const keyInfo = '/api/external/key';
const cleanupScope = 'attachment-cleanup:read';
const unusedQuota = {
  allowedCount: 0,
  lastAllowedAt: null,
  windowCount: 0,
  windowStartedAt: null,
};

const waitForBlockedRequest = (runner: QueryRunner) =>
  vi.waitFor(
    async () => {
      const [lock] = await runner.manager.query<{ waiting: boolean }[]>(`
        SELECT EXISTS (
          SELECT 1 FROM pg_locks
          WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
        ) AS waiting
      `);
      expect(lock.waiting).toBe(true);
    },
    { timeout: 3000 },
  );

describe('API key access (e2e)', () => {
  const helper = new TestHelper();
  const http = () => request(helper.getHttpServer());
  const users = () => helper.dataSource.getRepository(User);
  const keys = () => helper.dataSource.getRepository(ApiKey);
  const jobs = () => helper.dataSource.getRepository(JobRun);
  let admin: Role;
  let owner: User;
  let other: User;
  let token: string;

  const createUser = (roles: Role[]) =>
    users().save(
      users().create({ username: randomUUID(), password: randomUUID(), roles }),
    );
  const accessToken = (user: User) =>
    helper.app.get(RefreshTokenService).generateTokens(user).accessToken;
  const expiresAt = () => new Date(Date.now() + 3_600_000).toISOString();
  const create = (scopes: ApiKeyScope[]) =>
    http().post(management).auth(token, { type: 'bearer' }).send({
      name: '外部监控',
      scopes,
      expiresAt: expiresAt(),
    });
  const issue = async (scopes: ApiKeyScope[]) => {
    const result = await create(scopes).expect(200);
    return result.body as { id: string; apiKey: string };
  };
  const read = (apiKey: string, path = latest) =>
    http().get(path).set('X-API-Key', apiKey);

  beforeAll(async () => {
    await helper.init();
    await helper.cleanDatabase();
    await helper.seedDatabase();
    admin = await helper.dataSource
      .getRepository(Role)
      .findOneByOrFail({ code: RoleCode.ADMIN });
    other = await createUser([admin]);
  });

  beforeEach(async () => {
    owner = await createUser([admin]);
    token = accessToken(owner);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await helper.close();
  });

  it('shares the last allowance across routes and resets a fixed window per key', async () => {
    const { apiKey, id } = await issue(['profile:read', 'key:read']);
    await read(apiKey, profile).expect(200);
    const first = await keys().findOneByOrFail({ id });
    expect(first).toMatchObject({ allowedCount: 1, windowCount: 1 });
    expect(first.lastAllowedAt).toBeInstanceOf(Date);
    expect(first.windowStartedAt).toEqual(first.lastAllowedAt);
    await keys().update(id, {
      allowedCount: 29,
      windowCount: 29,
      windowStartedAt: () => "NOW() - INTERVAL '30 seconds'",
    });
    const previous = await keys().findOneByOrFail({ id });

    const attempts = await Promise.all([
      read(apiKey, profile),
      read(apiKey, keyInfo),
    ]);
    expect(
      attempts.map((response) => response.status).sort((a, b) => a - b),
    ).toEqual([200, 429]);
    const rejected = attempts.find((response) => response.status === 429);
    const retry = Number(rejected?.headers['retry-after']);
    expect(Number.isInteger(retry)).toBe(true);
    expect(retry).toBeGreaterThan(0);
    expect(retry).toBeLessThanOrEqual(30);
    const full = await keys().findOneByOrFail({ id });
    expect(full).toMatchObject({
      allowedCount: 30,
      windowCount: 30,
      windowStartedAt: previous.windowStartedAt,
    });

    await read(apiKey, profile).expect(429);
    expect(await keys().findOneByOrFail({ id })).toEqual(full);
    const second = await issue(['profile:read']);
    await read(second.apiKey, profile).expect(200);

    await helper.dataSource.query(
      "UPDATE api_keys SET window_started_at = NOW() - INTERVAL '60 seconds' WHERE id = $1",
      [id],
    );
    await read(apiKey, keyInfo).expect(200);
    const reset = await keys().findOneByOrFail({ id });
    expect(reset).toMatchObject({ allowedCount: 31, windowCount: 1 });
    expect(reset.windowStartedAt).toEqual(reset.lastAllowedAt);
  });

  it('isolates the external route from JWT and internal APIs', async () => {
    const { apiKey } = await issue([cleanupScope]);
    await http().get(latest).auth(token, { type: 'bearer' }).expect(401);
    await read(apiKey, '/api/attachments/management/cleanup/latest').expect(
      401,
    );
    await read(apiKey, '/api/jobs').expect(401);
    await read(apiKey, management + '/scopes').expect(401);
    await read(apiKey, profile).expect(403);
    await read(apiKey, keyInfo).expect(403);
    await read(apiKey).expect(200, { job: null });
  });

  it('rechecks the owner permission on each request and only for the scope in use', async () => {
    const roles = helper.app.get(RolesService);
    const reader = await roles.create({
      name: '监控人员',
      code: 'cleanup-observer',
      permissions: ['attachment:read'],
    });
    await users().save({ id: owner.id, roles: [reader] });
    const { apiKey, id } = await issue([cleanupScope, 'profile:read']);
    await read(apiKey).expect(200, { job: null });
    const lastAllowed = await keys().findOneByOrFail({ id });
    const manager = await roles.create({
      name: '清理人员',
      code: 'cleanup-operator',
      permissions: ['attachment:manage'],
    });
    await http()
      .patch('/api/users/' + owner.id + '/roles')
      .auth(accessToken(other), { type: 'bearer' })
      .send({ roles: [manager.code] })
      .expect(200);
    await create([cleanupScope]).expect(403);
    await http()
      .post(management + '/' + id + '/rotate')
      .auth(token, { type: 'bearer' })
      .send({ expiresAt: expiresAt() })
      .expect(403);
    await read(apiKey).auth(accessToken(other), { type: 'bearer' }).expect(403);
    expect(await keys().findOneByOrFail({ id })).toEqual(lastAllowed);
    await read(apiKey, profile).expect(200, {
      id: owner.id,
      username: owner.username,
    });
    await users().update(owner.id, {
      specialRoles: [SpecialRolesEnum.SuperAdmin],
    });
    await read(apiKey).expect(200, { job: null });
    await users().update(owner.id, { specialRoles: [] });
    await read(apiKey).expect(403);
    expect(await keys().findOneByOrFail({ id })).toMatchObject({
      allowedCount: 3,
      windowCount: 3,
    });
  });

  it('enforces PATCH /roles/:id revocation on use, issuance and rotation while retaining unrelated grants', async () => {
    const editor = await users().findOneByOrFail({
      username: process.env.DEFAULT_ADMIN_USERNAME,
    });
    const role = await helper.app.get(RolesService).create({
      name: '资料和清理监控',
      code: 'document-cleanup-reader',
      permissions: ['attachment:read', 'document:read'],
    });
    await users().save({ id: owner.id, roles: [role] });
    const { apiKey, id } = await issue([cleanupScope, 'profile:read']);
    await read(apiKey).expect(200, { job: null });

    await http()
      .patch('/api/roles/' + role.id)
      .auth(accessToken(editor), { type: 'bearer' })
      .send({ name: '资料查阅', permissions: ['document:read'] })
      .expect(200);

    await read(apiKey).expect(403);
    await create([cleanupScope]).expect(403);
    await http()
      .post(management + '/' + id + '/rotate')
      .auth(token, { type: 'bearer' })
      .send({ expiresAt: expiresAt() })
      .expect(403);
    expect(await keys().findOneByOrFail({ id })).toMatchObject({
      allowedCount: 1,
      windowCount: 1,
    });
    const grants = await http()
      .get('/api/account/permissions')
      .auth(token, { type: 'bearer' })
      .expect(200);
    expect(grants.body).toMatchObject([{ code: 'document:read' }]);
    await read(apiKey, profile).expect(200, {
      id: owner.id,
      username: owner.username,
    });
  });

  it('uses the transaction connection for both role grants and special roles', async () => {
    const access = helper.app.get(ApiKeyAccessService);
    const runner = helper.dataSource.createQueryRunner();
    await runner.startTransaction();
    try {
      const check = () =>
        access.assertScopesAvailable(owner.id, [cleanupScope], runner.manager);
      await runner.manager
        .createQueryBuilder()
        .relation(User, 'roles')
        .of(owner.id)
        .remove(admin.id);
      await expect(check()).rejects.toThrow(ForbiddenException);
      await runner.manager.update(User, owner.id, {
        specialRoles: [SpecialRolesEnum.SuperAdmin],
      });
      await expect(check()).resolves.toBeUndefined();
    } finally {
      await runner.rollbackTransaction();
      await runner.release();
    }
  });

  it.each(['key', 'owner'])(
    'rechecks business permission after waiting on the %s lock without charging',
    async (lock) => {
      const editor = await users().findOneByOrFail({
        username: process.env.DEFAULT_ADMIN_USERNAME,
      });
      const role = await helper.app.get(RolesService).create({
        name: '清理监控',
        code: 'pending-cleanup-reader-' + lock,
        permissions: ['attachment:read'],
      });
      await users().save({ id: owner.id, roles: [role] });
      const { id, apiKey } = await issue([cleanupScope]);
      const runner = helper.dataSource.createQueryRunner();
      await runner.startTransaction();
      try {
        if (lock === 'key') {
          await runner.query(
            'SELECT id FROM api_keys WHERE id = $1 FOR UPDATE',
            [id],
          );
        } else {
          await runner.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [
            owner.id,
          ]);
        }
        const pending = read(apiKey).then((response) => response.status);
        await waitForBlockedRequest(runner);
        await http()
          .patch('/api/roles/' + role.id)
          .auth(accessToken(editor), { type: 'bearer' })
          .send({ permissions: [] })
          .expect(200);
        await runner.commitTransaction();
        expect(await pending).toBe(403);
      } finally {
        if (runner.isTransactionActive) await runner.rollbackTransaction();
        await runner.release();
      }
      expect(await keys().findBy({ ownerId: owner.id })).toMatchObject([
        { id, ...unusedQuota },
      ]);
    },
  );

  it('attributes successful, scope-denied and throttled requests, never an unknown key', async () => {
    const { apiKey, id } = await issue(['profile:read']);
    await users().update(owner.id, {
      specialRoles: [SpecialRolesEnum.SuperAdmin],
    });
    const logs = vi.spyOn(helper.app.get(LogQueueService), 'enqueue');
    await read(apiKey).expect(403);
    expect(await keys().findOneByOrFail({ id })).toMatchObject(unusedQuota);
    await read(apiKey, profile).expect(200);
    await keys().update(id, { windowCount: 30 });
    await read(apiKey, profile).expect(429);
    await http().get(profile).expect(401);
    const events = logs.mock.calls
      .map(([event]) => event)
      .filter((event) => event.category === 'HTTP');
    expect(events).toMatchObject([
      {
        userId: owner.id,
        statusCode: 403,
        context: { apiKeyId: id, apiKeyScope: cleanupScope },
      },
      {
        userId: owner.id,
        statusCode: 200,
        context: { apiKeyId: id, apiKeyScope: 'profile:read' },
      },
      {
        userId: owner.id,
        statusCode: 429,
        context: { apiKeyId: id, apiKeyScope: 'profile:read' },
      },
      { userId: null, statusCode: 401 },
    ]);
    expect(events[3].context).not.toHaveProperty('apiKeyId');
    expect(JSON.stringify(events)).not.toContain(apiKey);
  });

  it.each(['revoke', 'expire', 'disable', 'delete'])(
    'rejects a concurrent %s after authentication without charging',
    async (action) => {
      const { apiKey, id } = await issue(['profile:read']);
      const runner = helper.dataSource.createQueryRunner();
      await runner.startTransaction();
      try {
        if (action === 'revoke') {
          await runner.manager.update(ApiKey, id, { revokedAt: new Date() });
        } else if (action === 'expire') {
          await runner.manager.update(ApiKey, id, { expiresAt: new Date(0) });
        } else if (action === 'disable') {
          await runner.manager.update(User, owner.id, { isActive: false });
        } else {
          await runner.manager.softDelete(User, owner.id);
        }

        // NOTE: 让身份查询先看到提交前的状态，确认扣额已在等锁后再提交变更。
        const pending = read(apiKey, profile).then(
          (response) => response.status,
        );
        await waitForBlockedRequest(runner);
        await runner.commitTransaction();
        expect(await pending).toBe(401);
      } finally {
        if (runner.isTransactionActive) await runner.rollbackTransaction();
        await runner.release();
      }
      expect(await keys().findOneByOrFail({ id })).toMatchObject(unusedQuota);
    },
  );

  it('fails closed when permission or quota storage is unavailable', async () => {
    const { apiKey, id } = await issue([cleanupScope, 'profile:read']);
    const offline = new Error('internal database failure');
    vi.spyOn(
      helper.app.get(PermissionsService),
      'hasUserPermission',
    ).mockRejectedValueOnce(offline);
    const permissionError = await read(apiKey).expect(503);
    expect(permissionError.text).not.toContain(offline.message);
    vi.spyOn(helper.dataSource.manager, 'sql').mockRejectedValueOnce(offline);
    const quotaError = await read(apiKey, profile).expect(503);
    expect(quotaError.text).not.toContain(offline.message);
    expect(await keys().findOneByOrFail({ id })).toMatchObject(unusedQuota);
  });

  it('counts authorization even when the subsequent cleanup lookup is unavailable', async () => {
    const { apiKey, id } = await issue([cleanupScope]);
    const offline = new Error('internal job record failure');
    vi.spyOn(
      helper.app.get(JobRecordService),
      'findLatestManualStatus',
    ).mockRejectedValueOnce(offline);
    const response = await read(apiKey).expect(503);
    expect(response.text).not.toContain(offline.message);
    expect(await keys().findOneByOrFail({ id })).toMatchObject({
      allowedCount: 1,
      lastAllowedAt: expect.any(Date),
      windowCount: 1,
    });
  });

  it('shows even admins only their latest manual cleanup without operational details', async () => {
    const { apiKey } = await issue([cleanupScope]);
    const time = new Date('2026-10-01T01:00:00.000Z');
    const finishedAt = new Date('2026-10-01T01:01:00.000Z');
    const common = {
      name: 'cleanup-attachments',
      triggerType: 'manual',
      createdBy: owner.id,
      status: 'completed',
      progress: 100,
      payload: { private: true },
      result: { count: 5 },
      errorMessage: 'internal details',
      finishedAt,
    } satisfies Partial<JobRun>;
    await jobs().save(
      jobs().create([
        { ...common, id: '10', createdAt: time },
        { ...common, id: '11', createdAt: time },
        { ...common, id: '12', createdAt: finishedAt, createdBy: other.id },
        { ...common, id: '13', createdAt: finishedAt, triggerType: 'cron' },
        { ...common, id: '14', createdAt: finishedAt, name: 'export-report' },
        { ...common, id: '15', createdAt: finishedAt, deletedAt: finishedAt },
      ]),
    );
    const result = await read(apiKey)
      .auth(accessToken(other), { type: 'bearer' })
      .expect(200)
      .expect('Cache-Control', 'no-store');
    expect(result.body).toStrictEqual({
      job: {
        id: '11',
        status: 'completed',
        progress: 100,
        createdAt: time.toISOString(),
        finishedAt: finishedAt.toISOString(),
      },
    });
  });

  it('documents scope, header, rate limit and unavailable authorization in Swagger', () => {
    const setup = vi
      .spyOn(SwaggerModule, 'setup')
      .mockImplementation(() => undefined);
    useSwagger(helper.app);
    const doc = setup.mock.calls[0][2];
    if (typeof doc === 'function') throw new Error('Missing OpenAPI document');
    for (const [path, scope] of [
      [latest, cleanupScope],
      [profile, 'profile:read'],
      [keyInfo, 'key:read'],
    ]) {
      const operation = doc.paths[path]?.get;
      expect(operation?.security).toEqual([{ 'X-API-Key': [] }]);
      expect(operation).toHaveProperty('x-api-key-scope', scope);
      expect(operation?.responses['403']).toMatchObject({
        description: expect.stringContaining(scope),
      });
      expect(operation?.responses['429']).toHaveProperty('headers.Retry-After');
      expect(operation?.responses['503']).toBeDefined();
    }
  });
});
