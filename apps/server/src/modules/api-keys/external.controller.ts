import { API_KEY_SCOPE } from '@/common/constants/api-key';
import { RequireApiKeyScope } from '@/common/decorators/api-key.decorator';
import type { ApiKeyRequest } from '@/types/express';
import { Controller, Get, Req } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiKeyDto, ExternalProfileDto } from './dto/api-key-response.dto';

@ApiTags('External - 对外只读接口')
@Controller('external')
export class ExternalController {
  @Get('profile')
  @RequireApiKeyScope(API_KEY_SCOPE.PROFILE_READ)
  @ApiOperation({ summary: '读取密钥所属账户的基本信息' })
  @ApiOkResponse({ type: ExternalProfileDto })
  getProfile(@Req() request: ApiKeyRequest) {
    return request.apiKey.profile;
  }

  @Get('key')
  @RequireApiKeyScope(API_KEY_SCOPE.KEY_READ)
  @ApiOperation({ summary: '读取当前 API Key 的元数据' })
  @ApiOkResponse({ type: ApiKeyDto })
  getKey(@Req() request: ApiKeyRequest) {
    return request.apiKey.key;
  }
}
