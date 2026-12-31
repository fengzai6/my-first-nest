import { API_KEY_SCOPE, type ApiKeyScope } from '@/common/constants/api-key';
import { ApiProperty, IntersectionType } from '@nestjs/swagger';

export class ApiKeyDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ enum: Object.values(API_KEY_SCOPE), isArray: true })
  scopes: ApiKeyScope[];

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  expiresAt: Date;

  @ApiProperty({ type: Date, nullable: true })
  revokedAt: Date | null;
}

export const API_KEY_STATUSES = ['active', 'expired', 'revoked'] as const;
export type ApiKeyStatus = (typeof API_KEY_STATUSES)[number];

class ApiKeyUsageDto {
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'ak_…加末四位，历史密钥为空',
  })
  keyHint: string | null;

  @ApiProperty({
    type: Date,
    nullable: true,
    description: '最近一次授权放行时间',
  })
  lastAllowedAt: Date | null;

  @ApiProperty({ description: '累计放行次数，包含放行后业务处理失败的请求' })
  allowedCount: number;
}

export class RotationPartnerDto extends ApiKeyUsageDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ description: '对方密钥的独立到期时间' })
  expiresAt: Date;

  @ApiProperty({
    enum: ['previous', 'replacement'],
    description: '对方在本次轮换中的角色，previous 为旧钥，replacement 为新钥',
  })
  role: 'previous' | 'replacement';
}

export class ManagedApiKeyDto extends IntersectionType(
  ApiKeyDto,
  ApiKeyUsageDto,
) {
  @ApiProperty({ enum: API_KEY_STATUSES, description: '已撤销优先于已过期' })
  status: ApiKeyStatus;

  @ApiProperty({
    type: String,
    nullable: true,
    description: '签发时替代的旧钥 ID，失效后仍保留',
  })
  replacesKeyId: string | null;

  @ApiProperty({
    type: RotationPartnerDto,
    nullable: true,
    description: '仅在两把密钥均有效时返回',
  })
  rotationPartner: RotationPartnerDto | null;
}

export class CreatedApiKeyDto extends ManagedApiKeyDto {
  @ApiProperty({ description: '明文密钥，仅在创建时返回一次' })
  apiKey: string;
}

export class ApiKeyListDto {
  @ApiProperty({ type: [ManagedApiKeyDto] })
  list: ManagedApiKeyDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;
}

class ApiKeyScopeDto {
  @ApiProperty({ enum: Object.values(API_KEY_SCOPE) })
  code: ApiKeyScope;

  @ApiProperty()
  label: string;

  @ApiProperty()
  description: string;

  @ApiProperty({ description: '对应 GET 接口的完整路径，包含 /api 前缀' })
  path: string;

  @ApiProperty({ description: '当前账户是否可分配该权限，调用时重新校验' })
  available: boolean;
}

export class ApiKeyScopesDto {
  @ApiProperty({
    description: '单把密钥所有对外接口共享的固定 60 秒窗口放行上限',
    example: 30,
  })
  rateLimitPerMinute: number;

  @ApiProperty({ type: [ApiKeyScopeDto] })
  scopes: ApiKeyScopeDto[];
}

export class ExternalProfileDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  username: string;
}
