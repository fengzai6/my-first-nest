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
  ApiExtension,
  ApiForbiddenResponse,
  ApiSecurity,
  ApiServiceUnavailableResponse,
  ApiTooManyRequestsResponse,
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
    ApiExtension('x-api-key-scope', scope),
    ApiUnauthorizedResponse({
      description: '缺少有效的 API Key 或所属账户不可用',
    }),
    ApiForbiddenResponse({
      description: `API Key 缺少 ${scope} 或所属账户缺少对应业务权限`,
    }),
    ApiTooManyRequestsResponse({
      description: 'API Key 的跨接口额度或系统请求频率已达上限',
      headers: {
        'Retry-After': {
          description: '重试前等待的秒数',
          schema: { type: 'integer' },
        },
      },
    }),
    ApiServiceUnavailableResponse({
      description: '授权或业务查询服务暂不可用',
    }),
  );
