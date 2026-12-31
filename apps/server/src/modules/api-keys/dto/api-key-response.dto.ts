import { API_KEY_SCOPE, type ApiKeyScope } from '@/common/constants/api-key';
import { ApiProperty } from '@nestjs/swagger';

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

export class CreatedApiKeyDto extends ApiKeyDto {
  @ApiProperty({ description: '明文密钥，仅在创建时返回一次' })
  apiKey: string;
}

export class ApiKeyListDto {
  @ApiProperty({ type: [ApiKeyDto] })
  list: ApiKeyDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;
}

export class ExternalProfileDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  username: string;
}
