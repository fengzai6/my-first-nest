import { User } from '@/modules/users/entities/user.entity';
import { LOG_CATEGORY } from '@/shared/log/constants/log.constants';
import { LoggerService } from '@/shared/log/logger.service';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash, randomBytes } from 'node:crypto';
import {
  type FindOptionsWhere,
  In,
  IsNull,
  LessThanOrEqual,
  MoreThan,
  Not,
  Raw,
  Repository,
} from 'typeorm';
import { ApiKeyAccessService } from './api-key-access.service';
import type {
  ApiKeyDto,
  ApiKeyListDto,
  ApiKeyScopesDto,
  ApiKeyStatus,
  CreatedApiKeyDto,
  ExternalProfileDto,
  ManagedApiKeyDto,
} from './dto/api-key-response.dto';
import type {
  CreateApiKeyDto,
  RotateApiKeyDto,
} from './dto/create-api-key.dto';
import type { FindApiKeysDto } from './dto/find-api-keys.dto';
import { ApiKey } from './entities/api-key.entity';

export interface IApiKeyPrincipal {
  key: ApiKeyDto;
  profile: ExternalProfileDto;
}

const hashApiKey = (apiKey: string) =>
  createHash('sha256').update(apiKey).digest('hex');

const toMetadata = (key: ApiKey) =>
  ({
    id: key.id,
    name: key.name,
    scopes: key.scopes,
    createdAt: key.createdAt,
    expiresAt: key.expiresAt,
    revokedAt: key.revokedAt,
  }) satisfies ApiKeyDto;

const toUsage = (key: ApiKey) => ({
  keyHint: key.keyHint,
  lastAllowedAt: key.lastAllowedAt,
  allowedCount: key.allowedCount,
});

const getStatus = (key: ApiKey, now: Date): ApiKeyStatus => {
  if (key.revokedAt) return 'revoked';
  return key.expiresAt <= now ? 'expired' : 'active';
};

const toManagedKey = (key: ApiKey, now: Date, partner?: ApiKey) => {
  const status = getStatus(key, now);
  return {
    ...toMetadata(key),
    ...toUsage(key),
    status,
    replacesKeyId: key.replacesKeyId,
    rotationPartner:
      status === 'active' && partner
        ? {
            id: partner.id,
            role: key.replacesKeyId === partner.id ? 'previous' : 'replacement',
            expiresAt: partner.expiresAt,
            ...toUsage(partner),
          }
        : null,
  } satisfies ManagedApiKeyDto;
};

const databaseNow = async (repository: Repository<ApiKey>): Promise<Date> => {
  // NOTE: 等待行锁期间密钥可能已过期，取实际判定时间而非事务开始时间。
  const [row] = await repository.query<{ now: Date }[]>(
    'SELECT clock_timestamp() AS now',
  );
  return row.now;
};

const statusFilter = (
  status: ApiKeyStatus | undefined,
  now: Date,
): FindOptionsWhere<ApiKey> => {
  switch (status) {
    case 'active':
      return { revokedAt: IsNull(), expiresAt: MoreThan(now) };
    case 'expired':
      return { revokedAt: IsNull(), expiresAt: LessThanOrEqual(now) };
    case 'revoked':
      return { revokedAt: Not(IsNull()) };
    default:
      return {};
  }
};

const findActivePartners = async (
  repository: Repository<ApiKey>,
  ownerId: string,
  keys: ApiKey[],
  now: Date,
): Promise<ApiKey[]> => {
  const active = keys.filter((key) => getStatus(key, now) === 'active');
  if (!active.length) return [];

  const where = { ownerId, ...statusFilter('active', now) };
  const previousIds = active
    .map((key) => key.replacesKeyId)
    .filter((id) => id !== null);
  return repository.findBy([
    { ...where, id: In(previousIds) },
    { ...where, replacesKeyId: In(active.map((key) => key.id)) },
  ]);
};

const activeOwnerId = (user: User) => {
  if (!user?.isActive || user.deletedAt) {
    throw new UnauthorizedException('账户不可用');
  }
  return user.id;
};

