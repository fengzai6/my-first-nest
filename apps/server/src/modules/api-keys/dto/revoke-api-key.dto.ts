import { ParseBigIntPipe } from '@/common/pipes/parse-bigint.pipe';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString } from 'class-validator';

const parseId = new ParseBigIntPipe();

export class RevokeApiKeyDto {
  @ApiPropertyOptional({
    description: '切换或回退时预期保留的另一把有效密钥 ID',
  })
  @IsOptional()
  @IsString()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? parseId.transform(value) : value,
  )
  expectedPartnerId?: string;
}
