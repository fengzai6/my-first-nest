import type { User } from '@/modules/users/entities/user.entity';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash, randomBytes } from 'node:crypto';
import { IsNull, Repository } from 'typeorm';
import type {
  ApiKeyDto,
  ApiKeyListDto,
  CreatedApiKeyDto,
  ExternalProfileDto,
} from './dto/api-key-response.dto';
import type { CreateApiKeyDto } from './dto/create-api-key.dto';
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
  ) {}

  async create(dto: CreateApiKeyDto, user: User): Promise<CreatedApiKeyDto> {
    const ownerId = activeOwnerId(user);
    const expiresAt = new Date(dto.expiresAt);
    if (!(expiresAt.getTime() > Date.now())) {
      throw new BadRequestException('到期时间必须晚于当前时间');
    }

    const apiKey = 'ak_' + randomBytes(32).toString('base64url');
    const key = this.repository.create({
      ownerId,
      name: dto.name,
      scopes: dto.scopes,
      expiresAt,
      keyHash: hashApiKey(apiKey),
      revokedAt: null,
    });
    const saved = await this.repository.save(key);
    return { ...toMetadata(saved), apiKey };
  }

  async findAll(
    { page = 1, pageSize = 20 }: FindApiKeysDto,
    user: User,
  ): Promise<ApiKeyListDto> {
    const ownerId = activeOwnerId(user);
    const skip = (page - 1) * pageSize;
    if (!Number.isSafeInteger(skip)) {
      throw new BadRequestException('分页范围超出限制');
    }

    const [keys, total] = await this.repository.findAndCount({
      where: { ownerId },
      order: { createdAt: 'DESC', id: 'DESC' },
      skip,
      take: pageSize,
    });
    return { list: keys.map(toMetadata), total, page, pageSize };
  }

  async revoke(id: string, user: User): Promise<void> {
    const criteria = { id, ownerId: activeOwnerId(user) };
    // NOTE: 并发撤销只允许第一次写入时间，后续请求仍返回成功。
    const { affected } = await this.repository.update(
      { ...criteria, revokedAt: IsNull(), deletedAt: IsNull() },
      { revokedAt: new Date() },
    );
    if (!affected && !(await this.repository.existsBy(criteria))) {
      throw new NotFoundException('API Key 不存在');
    }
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
