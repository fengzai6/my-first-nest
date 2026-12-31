import { SpecialRolesEnum } from '@/common/decorators/special-roles.decorator';
import { ApiKey } from '@/modules/api-keys/entities/api-key.entity';
import { User } from '@/modules/users/entities/user.entity';
import { LogQueueService } from '@/shared/log/log-queue.service';
import { useSwagger } from '@/shared/utils/swagger';
import { SwaggerModule } from '@nestjs/swagger';
import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { CreateApiKeys20261231100000 } from '../../database/migrations/20261231100000-create-api-keys';
import { AddApiKeyLifecycle20261231110000 } from '../../database/migrations/20261231110000-add-api-key-lifecycle';
import { TestHelper } from './helpers/test-helper';

interface ICreatedKey {
  id: string;
  name: string;
  scopes: string[];
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  apiKey: string;
}

const management = '/api/account/api-keys';
const profile = '/api/external/profile';
const currentKey = '/api/external/key';
const credentials = (username: string) => ({
  username,
  email: username + '@example.com',
  password: randomUUID(),
});

describe('API keys (e2e)', () => {
  const helper = new TestHelper();
  const http = () => request(helper.getHttpServer());
  let token: string;
  let owner: User;
  let expiresAt: string;

  beforeAll(async () => {
    await helper.init();
  });

  afterAll(async () => {
    await helper.close();
  });

  beforeEach(async () => {
    await helper.cleanDatabase();
    const user = credentials('api-owner');
    token = (await helper.signupAndLogin(user)).accessToken;
    owner = await helper.dataSource
      .getRepository(User)
      .findOneByOrFail({ username: user.username });
    expiresAt = new Date(Date.now() + 3_600_000).toISOString();
  });

  const issue = async (scopes = ['profile:read']): Promise<ICreatedKey> => {
    const response = await http()
      .post(management)
      .auth(token, { type: 'bearer' })
      .send({ name: '  reports  ', scopes, expiresAt })
      .expect(200)
      .expect('Cache-Control', 'no-store');
    return response.body as ICreatedKey;
  };

  it('documents the credentials and API key creation constraints in OpenAPI', () => {
    const setup = vi
      .spyOn(SwaggerModule, 'setup')
      .mockImplementation(() => undefined);
    try {
      useSwagger(helper.app);
      const spec = setup.mock.calls[0][2];
      if (typeof spec === 'function')
        throw new Error('Expected the generated OpenAPI document');
      expect(spec.components?.securitySchemes?.['X-API-Key']).toMatchObject({
        type: 'apiKey',
        in: 'header',
        name: 'X-API-Key',
      });
      expect(spec.paths[management]?.post?.security).toEqual([{ bearer: [] }]);
      expect(spec.paths[management + '/scopes']?.get?.security).toEqual([
        { bearer: [] },
      ]);
      const rotation = spec.paths[management + '/{id}/rotate']?.post;
      expect(rotation?.security).toEqual([{ bearer: [] }]);
      expect(rotation?.responses).toHaveProperty('409');
      const revocation = spec.paths[management + '/{id}']?.delete;
      expect(revocation?.parameters).toContainEqual(
        expect.objectContaining({
          name: 'expectedPartnerId',
          in: 'query',
          required: false,
          schema: expect.objectContaining({ type: 'string' }),
        }),
      );
      expect(revocation?.responses).toHaveProperty('409');
      expect(spec.components?.schemas?.RotationPartnerDto).toMatchObject({
        properties: { expiresAt: { type: 'string', format: 'date-time' } },
      });
      expect(spec.paths[profile]?.get?.security).toEqual([{ 'X-API-Key': [] }]);
      expect(spec.paths[currentKey]?.get?.security).toEqual([
        { 'X-API-Key': [] },
      ]);

      const dto = spec.components?.schemas?.CreateApiKeyDto;
      if (!dto || !('properties' in dto)) {
        throw new Error('Missing API key request schema');
      }
      const name = dto.properties?.name;
      expect(name).not.toHaveProperty('maxLength');
      expect(name).toMatchObject({
        description: expect.stringMatching(/首尾空白.*64.*码点/),
      });
      const expiry = dto.properties?.expiresAt;
      expect(expiry).toMatchObject({
        format: 'date-time',
        description: expect.stringMatching(/时区.*3 位/),
        pattern: expect.any(String),
      });
      if (!expiry || !('pattern' in expiry) || !expiry.pattern) {
        throw new Error('Missing expiry pattern');
      }
      const pattern = new RegExp(expiry.pattern);
      expect('2099-01-01T12:00:00Z').toMatch(pattern);
      expect('2099-01-01T12:00:00.123+08:00').toMatch(pattern);
      expect('2099-01T12:00:00Z').not.toMatch(pattern);
      expect('2099-01-01T12:00:00').not.toMatch(pattern);
      expect('2099-01-01T24:00:00Z').not.toMatch(pattern);
      expect('2099-01-01T12:00:00.1234Z').not.toMatch(pattern);
    } finally {
      setup.mockRestore();
    }
  });

  it('recreates the migrated key columns, indexes and cascading owner reference', async () => {
    const runner = helper.dataSource.createQueryRunner();
    const migration = new CreateApiKeys20261231100000();
    const lifecycle = new AddApiKeyLifecycle20261231110000();
    await runner.startTransaction();
    try {
      // NOTE: TestHelper 启动时会同步实体，需用迁移重建后再核对实际列名。
      await lifecycle.down(runner);
      await migration.down(runner);
      expect(await runner.hasTable('api_keys')).toBe(false);
      await migration.up(runner);
      const digest = createHash('sha256').update(randomUUID()).digest('hex');
      await runner.query(
        `INSERT INTO api_keys (id, owner_id, name, key_hash, scopes, expires_at)
         VALUES (1, $1, 'legacy', $2, ARRAY['profile:read'], $3)`,
        [owner.id, digest, expiresAt],
      );
      await lifecycle.up(runner);
      const legacy = await runner.manager
        .getRepository(ApiKey)
        .findOneByOrFail({ id: '1' });
      expect(legacy).toMatchObject({
        ownerId: owner.id,
        scopes: ['profile:read'],
        keyHint: null,
        replacesKeyId: null,
        allowedCount: 0,
        lastAllowedAt: null,
        windowCount: 0,
        windowStartedAt: null,
      });
      const table = await runner.getTable('api_keys');
      const entity = helper.dataSource.entityMetadatas.find(
        (item) => item.tableName === 'api_keys',
      );
      expect(
        entity?.columns.map((column) => column.databaseName).sort(),
      ).toEqual(table?.columns.map((column) => column.name).sort());
      expect(
        entity?.foreignKeys.flatMap((fk) => fk.columnNames).sort(),
      ).toEqual(table?.foreignKeys.flatMap((fk) => fk.columnNames).sort());
      expect(table?.foreignKeys).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            columnNames: ['owner_id'],
            referencedTableName: 'users',
            referencedColumnNames: ['id'],
            onDelete: 'CASCADE',
          }),
          expect.objectContaining({
            columnNames: ['replaces_key_id'],
            referencedTableName: 'api_keys',
            referencedColumnNames: ['id'],
            onDelete: 'SET NULL',
          }),
        ]),
      );
      expect(table?.findColumnByName('expires_at')).toMatchObject({
        type: 'timestamp with time zone',
        isNullable: false,
      });
      expect(table?.findColumnByName('revoked_at')).toMatchObject({
        type: 'timestamp with time zone',
        isNullable: true,
      });

      // NOTE: getTable() 读取的索引列顺序没有保证，分页索引需按实际键位核对。
      const indexes: unknown = await runner.query(`
        SELECT indisunique AS "unique", ARRAY(
          SELECT pg_get_indexdef(indexrelid, n, true)
          FROM generate_series(1, indnkeyatts) AS n ORDER BY n
        ) AS columns
        FROM pg_index
        WHERE indrelid = 'api_keys'::regclass AND indpred IS NULL
      `);
      expect(indexes).toEqual(
        expect.arrayContaining([
          { unique: true, columns: ['key_hash'] },
          { unique: false, columns: ['owner_id', 'created_at', 'id'] },
          { unique: false, columns: ['replaces_key_id'] },
        ]),
      );
      await lifecycle.down(runner);
      expect(await runner.hasColumn('api_keys', 'key_hint')).toBe(false);
      expect(
        await runner.query('SELECT key_hash FROM api_keys WHERE id = 1'),
      ).toEqual([{ key_hash: digest }]);
    } finally {
      await runner.rollbackTransaction();
      await runner.release();
    }
  });

  it('returns the secret once, stores its digest and only exposes metadata afterwards', async () => {
    const enqueue = vi.spyOn(helper.app.get(LogQueueService), 'enqueue');
    try {
      const created = await issue(['key:read']);
      const { apiKey, id, createdAt } = created;
      const metadata = {
        id,
        name: 'reports',
        scopes: ['key:read'],
        createdAt,
        expiresAt,
        revokedAt: null,
      };
      expect(apiKey).toMatch(/^ak_[\w-]{43}$/);
      const managed = {
        ...metadata,
        keyHint: 'ak_…' + apiKey.slice(-4),
        status: 'active',
        lastAllowedAt: null,
        allowedCount: 0,
        replacesKeyId: null,
        rotationPartner: null,
      };
      expect(created).toStrictEqual({ ...managed, apiKey });
      const digest = createHash('sha256').update(apiKey).digest('hex');
      const rows: unknown[] = await helper.dataSource.query(
        'SELECT * FROM api_keys WHERE id = $1',
        [id],
      );
      expect(rows[0]).toMatchObject({ owner_id: owner.id, key_hash: digest });
      expect(JSON.stringify(rows)).not.toContain(apiKey);

      const listed = await http()
        .get(management)
        .auth(token, { type: 'bearer' })
        .expect(200);
      expect(listed.body).toStrictEqual({
        list: [managed],
        total: 1,
        page: 1,
        pageSize: 20,
      });
      const info = await http()
        .get(currentKey)
        .set('X-API-Key', apiKey)
        .expect(200);
      expect(info.body).toStrictEqual(metadata);
      const rejected = await http()
        .get(profile)
        .set('X-API-Key', apiKey)
        .expect(403);
      expect(rejected.text).not.toContain(apiKey);
      const query = await http().get(currentKey).query({ apiKey }).expect(401);
      expect(query.text).not.toContain(apiKey);
      await http().get(currentKey).set('X-API-Key', digest).expect(401);
      const logs = JSON.stringify(enqueue.mock.calls);
      expect(logs).toContain(currentKey);
      expect(logs).not.toContain(apiKey);
      expect(logs).not.toContain(digest);
    } finally {
      enqueue.mockRestore();
    }
  });

  it('binds profile to the key owner and isolates both scopes from JWT and public routes', async () => {
    const { apiKey, id } = await issue();
    const other = await helper.signupAndLogin(credentials('other-reader'));
    const result = await http()
      .get(profile)
      .auth(other.accessToken, { type: 'bearer' })
      .set('X-API-Key', apiKey)
      .expect('Cache-Control', 'no-store')
      .expect(200);
    expect(result.body).toStrictEqual({
      id: owner.id,
      username: owner.username,
    });
    await http().get(currentKey).set('X-API-Key', apiKey).expect(403);
    await http().get(profile).auth(token, { type: 'bearer' }).expect(401);
    await http()
      .get(profile)
      .set('X-API-Key', 'ak_' + 'A'.repeat(43))
      .expect(401);
    await http()
      .get(profile)
      .set('X-API-Key', apiKey + ', ' + apiKey)
      .expect(401);
    await http()
      .get('/api/account/profile')
      .set('X-API-Key', apiKey)
      .expect(401);
    await http().get('/api/documents').set('X-API-Key', apiKey).expect(401);
    await http().get(management).set('X-API-Key', apiKey).expect(401);
    await http().post(management).set('X-API-Key', apiKey).expect(401);
    await http()
      .delete(management + '/' + id)
      .set('X-API-Key', apiKey)
      .expect(401);
    await http().get('/api').set('X-API-Key', 'invalid').expect(200);
  });

  it('isolates even a super admin and makes concurrent owner revocation idempotent', async () => {
    const first = await issue(['profile:read', 'key:read']);
    const second = await issue();
    expect(first.apiKey).not.toBe(second.apiKey);
    const other = await helper.signupAndLogin(credentials('other-admin'));
    await helper.dataSource
      .getRepository(User)
      .update(
        { username: 'other-admin' },
        { specialRoles: [SpecialRolesEnum.SuperAdmin] },
      );
    const list = await http()
      .get(management)
      .auth(other.accessToken, { type: 'bearer' })
      .expect(200);
    expect(list.body).toMatchObject({ list: [], total: 0 });
    const revoke = (accessToken: string) =>
      http()
        .delete(management + '/' + first.id)
        .auth(accessToken, { type: 'bearer' });
    await revoke(other.accessToken).expect(404);
    await http().get(profile).set('X-API-Key', first.apiKey).expect(200);
    await http().get(currentKey).set('X-API-Key', first.apiKey).expect(200);
    await Promise.all([revoke(token).expect(204), revoke(token).expect(204)]);
    const readRevoked = async () => {
      const response = await http()
        .get(management)
        .query({ page: 2, pageSize: 1 })
        .auth(token, { type: 'bearer' })
        .expect(200);
      expect(response.body).toMatchObject({
        total: 2,
        list: [{ id: first.id, revokedAt: expect.any(String) }],
      });
      return response.body.list[0].revokedAt as string;
    };
    const revokedAt = await readRevoked();
    await revoke(token).expect(204);
    expect(await readRevoked()).toBe(revokedAt);
    await http().get(profile).set('X-API-Key', first.apiKey).expect(401);
    await http().get(profile).set('X-API-Key', second.apiKey).expect(200);
  });

  it('denies expired keys and rechecks the active, non-deleted owner on every request', async () => {
    const { id, apiKey } = await issue();
    const read = () => http().get(profile).set('X-API-Key', apiKey);
    await read().expect(200);
    await helper.dataSource.query(
      "UPDATE api_keys SET expires_at = now() - interval '1 minute' WHERE id = $1",
      [id],
    );
    await read().expect(401);
    const active = await issue();
    const users = helper.dataSource.getRepository(User);
    await users.update(owner.id, { isActive: false });
    await http().get(profile).set('X-API-Key', active.apiKey).expect(401);
    await http().get(management).auth(token, { type: 'bearer' }).expect(401);
    await users.update(owner.id, { isActive: true });
    await http().get(profile).set('X-API-Key', active.apiKey).expect(200);
    await users.softDelete(owner.id);
    await http().get(profile).set('X-API-Key', active.apiKey).expect(401);
  });

  it('accepts 64 trimmed Unicode code points and a complete timestamp with an offset', async () => {
    const name = 'a'.repeat(61) + '😀❤️';
    const response = await http()
      .post(management)
      .auth(token, { type: 'bearer' })
      .send({
        name: '  ' + name + '  ',
        scopes: ['profile:read'],
        expiresAt: '2099-01-01T12:00:00.123+08:00',
      })
      .expect(200);
    expect(response.body).toMatchObject({
      name,
      expiresAt: '2099-01-01T04:00:00.123Z',
    });
    const stored = await helper.dataSource
      .getRepository(ApiKey)
      .findOneByOrFail({ id: response.body.id });
    expect(stored.name).toBe(name);
  });

  it.each([
    { expiresAt: '2099-01T12:00:00Z' },
    { expiresAt: '2099-01-01T24:00:00Z' },
    { expiresAt: '2099-01-01T12:00:00.1234Z' },
    { name: 'a'.repeat(63) + '❤️' },
    { name: 'client\uD800' },
    { name: 'client\uDC00' },
  ])('rejects %j with 400 and stores no key', async (invalid) => {
    await http()
      .post(management)
      .auth(token, { type: 'bearer' })
      .send({ name: 'client', scopes: ['profile:read'], expiresAt, ...invalid })
      .expect(400);
    expect(await helper.dataSource.getRepository(ApiKey).count()).toBe(0);
  });

  it('rejects invalid input and owner or credential fields before persisting anything', async () => {
    const valid = { name: 'client', scopes: ['profile:read'], expiresAt };
    for (const invalid of [
      { name: '   ' },
      { name: 'a'.repeat(65) },
      { scopes: [] },
      { scopes: ['key:read', 'key:read'] },
      { scopes: ['profile:read', 'admin'] },
      { scopes: 'profile:read' },
      { expiresAt: null },
      { expiresAt: '2000-01-01T12:00:00Z' },
      { expiresAt: '2099-02-30T12:00:00Z' },
      { expiresAt: '2099-01-01T12:60:00Z' },
      { expiresAt: '2099-01-01T12:00:60Z' },
      { expiresAt: '2099-01-01T12:00:00' },
      { ownerId: '999' },
      { keyHash: 'caller-supplied' },
    ]) {
      await http()
        .post(management)
        .auth(token, { type: 'bearer' })
        .send({ ...valid, ...invalid })
        .expect(400);
    }
    await http()
      .delete(management + '/bad-id')
      .auth(token, { type: 'bearer' })
      .expect(400);
    await http()
      .get(management)
      .query({ pageSize: 101 })
      .auth(token, { type: 'bearer' })
      .expect(400);
    const list = await http()
      .get(management)
      .auth(token, { type: 'bearer' })
      .expect(200);
    expect(list.body.total).toBe(0);
  });
});
