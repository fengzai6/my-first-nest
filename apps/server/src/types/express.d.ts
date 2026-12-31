import type { IApiKeyPrincipal } from '@/modules/api-keys/api-keys.service';
import type { User } from '@/modules/users/entities/user.entity';
import type { Request as ExpressRequest } from 'express';

export type AuthRequest = ExpressRequest & {
  user?: User;
};

export type ApiKeyRequest = ExpressRequest & {
  apiKey: IApiKeyPrincipal;
};

declare module 'express' {
  interface Request {
    user?: User;
  }
}
