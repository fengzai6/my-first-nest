import { API_KEY_SCOPE, type ApiKeyScope } from '@/common/constants/api-key';
import { ApiProperty, PickType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsDateString,
  IsIn,
  IsString,
  Matches,
  NotContains,
} from 'class-validator';

const SCOPES = Object.values(API_KEY_SCOPE);
const EXPIRES_AT_PATTERN =
  /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
const EXPIRES_AT_DESCRIPTION =
  '未来的到期时间，须包含完整年月日、时分秒和时区（Z 或 ±HH:mm），秒的小数部分最多 3 位';

export class CreateApiKeyDto {
  @ApiProperty({
    description:
      '去除首尾空白后须有 1 至 64 个 Unicode 码点，禁止 NUL 和未配对的 UTF-16 代理码元',
    example: '报表服务',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  // NOTE: u 模式按码点计数，保留变体选择符，排除写入 UTF-8 时会被替换的孤立代理码元。
  @Matches(/^[^\uD800-\uDFFF]{1,64}$/u, {
    message: '名称须为 1 至 64 个有效的 Unicode 码点',
  })
  @NotContains('\0')
  name: string;

  @ApiProperty({
    enum: SCOPES,
    isArray: true,
    minItems: 1,
    maxItems: SCOPES.length,
    uniqueItems: true,
  })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(SCOPES.length)
  @ArrayUnique()
  @IsIn(SCOPES, { each: true })
  scopes: ApiKeyScope[];

  @ApiProperty({
    format: 'date-time',
    pattern: EXPIRES_AT_PATTERN.source,
    description: EXPIRES_AT_DESCRIPTION,
  })
  @IsDateString({ strict: true, strictSeparator: true })
  @Matches(EXPIRES_AT_PATTERN, { message: EXPIRES_AT_DESCRIPTION })
  expiresAt: string;
}

export class RotateApiKeyDto extends PickType(CreateApiKeyDto, [
  'expiresAt',
] as const) {}
