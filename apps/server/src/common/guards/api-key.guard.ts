import {
  API_KEY_HEADER,
  API_KEY_SCOPE_METADATA,
  type ApiKeyScope,
} from '@/common/constants/api-key';
import { requestContextStorage } from '@/common/context/request-context';
import { ApiKeyAccessService } from '@/modules/api-keys/api-key-access.service';
import { ApiKeysService } from '@/modules/api-keys/api-keys.service';
import type { ApiKeyRequest } from '@/types/express';
import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Response } from 'express';

@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly apiKeys: ApiKeysService,
    private readonly access: ApiKeyAccessService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const scope = this.reflector.get<ApiKeyScope | undefined>(
      API_KEY_SCOPE_METADATA,
      context.getHandler(),
    );
    if (!scope) {
      throw new ForbiddenException('此接口未声明 API Key 所需权限');
    }

    const http = context.switchToHttp();
    const request = http.getRequest<ApiKeyRequest>();
    try {
      const principal = await this.apiKeys.authenticate(
        request.headers[API_KEY_HEADER.toLowerCase()],
      );
      const { key, profile } = principal;
      // NOTE: 守卫拒绝的请求不会进入拦截器，认证后立即为失败日志保留归属。
      const audit = requestContextStorage.getStore();
      if (audit) {
        audit.userId = profile.id;
        audit.apiKeyId = key.id;
        audit.apiKeyScope = scope;
      }
      if (!key.scopes.includes(scope)) {
        throw new ForbiddenException(`API Key 缺少 ${scope} 权限`);
      }

      const retryAfter = await this.access.authorize(profile.id, key.id, scope);
      if (retryAfter !== null) {
        http
          .getResponse<Response>()
          .setHeader('Retry-After', String(retryAfter));
        throw new HttpException(
          'API Key 请求次数超限',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      request.apiKey = principal;
      return true;
    } catch (cause) {
      if (cause instanceof HttpException) throw cause;
      throw new ServiceUnavailableException('API Key 授权服务暂不可用', {
        cause,
      });
    }
  }
}
