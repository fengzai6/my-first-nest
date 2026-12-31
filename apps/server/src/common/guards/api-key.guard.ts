import {
  API_KEY_HEADER,
  API_KEY_SCOPE_METADATA,
  type ApiKeyScope,
} from '@/common/constants/api-key';
import { ApiKeysService } from '@/modules/api-keys/api-keys.service';
import type { ApiKeyRequest } from '@/types/express';
import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly apiKeys: ApiKeysService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const scope = this.reflector.get<ApiKeyScope | undefined>(
      API_KEY_SCOPE_METADATA,
      context.getHandler(),
    );
    if (!scope) {
      throw new ForbiddenException('此接口未声明 API Key 所需权限');
    }

    const request = context.switchToHttp().getRequest<ApiKeyRequest>();
    const principal = await this.apiKeys.authenticate(
      request.headers[API_KEY_HEADER.toLowerCase()],
    );
    if (!principal.key.scopes.includes(scope)) {
      throw new ForbiddenException(`API Key 缺少 ${scope} 权限`);
    }

    request.apiKey = principal;
    return true;
  }
}
