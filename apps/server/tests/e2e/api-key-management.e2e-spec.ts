import { RoleCode } from '@/common/constants/roles';
import { SpecialRolesEnum } from '@/common/decorators/special-roles.decorator';
import { ApiKeysService } from '@/modules/api-keys/api-keys.service';
import type { CreatedApiKeyDto } from '@/modules/api-keys/dto/api-key-response.dto';
import { ApiKey } from '@/modules/api-keys/entities/api-key.entity';
import { Role } from '@/modules/roles/entities/role.entity';
import { User } from '@/modules/users/entities/user.entity';
import { LOG_CATEGORY } from '@/shared/log/constants/log.constants';
import { LogQueueService } from '@/shared/log/log-queue.service';
import { UnauthorizedException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import type { QueryRunner } from 'typeorm';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { TestHelper } from './helpers/test-helper';

const management = '/api/account/api-keys';
const cleanupScope = 'attachment-cleanup:read';
type IssuedKey = Pick<CreatedApiKeyDto, 'id' | 'apiKey' | 'keyHint'>;
const expectIssued = async (operation: request.Test) => {
  const response = await operation
    .expect(200)
    .expect('Cache-Control', 'no-store');
  return response.body as IssuedKey;
};

const credentials = (username: string) => ({
  username,
  email: username + '@example.com',
  password: randomUUID(),
});

// NOTE: 后一个请求可能被前一个排队者软阻塞，沿本事务的等待链按 PID 去重。
const waitForBlockedRequest = (runner: QueryRunner, expected = 1) =>
  vi.waitFor(
    async () => {
      const [lock] = await runner.manager.query<{ waiting: number }[]>(`
        WITH RECURSIVE wait_chain(pid) AS (
          SELECT pg_backend_pid()
          UNION
          SELECT waiter.pid FROM pg_locks waiter
          JOIN wait_chain blocker ON blocker.pid = ANY(pg_blocking_pids(waiter.pid))
          WHERE NOT waiter.granted
        )
        SELECT count(*)::int AS waiting FROM wait_chain WHERE pid <> pg_backend_pid()
      `);
      expect(lock.waiting).toBe(expected);
    },
    { timeout: 3000 },
  );

describe('API key management (e2e)', () => {
  const helper = new TestHelper();
  const http = () => request(helper.getHttpServer());
  let owner: User;
  let token: string;
  let expiresAt: string;

  beforeAll(async () => {
    await helper.init();
  });

  afterAll(async () => {
    await helper.close();
  });

  beforeEach(async () => {
    await helper.cleanDatabase();
    const user = credentials('key-manager');
    token = (await helper.signupAndLogin(user)).accessToken;
    owner = await helper.dataSource
      .getRepository(User)
      .findOneByOrFail({ username: user.username });
    expiresAt = new Date(Date.now() + 3_600_000).toISOString();
  });

  const issue = (name = 'Deploy', scopes = ['profile:read']) =>
    http()
      .post(management)
      .auth(token, { type: 'bearer' })
      .send({ name, scopes, expiresAt });
  const rotate = (id: string, body: object = { expiresAt }, bearer = token) =>
    http()
      .post(management + '/' + id + '/rotate')
      .auth(bearer, { type: 'bearer' })
      .send(body);
  const revoke = (id: string) =>
    http()
      .delete(management + '/' + id)
      .auth(token, { type: 'bearer' });
  const revokeKeeping = (id: string, expectedPartnerId: string) =>
    revoke(id).query({ expectedPartnerId });
  const list = (query: Record<string, string | number> = {}) =>
    http().get(management).auth(token, { type: 'bearer' }).query(query);
  const expire = (id: string) =>
    helper.dataSource.getRepository(ApiKey).update(id, {
      expiresAt: new Date(Date.now() - 60_000),
    });

  it('checks current grants for the catalog, issuance and rotation', async () => {
    const catalog = () =>
      http()
        .get(management + '/scopes')
        .auth(token, { type: 'bearer' })
        .expect('Cache-Control', 'no-store')
        .expect(200);
    const cleanup = {
      code: cleanupScope,
      label: expect.any(String),
      description: expect.any(String),
      path: '/api/external/attachment-cleanups/latest',
    };
    expect((await catalog()).body).toMatchObject({
      rateLimitPerMinute: 30,
      scopes: expect.arrayContaining([
        expect.objectContaining({
          code: 'profile:read',
          available: true,
          path: '/api/external/profile',
        }),
        expect.objectContaining({
          code: 'key:read',
          available: true,
          path: '/api/external/key',
        }),
        { ...cleanup, available: false },
      ]),
    });
    await issue('cleanup', ['profile:read', cleanupScope]).expect(403);
    const users = helper.dataSource.getRepository(User);
    await users.update(owner.id, {
      specialRoles: [SpecialRolesEnum.SuperAdmin],
    });
    expect((await catalog()).body.scopes).toContainEqual({
      ...cleanup,
      available: true,
    });
    const created = await expectIssued(issue('cleanup', [cleanupScope]));
    await users.update(owner.id, { specialRoles: [] });
    await rotate(created.id).expect(403);
    expect((await list()).body.total).toBe(1);
    await revoke(created.id).expect(204);
  });

  it('filters names literally and applies status before pagination, with revocation taking priority', async () => {
    const first = await expectIssued(issue('Deploy_10%'));
    await issue('Deploy 100').expect(200);
    const expired = await expectIssued(issue('Deploy_10%'));
    const revoked = await expectIssued(issue('Deploy_10%'));
    await expire(expired.id);
    await expire(revoked.id);
    await revoke(revoked.id).expect(204);
    for (const [status, key] of [
      ['active', first],
      ['expired', expired],
      ['revoked', revoked],
    ] as const) {
      const response = await list({
        search: 'PLOY_10%',
        status,
        pageSize: 1,
      }).expect(200);
      expect(response.body).toMatchObject({
        total: 1,
        list: [{ id: key.id, status, rotationPartner: null }],
      });
    }
    await list({ status: 'disabled' }).expect(400);
    await list({ search: 'bad\0name' }).expect(400);
  });

  it('admits only one concurrent rotation and displays usage for both sides across pages', async () => {
    const original = await expectIssued(issue());
    const read = (apiKey: string) =>
      http().get('/api/external/profile').set('X-API-Key', apiKey).expect(200);
    await read(original.apiKey);
    const later = new Date(Date.now() + 7_200_000).toISOString();
    const results = await Promise.all([
      rotate(original.id, { expiresAt: later }),
      rotate(original.id, { expiresAt: later }),
    ]);
    expect(results.map((res) => res.status).sort((a, b) => a - b)).toEqual([
      200, 409,
    ]);
    const success = results.find((res) => res.status === 200)!;
    expect(success.headers['cache-control']).toBe('no-store');
    const replacement = success.body as IssuedKey;
    expect(replacement.apiKey).not.toBe(original.apiKey);
    expect(replacement).toMatchObject({
      name: 'Deploy',
      scopes: ['profile:read'],
      expiresAt: later,
      replacesKeyId: original.id,
      status: 'active',
      lastAllowedAt: null,
      allowedCount: 0,
      rotationPartner: {
        id: original.id,
        role: 'previous',
        expiresAt,
        keyHint: original.keyHint,
        lastAllowedAt: expect.any(String),
        allowedCount: 1,
      },
    });
    await rotate(replacement.id).expect(409);
    await read(replacement.apiKey);
    await read(original.apiKey);
    const newest = await list({ pageSize: 1, page: 1 }).expect(200);
    const oldest = await list({ pageSize: 1, page: 2 }).expect(200);
    expect(newest.body.total).toBe(2);
    expect(newest.body.list[0].rotationPartner).toStrictEqual({
      role: 'previous',
      id: original.id,
      expiresAt,
      keyHint: original.keyHint,
      allowedCount: 2,
      lastAllowedAt: oldest.body.list[0].lastAllowedAt,
    });
    expect(oldest.body.list[0].rotationPartner).toStrictEqual({
      role: 'replacement',
      id: replacement.id,
      expiresAt: later,
      keyHint: replacement.keyHint,
      allowedCount: 1,
      lastAllowedAt: newest.body.list[0].lastAllowedAt,
    });
    await revoke(original.id).expect(204);
    await http()
      .get('/api/external/profile')
      .set('X-API-Key', original.apiKey)
      .expect(401);
    await read(replacement.apiKey);
    expect((await list()).body.list).toMatchObject([
      { id: replacement.id, replacesKeyId: original.id, rotationPartner: null },
      { id: original.id, status: 'revoked', rotationPartner: null },
    ]);
    await rotate(replacement.id).expect(200);
  });

  it('allows the surviving key to rotate again after rollback or expiration', async () => {
    const original = await expectIssued(issue());
    await helper.dataSource
      .getRepository(ApiKey)
      .update(original.id, { keyHint: null });
    await http()
      .get('/api/external/profile')
      .set('X-API-Key', original.apiKey)
      .expect(200);
    const aborted = await expectIssued(rotate(original.id));
    expect(aborted).toMatchObject({
      rotationPartner: { id: original.id, keyHint: null, allowedCount: 1 },
    });
    await revoke(aborted.id).expect(204);
    await rotate(aborted.id).expect(409);
    const expired = await expectIssued(rotate(original.id));
    await expire(expired.id);
    await rotate(expired.id).expect(409);
    const current = await expectIssued(rotate(original.id));
    await revokeKeeping(original.id, aborted.id).expect(409);
    await revokeKeeping(original.id, expired.id).expect(409);
    await revokeKeeping(expired.id, original.id).expect(409);
    expect((await list()).body.list).toMatchObject([
      { id: current.id, rotationPartner: { id: original.id } },
      { id: expired.id, rotationPartner: null },
      { id: aborted.id, rotationPartner: null },
      { id: original.id, rotationPartner: { id: current.id } },
    ]);
    await expire(original.id);
    await rotate(current.id).expect(200);
  });

  it('keeps exactly one key when two clients concurrently revoke opposite partners', async () => {
    const original = await expectIssued(issue());
    const next = await expectIssued(rotate(original.id));
    const runner = helper.dataSource.createQueryRunner();
    await runner.startTransaction();
    try {
      await runner.query(
        'SELECT id FROM api_keys WHERE owner_id = $1 ORDER BY id FOR UPDATE',
        [owner.id],
      );
      const pending = Promise.all([
        revokeKeeping(original.id, next.id),
        revokeKeeping(next.id, original.id),
      ]);
      await waitForBlockedRequest(runner, 2);
      await runner.commitTransaction();
      const [first, second] = await pending;
      expect([first.status, second.status].sort((a, b) => a - b)).toEqual([
        204, 409,
      ]);
      const [removed, kept] =
        first.status === 204 ? [original, next] : [next, original];
      expect((await list({ status: 'active' })).body).toMatchObject({
        total: 1,
        list: [{ id: kept.id, rotationPartner: null }],
      });
      await revokeKeeping(removed.id, kept.id).expect(204);
      await revokeKeeping(kept.id, removed.id).expect(409);
      await http()
        .get('/api/external/profile')
        .set('X-API-Key', kept.apiKey)
        .expect(200);
      await revoke(kept.id).expect(204);
      await revokeKeeping(removed.id, kept.id).expect(204);
    } finally {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
      await runner.release();
    }
  });

  it('rechecks the retained key after a concurrent change to its expiry', async () => {
    const original = await expectIssued(issue());
    const next = await expectIssued(rotate(original.id));
    const runner = helper.dataSource.createQueryRunner();
    await runner.startTransaction();
    try {
      await runner.manager.update(ApiKey, next.id, { expiresAt: new Date(0) });
      const pending = revokeKeeping(original.id, next.id).then(
        (response) => response.status,
      );
      await waitForBlockedRequest(runner);
      await runner.commitTransaction();
      expect(await pending).toBe(409);
      expect((await list({ status: 'active' })).body.list).toMatchObject([
        { id: original.id, rotationPartner: null },
      ]);
    } finally {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
      await runner.release();
    }
  });

  it('rejects unrelated, foreign and missing partners with the same refresh response', async () => {
    const original = await expectIssued(issue());
    const next = await expectIssued(rotate(original.id));
    const sameName = await expectIssued(issue());
    const other = await helper.signupAndLogin(credentials('another-owner'));
    const foreign = await expectIssued(
      http()
        .post(management)
        .auth(other.accessToken, { type: 'bearer' })
        .send({ name: 'Deploy', scopes: ['profile:read'], expiresAt }),
    );
    await revokeKeeping(foreign.id, next.id).expect(404);
    const missing = await revokeKeeping(original.id, '1').expect(409);
    expect(missing.body.message).toContain('刷新');
    for (const id of [sameName.id, foreign.id, original.id]) {
      const conflict = await revokeKeeping(original.id, id).expect(409);
      expect(conflict.body.message).toBe(missing.body.message);
    }
    await revokeKeeping(original.id, next.id).expect(204);
    expect((await list({ status: 'active' })).body.total).toBe(2);
  });

  it('rejects malformed partner queries instead of falling back to direct revocation', async () => {
    const key = await expectIssued(issue());
    for (const expectedPartnerId of [
      '',
      ' ',
      '-1',
      '1.0',
      '1e2',
      '9223372036854775808',
      ['1', '2'],
    ]) {
      await revoke(key.id).query({ expectedPartnerId }).expect(400);
    }
    await revoke(key.id).query({ expectedPartnerID: '2' }).expect(400);
    expect((await list()).body.list).toMatchObject([
      { id: key.id, status: 'active' },
    ]);
  });

  it('refuses issuance when the authenticated account has since been disabled', async () => {
    await helper.dataSource
      .getRepository(User)
      .update(owner.id, { isActive: false });
    const service = helper.app.get(ApiKeysService);
    await expect(
      service.create(
        { name: 'Deploy', scopes: ['profile:read'], expiresAt },
        owner,
      ),
    ).rejects.toThrow(UnauthorizedException);
    expect(await helper.dataSource.getRepository(ApiKey).count()).toBe(0);
  });

  it.each([
    ['revocation', 409],
    ['expiry', 409],
    ['account deactivation', 401],
  ] as const)(
    'rechecks %s after waiting on the source key lock',
    async (change, expected) => {
      const original = await expectIssued(issue());
      const runner = helper.dataSource.createQueryRunner();
      await runner.startTransaction();
      try {
        await runner.query('SELECT id FROM api_keys WHERE id = $1 FOR UPDATE', [
          original.id,
        ]);
        const pending = rotate(original.id).then((response) => response.status);
        await waitForBlockedRequest(runner);
        if (change === 'account deactivation') {
          await runner.manager.update(User, owner.id, { isActive: false });
        } else if (change === 'expiry') {
          await runner.manager.update(ApiKey, original.id, {
            expiresAt: new Date(0),
          });
        } else {
          await runner.manager.update(ApiKey, original.id, {
            revokedAt: new Date(),
          });
        }
        await runner.commitTransaction();
        expect(await pending).toBe(expected);
        expect(await helper.dataSource.getRepository(ApiKey).count()).toBe(1);
      } finally {
        if (runner.isTransactionActive) await runner.rollbackTransaction();
        await runner.release();
      }
    },
  );

  it.each(['create', 'rotate'])(
    'rechecks withdrawn permissions after %s waits for its lock',
    async (action) => {
      await helper.seedDatabase();
      const admin = await helper.dataSource
        .getRepository(Role)
        .findOneByOrFail({ code: RoleCode.ADMIN });
      await helper.dataSource
        .createQueryBuilder()
        .relation(User, 'roles')
        .of(owner.id)
        .add(admin.id);
      const create = () => issue('cleanup', [cleanupScope]);
      const source = action === 'rotate' ? await expectIssued(create()) : null;
      const runner = helper.dataSource.createQueryRunner();
      await runner.startTransaction();
      try {
        if (source) {
          await runner.query(
            'SELECT id FROM api_keys WHERE id = $1 FOR UPDATE',
            [source.id],
          );
        } else {
          await runner.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [
            owner.id,
          ]);
        }
        const pending = (source ? rotate(source.id) : create()).then(
          (response) => response.status,
        );
        await waitForBlockedRequest(runner);
        await runner.manager
          .createQueryBuilder()
          .relation(User, 'roles')
          .of(owner.id)
          .remove(admin.id);
        await runner.commitTransaction();
        expect(await pending).toBe(403);
        const keys = await helper.dataSource
          .getRepository(ApiKey)
          .findBy({ ownerId: owner.id });
        expect(keys).toMatchObject(
          source
            ? [{ id: source.id, allowedCount: 0, lastAllowedAt: null }]
            : [],
        );
      } finally {
        if (runner.isTransactionActive) await runner.rollbackTransaction();
        await runner.release();
      }
    },
  );

  it('restricts rotation to the active owner and accepts only a future expiry', async () => {
    const key = await expectIssued(issue());
    const other = await helper.signupAndLogin(credentials('key-neighbor'));
    await rotate(key.id, { expiresAt }, other.accessToken).expect(404);
    await rotate('000').expect(404);
    await rotate('bad-id').expect(400);
    for (const body of [
      {},
      { expiresAt, scopes: ['key:read'] },
      { expiresAt, name: 'other' },
      { expiresAt: '2000-01-01T00:00:00Z' },
    ]) {
      await rotate(key.id, body).expect(400);
    }
    expect((await list()).body.total).toBe(1);
    await helper.dataSource
      .getRepository(User)
      .update(owner.id, { isActive: false });
    await rotate(key.id).expect(401);
  });

  it('logs only committed lifecycle events with non-sensitive identifiers', async () => {
    const enqueue = vi.spyOn(helper.app.get(LogQueueService), 'enqueue');
    try {
      const original = await expectIssued(issue('private-name'));
      const replacement = await expectIssued(rotate(original.id));
      await rotate(original.id).expect(409);
      await Promise.all([
        revokeKeeping(replacement.id, original.id).expect(204),
        revokeKeeping(replacement.id, original.id).expect(204),
      ]);
      const events = enqueue.mock.calls
        .map(([event]) => event)
        .filter((event) => event.category === LOG_CATEGORY.AUTH);
      expect(
        events.map(({ message, userId, context }) => ({
          message,
          userId,
          context,
        })),
      ).toEqual([
        {
          message: 'API key created',
          userId: owner.id,
          context: { apiKeyId: original.id, replacesKeyId: null },
        },
        {
          message: 'API key rotated',
          userId: owner.id,
          context: { apiKeyId: replacement.id, replacesKeyId: original.id },
        },
        {
          message: 'API key revoked',
          userId: owner.id,
          context: { apiKeyId: replacement.id, replacesKeyId: original.id },
        },
      ]);
      const logs = JSON.stringify(events);
      expect(logs).not.toContain('private-name');
      for (const key of [original, replacement]) {
        expect(logs).not.toContain(key.apiKey);
        expect(logs).not.toContain(
          createHash('sha256').update(key.apiKey).digest('hex'),
        );
      }
    } finally {
      enqueue.mockRestore();
    }
  });
});
