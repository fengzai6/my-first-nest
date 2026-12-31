import { Role } from '@/modules/roles/entities/role.entity';
import { TestHelper } from './helpers/test-helper';
import request from 'supertest';
import {
  describe,
  expect,
  it,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from 'vitest';

describe('Roles (e2e)', () => {
  let helper: TestHelper;
  let accessToken: string;

  // 使用 seed 中创建的 admin 用户（SuperAdmin）
  const adminUser = {
    username: process.env.DEFAULT_ADMIN_USERNAME || 'admin',
    password: process.env.DEFAULT_ADMIN_PASSWORD || 'admin1234',
  };

  beforeAll(async () => {
    helper = new TestHelper();
    await helper.init();
  });

  afterAll(async () => {
    await helper.close();
  });

  beforeEach(async () => {
    await helper.cleanDatabase();
    await helper.seedDatabase();

    const loginRes = await request(helper.getHttpServer())
      .post('/api/auth/login')
      .send(adminUser)
      .expect(200);

    accessToken = loginRes.body.accessToken;
  });

  describe('POST /api/roles', () => {
    it('should create a role', async () => {
      const createDto = {
        name: 'test-role',
        code: 'test-role',
        description: 'A test role',
        permissions: [],
      };

      const res = await request(helper.getHttpServer())
        .post('/api/roles')
        .set('Authorization', `Bearer ${accessToken}`)
        .send(createDto)
        .expect(200);

      expect(res.body).toHaveProperty('id');
      expect(res.body.name).toBe(createDto.name);
      expect(res.body.code).toBe(createDto.code);
    });

    it('should fail without auth', async () => {
      await request(helper.getHttpServer())
        .post('/api/roles')
        .send({ name: 'test', code: 'test', permissions: [] })
        .expect(401);
    });
  });

  describe('GET /api/roles', () => {
    it('should return all roles', async () => {
      const res = await request(helper.getHttpServer())
        .get('/api/roles')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);

      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body.length).toBeGreaterThanOrEqual(1);
    });
  });

  describe('GET /api/roles/:id', () => {
    let roleId: string;

    beforeEach(async () => {
      const res = await request(helper.getHttpServer())
        .get('/api/roles')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);

      roleId = res.body[0].id;
    });

    it('should return a role by id', async () => {
      const res = await request(helper.getHttpServer())
        .get(`/api/roles/${roleId}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);

      expect(res.body.id).toBe(roleId);
    });

    it('should not have id for non-existent role', async () => {
      const res = await request(helper.getHttpServer())
        .get('/api/roles/999999')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);

      expect(res.body.id).toBeUndefined();
    });
  });

  describe('PATCH /api/roles/:id', () => {
    let roleId: string;

    beforeEach(async () => {
      const res = await request(helper.getHttpServer())
        .get('/api/roles')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);

      roleId = res.body[0].id;
    });

    it('should update role', async () => {
      const res = await request(helper.getHttpServer())
        .patch(`/api/roles/${roleId}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ description: 'Updated description' })
        .expect(200);

      expect(res.body.description).toBe('Updated description');
    });

    it('serializes concurrent replacements of the same permission set', async () => {
      const http = () => request(helper.getHttpServer());
      const codes = ['attachment:read', 'document:read'];
      const created = await http()
        .post('/api/roles')
        .auth(accessToken, { type: 'bearer' })
        .send({ name: '资料监控', code: 'observer', permissions: codes })
        .expect(200);
      const path = '/api/roles/' + (created.body.id as string);
      const runner = helper.dataSource.createQueryRunner();
      await runner.startTransaction();
      try {
        // NOTE: 允许普通读取，拦住角色行锁和关联写入，确保两次 PATCH 都已排队。
        await runner.query(
          'LOCK TABLE roles, role_permissions IN EXCLUSIVE MODE',
        );
        const pending = Promise.all(
          codes.map((code) =>
            http()
              .patch(path)
              .auth(accessToken, { type: 'bearer' })
              .send({ permissions: [code] }),
          ),
        );
        await vi.waitFor(
          async () => {
            const [locks] = await runner.manager.query<{ waiting: number }[]>(`
            SELECT count(DISTINCT pid)::int AS waiting FROM pg_locks
            WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
              AND relation IN ('roles'::regclass, 'role_permissions'::regclass)
          `);
            expect(locks.waiting).toBe(2);
          },
          { timeout: 3000 },
        );
        await runner.commitTransaction();

        const responses = await pending;
        expect(responses.map((response) => response.status)).toEqual([
          200, 200,
        ]);
        const persisted = await http()
          .get(path)
          .auth(accessToken, { type: 'bearer' })
          .expect(200);
        expect(persisted.body.permissions).toHaveLength(1);
        expect(codes).toContain(persisted.body.permissions[0].code);
        for (const [index, response] of responses.entries()) {
          expect(response.body.permissions).toMatchObject([
            { code: codes[index] },
          ]);
        }
      } finally {
        if (runner.isTransactionActive) await runner.rollbackTransaction();
        await runner.release();
      }
    });

    it('keeps a concurrent permission revocation when a delayed rename is saved', async () => {
      const http = () => request(helper.getHttpServer());
      const created = await http()
        .post('/api/roles')
        .auth(accessToken, { type: 'bearer' })
        .send({
          name: '监控人员',
          code: 'observer',
          permissions: ['attachment:read', 'document:read'],
        })
        .expect(200);
      const path = '/api/roles/' + (created.body.id as string);
      const patch = (body: object) =>
        http()
          .patch(path)
          .auth(accessToken, { type: 'bearer' })
          .send(body)
          .expect(200);
      const repository = helper.dataSource.getRepository(Role);
      // NOTE: 两次 PATCH 均真实写库，刻意将撤权提交插在改名的读写之间。
      const delayed = vi
        .spyOn(repository, 'save')
        .mockImplementationOnce(async (role, options) => {
          await patch({
            permissions: ['document:read'],
            description: '仅可查阅文档',
          });
          return repository.save(role, options);
        });
      try {
        const renamed = await patch({ name: '文档读者' });
        const persisted = await http()
          .get(path)
          .auth(accessToken, { type: 'bearer' })
          .expect(200);
        const expected = {
          name: '文档读者',
          code: 'observer',
          description: '仅可查阅文档',
          permissions: [{ code: 'document:read' }],
        };
        expect(persisted.body).toMatchObject(expected);
        expect(renamed.body).toMatchObject(expected);
      } finally {
        delayed.mockRestore();
      }
    });

    it('preserves omitted fields and clears permissions only on an explicit empty list', async () => {
      const http = () => request(helper.getHttpServer());
      const created = await http()
        .post('/api/roles')
        .auth(accessToken, { type: 'bearer' })
        .send({
          name: '资料查阅',
          code: 'document-reader',
          description: '保留角色描述',
          permissions: ['document:read'],
        })
        .expect(200);
      const path = '/api/roles/' + (created.body.id as string);
      const patch = (body: object) =>
        http()
          .patch(path)
          .auth(accessToken, { type: 'bearer' })
          .send(body)
          .expect(200);
      const get = () =>
        http().get(path).auth(accessToken, { type: 'bearer' }).expect(200);

      await patch({ name: '文档读者' });
      expect((await get()).body).toMatchObject({
        name: '文档读者',
        permissions: [{ code: 'document:read' }],
      });
      await patch({ permissions: [] });
      expect((await get()).body).toMatchObject({
        name: '文档读者',
        code: 'document-reader',
        description: '保留角色描述',
        permissions: [],
      });
    });
  });

  describe('DELETE /api/roles/:id', () => {
    it('should delete a role', async () => {
      // 先创建一个角色
      const createRes = await request(helper.getHttpServer())
        .post('/api/roles')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({
          name: 'to-delete',
          code: 'to-delete',
          permissions: [],
        })
        .expect(200);

      const roleId = createRes.body.id;

      await request(helper.getHttpServer())
        .delete(`/api/roles/${roleId}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);

      // 软删除后 findOne 不返回 id
      const res = await request(helper.getHttpServer())
        .get(`/api/roles/${roleId}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);

      expect(res.body.id).toBeUndefined();
    });
  });
});
