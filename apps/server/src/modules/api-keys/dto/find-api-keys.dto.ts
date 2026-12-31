import { FindUsersDto } from '@/modules/users/dto/find-users.dto';
import { ApiPropertyOptional, PickType } from '@nestjs/swagger';
import {
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  NotContains,
} from 'class-validator';
import { API_KEY_STATUSES, type ApiKeyStatus } from './api-key-response.dto';

export class FindApiKeysDto extends PickType(FindUsersDto, [
  'page',
  'pageSize',
] as const) {
  @ApiPropertyOptional({ description: '按名称搜索，忽略大小写' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @NotContains('\0')
  search?: string;

  @ApiPropertyOptional({ enum: API_KEY_STATUSES })
  @IsOptional()
  @IsIn(API_KEY_STATUSES)
  status?: ApiKeyStatus;
}
