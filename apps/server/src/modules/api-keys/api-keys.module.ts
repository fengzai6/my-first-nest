import { PermissionsModule } from '@/modules/permissions/permissions.module';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ApiKeyAccessService } from './api-key-access.service';
import { ApiKeysController } from './api-keys.controller';
import { ApiKeysService } from './api-keys.service';
import { ApiKey } from './entities/api-key.entity';
import { ExternalController } from './external.controller';

@Module({
  imports: [TypeOrmModule.forFeature([ApiKey]), PermissionsModule],
  controllers: [ApiKeysController, ExternalController],
  providers: [ApiKeysService, ApiKeyAccessService],
  exports: [ApiKeysService, ApiKeyAccessService],
})
export class ApiKeysModule {}