@Injectable()
export class ApiKeysService {
  constructor(
    @InjectRepository(ApiKey)
    private readonly repository: Repository<ApiKey>,
    private readonly access: ApiKeyAccessService,
    private readonly logger: LoggerService,
  ) {}

  describeScopes(user: User): Promise<ApiKeyScopesDto> {
    return this.access.describeScopes(activeOwnerId(user));
  }

  async create(dto: CreateApiKeyDto, user: User): Promise<CreatedApiKeyDto> {
    const ownerId = activeOwnerId(user);
    const created = await this.repository.manager.transaction(
      'READ COMMITTED',
      (manager) => this.issue(manager.getRepository(ApiKey), ownerId, dto),
    );
    this.logLifecycle('API key created', ownerId, created.id, null);
    return created;
  }

  async rotate(
    id: string,
    dto: RotateApiKeyDto,
    user: User,
  ): Promise<CreatedApiKeyDto> {
    const ownerId = activeOwnerId(user);
    const created = await this.repository.manager.transaction(
      'READ COMMITTED',
      async (manager) => {
        const repository = manager.getRepository(ApiKey);
        const previous = await repository.findOne({
          where: { id, ownerId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!previous) throw new NotFoundException('API Key 不存在');
        return this.issue(
          repository,
          ownerId,
          {
            name: previous.name,
            scopes: previous.scopes,
            expiresAt: dto.expiresAt,
          },
          previous,
        );
      },
    );
    this.logLifecycle(
      'API key rotated',
      ownerId,
      created.id,
      created.replacesKeyId,
    );
    return created;
  }

  private async issue(
    repository: Repository<ApiKey>,
    ownerId: string,
    dto: CreateApiKeyDto,
    previous?: ApiKey,
  ): Promise<CreatedApiKeyDto> {
    // NOTE: JWT 认证后账户可能已停用，签发前重新核对并锁定至提交。
    const owner = await repository.manager.findOne(User, {
      select: { id: true },
      where: { id: ownerId, isActive: true },
      lock: { mode: 'pessimistic_read' },
    });
    if (!owner) throw new UnauthorizedException('账户不可用');
    // NOTE: 等锁期间可能发生撤权，获锁后在同一连接上用新的语句快照复核。
    await this.access.assertScopesAvailable(
      ownerId,
      dto.scopes,
      repository.manager,
    );
    const now = await databaseNow(repository);
    if (previous) {
      if (getStatus(previous, now) !== 'active') {
        throw new ConflictException('只有有效的 API Key 可以轮换');
      }
      // NOTE: 获锁后单独查询，才能看到并发轮换在等待期间提交的新钥。
      const partners = await findActivePartners(
        repository,
        ownerId,
        [previous],
        now,
      );
      if (partners.length)
        throw new ConflictException('该 API Key 已有有效的轮换对象');
    }

    const expiresAt = new Date(dto.expiresAt);
    if (!(expiresAt > now)) {
      throw new BadRequestException('到期时间必须晚于当前时间');
    }

    const apiKey = 'ak_' + randomBytes(32).toString('base64url');
    const key = repository.create({
      ownerId,
      name: dto.name,
      scopes: dto.scopes,
      expiresAt,
      keyHash: hashApiKey(apiKey),
      keyHint: 'ak_…' + apiKey.slice(-4),
      replacesKeyId: previous?.id ?? null,
      lastAllowedAt: null,
      allowedCount: 0,
      revokedAt: null,
    });
    const saved = await repository.save(key);
    return { ...toManagedKey(saved, now, previous), apiKey };
  }

  async findAll(
    { page = 1, pageSize = 20, search, status }: FindApiKeysDto,
    user: User,
  ): Promise<ApiKeyListDto> {
    const ownerId = activeOwnerId(user);
    const skip = (page - 1) * pageSize;
    if (!Number.isSafeInteger(skip)) {
      throw new BadRequestException('分页范围超出限制');
    }

    // NOTE: 分页、总数与跨页配对在同一快照和时间点判断，避免并发撤销造成状态矛盾。
    return this.repository.manager.transaction(
      'REPEATABLE READ',
      async (manager) => {
        const repository = manager.getRepository(ApiKey);
        const now = await databaseNow(repository);
        const where: FindOptionsWhere<ApiKey> = {
          ownerId,
          ...statusFilter(status, now),
        };
        if (search) {
          where.name = Raw(
            (column) => `strpos(lower(${column}), lower(:search)) > 0`,
            { search },
          );
        }
        const [keys, total] = await repository.findAndCount({
          where,
          order: { createdAt: 'DESC', id: 'DESC' },
          skip,
          take: pageSize,
        });
        const partners = await findActivePartners(
          repository,
          ownerId,
          keys,
          now,
        );
        const byId = new Map(partners.map((key) => [key.id, key]));
        const byPreviousId = new Map(
          partners.map((key) => [key.replacesKeyId, key]),
        );
        const list = keys.map((key) => {
          const previous = key.replacesKeyId
            ? byId.get(key.replacesKeyId)
            : undefined;
          return toManagedKey(key, now, previous ?? byPreviousId.get(key.id));
        });
        return { list, total, page, pageSize };
      },
    );
  }

  async revoke(
    id: string,
    user: User,
    expectedPartnerId?: string,
  ): Promise<void> {
    const ownerId = activeOwnerId(user);
    const targetId = BigInt(id).toString();
    const revoked = await this.repository.manager.transaction(
      'READ COMMITTED',
      async (manager) => {
        const repository = manager.getRepository(ApiKey);
        const ids =
          expectedPartnerId === undefined
            ? [targetId]
            : [targetId, expectedPartnerId];
        // NOTE: 相反方向的切换和回退必须按同一顺序锁住双方，再根据最新状态判断。
        const keys = await repository.find({
          where: { ownerId, id: In(ids) },
          select: {
            id: true,
            replacesKeyId: true,
            revokedAt: true,
            expiresAt: true,
          },
          order: { id: 'ASC' },
          lock: { mode: 'pessimistic_write' },
        });
        const target = keys.find((key) => key.id === targetId);
        if (!target) throw new NotFoundException('API Key 不存在');
        if (target.revokedAt) return;

        const now = await databaseNow(repository);
        if (expectedPartnerId !== undefined) {
          const partner = keys.find((key) => key.id !== targetId);
          if (
            !partner ||
            (target.replacesKeyId !== partner.id &&
              partner.replacesKeyId !== target.id) ||
            getStatus(target, now) !== 'active' ||
            getStatus(partner, now) !== 'active'
          ) {
            throw new ConflictException('轮换配对已失效，请刷新密钥列表后重试');
          }
        }

        await repository.update({ id: target.id, ownerId }, { revokedAt: now });
        return target;
      },
    );
    if (revoked) {
      this.logLifecycle(
        'API key revoked',
        ownerId,
        revoked.id,
        revoked.replacesKeyId,
      );
    }
  }

  private logLifecycle(
    event: string,
    userId: string,
    apiKeyId: string,
    replacesKeyId: string | null,
  ) {
    this.logger.log(event, {
      category: LOG_CATEGORY.AUTH,
      userId,
      url: null,
      context: { apiKeyId, replacesKeyId },
    });
  }

  async authenticate(
    apiKey: string | string[] | undefined,
  ): Promise<IApiKeyPrincipal> {
    if (typeof apiKey !== 'string' || !/^ak_[\w-]{43}$/.test(apiKey)) {
      throw new UnauthorizedException('缺少有效的 API Key');
    }

    const key = await this.repository
      .createQueryBuilder('apiKey')
      .innerJoin('apiKey.owner', 'owner', 'owner.isActive = true')
      .addSelect(['owner.id', 'owner.username'])
      .where({ keyHash: hashApiKey(apiKey), revokedAt: IsNull() })
      .andWhere('apiKey.expiresAt > CURRENT_TIMESTAMP')
      .getOne();

    if (!key) {
      throw new UnauthorizedException('缺少有效的 API Key');
    }

    return {
      key: toMetadata(key),
      profile: { id: key.owner.id, username: key.owner.username },
    };
  }
}
