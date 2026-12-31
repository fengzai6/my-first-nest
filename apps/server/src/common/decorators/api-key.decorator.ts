import {
  API_KEY_HEADER,
  API_KEY_SCOPE_METADATA,
  type ApiKeyScope,
} from '@/common/constants/api-key';
import { ApiKeyGuard } from '@/common/guards/api-key.guard';
import {
  applyDecorators,
  Header,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import {
  ApiForbiddenResponse,
  ApiSecurity,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Public } from './jwt-auth.decorator';

export const RequireApiKeyScope = (scope: ApiKeyScope): MethodDecorator =>
  applyDecorators(
    // NOTE: 跳过全局 JWT 时必须同时绑定 API Key 守卫，避免对外接口匿名可读。
    Public(),
    SetMetadata(API_KEY_SCOPE_METADATA, scope),
    UseGuards(ApiKeyGuard),
    Header('Cache-Control', 'no-store'),
    ApiSecurity(API_KEY_HEADER),
    ApiUnauthorizedResponse({
      description: '缺少有效的 API Key 或所属账户不可用',
    }),
    ApiForbiddenResponse({ description: 'API Key 缺少 ' + scope + ' 权限' }),
  );
