import { API_KEY_SCOPE, type ApiKeyScope } from '@/common/constants/api-key';
import {
  PermissionCode,
  type PermissionCodeType,
} from '@/common/constants/permissions';
import { SpecialRolesEnum } from '@/common/decorators/special-roles.decorator';
import { PermissionsService } from '@/modules/permissions/permissions.service';
import { User } from '@/modules/users/entities/user.entity';
import {
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import type { ApiKeyScopesDto } from './dto/api-key-response.dto';

const RATE_LIMIT_PER_MINUTE = 30;

interface IScopeDefinition {
  label: string;
  description: string;
  path: string;
  permission: PermissionCodeType | null;
}

const SCOPE_DETAILS = {
  [API_KEY_SCOPE.PROFILE_READ]: {
    label: '读取账户资料',
    description: '读取本人的用户 ID 和用户名。',
    path: '/api/external/profile',
    permission: null,
  },
  [API_KEY_SCOPE.KEY_READ]: {
    label: '读取当前密钥信息',
    description: '读取当前密钥的名称、权限、创建和到期时间等信息。',
    path: '/api/external/key',
    permission: null,
  },
  [API_KEY_SCOPE.ATTACHMENT_CLEANUP_READ]: {
    label: '读取附件清理状态',
    description:
      '读取本人最近一次手动提交的附件清理进度和状态，需要附件读取权限。',
    path: '/api/external/attachment-cleanups/latest',
    permission: PermissionCode.ATTACHMENT_READ,
  },
} satisfies Record<ApiKeyScope, IScopeDefinition>;

@Injectable()
export class ApiKeyAccessService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly permissions: PermissionsService,
  ) {}

  async describeScopes(ownerId: string): Promise<ApiKeyScopesDto> {
    const scopes = await Promise.all(
      Object.values(API_KEY_SCOPE).map(async (code) => {
        const { permission, ...details } = SCOPE_DETAILS[code];
        const available = await this.hasPermission(ownerId, permission);
        return { code, ...details, available };
      }),
    );
    return { rateLimitPerMinute: RATE_LIMIT_PER_MINUTE, scopes };
  }

  async assertScopesAvailable(
    ownerId: string,
    scopes: ApiKeyScope[],
    manager?: EntityManager,
  ): Promise<void> {
    for (const code of scopes) {
      if (!Object.hasOwn(SCOPE_DETAILS, code)) {
        throw new ForbiddenException('API Key 包含不可用的权限');
      }
      const { permission, label } = SCOPE_DETAILS[code];
      if (!(await this.hasPermission(ownerId, permission, manager))) {
        throw new ForbiddenException(`${label}需要 ${permission} 权限`);
      }
    }
  }

  async authorize(
    ownerId: string,
    keyId: string,
    scope: ApiKeyScope,
  ): Promise<number | null> {
    if (SCOPE_DETAILS[scope]?.permission === null) {
      return this.consumeQuota(this.dataSource.manager, ownerId, keyId, scope);
    }

    return this.dataSource.transaction('READ COMMITTED', async (manager) => {
      // NOTE: 等锁期间可能发生撤权。获锁后的独立查询才能读到已提交的角色变更。
      const [key] = await manager.sql<{ id: string }[]>`
        SELECT k.id FROM api_keys k JOIN users u ON u.id = k.owner_id
        WHERE k.id = ${keyId} AND k.owner_id = ${ownerId}
          AND k.revoked_at IS NULL AND k.deleted_at IS NULL
          AND u.is_active AND u.deleted_at IS NULL
        FOR NO KEY UPDATE OF k FOR SHARE OF u
      `;
      if (!key) throw new UnauthorizedException('缺少有效的 API Key');
      await this.assertScopesAvailable(ownerId, [scope], manager);
      return this.consumeQuota(manager, ownerId, keyId, scope);
    });
  }

  private async consumeQuota(
    manager: EntityManager,
    ownerId: string,
    keyId: string,
    scope: ApiKeyScope,
  ): Promise<number | null> {
    // NOTE: 先锁定有效凭据再取数据库时间，排队期间的撤销、过期和窗口切换都要生效。
    const [decision] = await manager.sql<
      { allowed: boolean; retryAfter: number | null }[]
    >`
      WITH locked AS (
        SELECT k.id, k.expires_at, k.window_count,
               k.window_started_at + INTERVAL '60 seconds' AS resets_at
        FROM api_keys k JOIN users u ON u.id = k.owner_id
        WHERE k.id = ${keyId} AND k.owner_id = ${ownerId}
          AND k.revoked_at IS NULL AND k.deleted_at IS NULL
          AND ${scope} = ANY(k.scopes) AND u.is_active AND u.deleted_at IS NULL
        FOR NO KEY UPDATE OF k FOR SHARE OF u
      ), attempt AS MATERIALIZED (
        SELECT locked.*, clock_timestamp() AS checked_at FROM locked
      ), budget AS (
        SELECT id, checked_at, resets_at,
               CASE WHEN resets_at > checked_at THEN window_count ELSE 0 END AS used
        FROM attempt WHERE expires_at > checked_at
      ), charged AS (
        UPDATE api_keys k
        SET window_started_at = CASE WHEN b.used = 0 THEN b.checked_at ELSE k.window_started_at END,
            window_count = b.used + 1,
            last_allowed_at = b.checked_at,
            allowed_count = k.allowed_count + 1
        FROM budget b
        WHERE k.id = b.id AND b.used < ${RATE_LIMIT_PER_MINUTE}
        RETURNING k.id
      )
      SELECT EXISTS (SELECT 1 FROM charged) AS allowed,
             CEIL(EXTRACT(EPOCH FROM resets_at - checked_at))::int AS "retryAfter"
      FROM budget
    `;
    if (!decision) throw new UnauthorizedException('缺少有效的 API Key');
    const { allowed, retryAfter } = decision;
    if (allowed === true) return null;
    if (
      allowed === false &&
      retryAfter !== null &&
      Number.isInteger(retryAfter) &&
      retryAfter > 0
    ) {
      return retryAfter;
    }
    throw new ServiceUnavailableException('暂时无法确认 API Key 额度');
  }

  private async hasPermission(
    ownerId: string,
    permission: PermissionCodeType | null,
    manager: EntityManager = this.dataSource.manager,
  ): Promise<boolean> {
    if (permission === null) return true;
    try {
      const owner = await manager.findOne(User, {
        select: { id: true, specialRoles: true },
        where: { id: ownerId, isActive: true },
      });
      if (!owner) throw new UnauthorizedException('账户不可用');
      if (owner.specialRoles?.includes(SpecialRolesEnum.SuperAdmin)) {
        return true;
      }
      return await this.permissions.hasUserPermission(
        ownerId,
        permission,
        manager,
      );
    } catch (cause) {
      if (cause instanceof UnauthorizedException) throw cause;
      throw new ServiceUnavailableException('暂时无法校验 API Key 权限', {
        cause,
      });
    }
  }
}
