import { UserInfo } from '@/common/decorators/jwt-auth.decorator';
import { ParseBigIntPipe } from '@/common/pipes/parse-bigint.pipe';
import { User } from '@/modules/users/entities/user.entity';
import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { ApiKeysService } from './api-keys.service';
import {
  ApiKeyListDto,
  ApiKeyScopesDto,
  CreatedApiKeyDto,
} from './dto/api-key-response.dto';
import { CreateApiKeyDto, RotateApiKeyDto } from './dto/create-api-key.dto';
import { FindApiKeysDto } from './dto/find-api-keys.dto';
import { RevokeApiKeyDto } from './dto/revoke-api-key.dto';

@ApiTags('API Keys - 个人密钥')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: '需要有效的登录账户' })
@Controller('account/api-keys')
@UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }))
export class ApiKeysController {
  constructor(private readonly apiKeys: ApiKeysService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: '创建个人 API Key，明文仅返回一次',
    description:
      '仅可分配本人当前有权使用的 scope。到期、撤销或账户停用后请求返回 401。',
  })
  @ApiForbiddenResponse({ description: '所选 scope 当前不可分配' })
  @ApiOkResponse({ type: CreatedApiKeyDto })
  create(@Body() dto: CreateApiKeyDto, @UserInfo() user: User) {
    return this.apiKeys.create(dto, user);
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: '分页列出本人的 API Key，包含已过期和已撤销的记录' })
  @ApiOkResponse({ type: ApiKeyListDto })
  findAll(@Query() query: FindApiKeysDto, @UserInfo() user: User) {
    return this.apiKeys.findAll(query, user);
  }

  @Get('scopes')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: '查看个人可分配权限与每把密钥的限频规则',
    description:
      '签发、轮换与调用时校验当前权限。每把密钥跨接口每 60 秒最多放行 30 次，超限返回 429 和 Retry-After，无法核实额度时返回 503。',
  })
  @ApiOkResponse({ type: ApiKeyScopesDto })
  describeScopes(@UserInfo() user: User) {
    return this.apiKeys.describeScopes(user);
  }

  @Post(':id/rotate')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: '为有效密钥签发同名、同权限的新钥，明文仅返回一次',
    description:
      '两把密钥独立限频并分别到期。切换完成请撤销旧钥，回退请撤销新钥。任意一把失效后可再次轮换另一把。',
  })
  @ApiOkResponse({ type: CreatedApiKeyDto })
  @ApiForbiddenResponse({ description: '原有 scope 当前不可分配' })
  @ApiNotFoundResponse({ description: '当前账户下找不到该 API Key' })
  @ApiConflictResponse({
    description: '密钥已过期、已撤销或已有有效的轮换对象',
  })
  rotate(
    @Param('id', ParseBigIntPipe) id: string,
    @Body() dto: RotateApiKeyDto,
    @UserInfo() user: User,
  ) {
    return this.apiKeys.rotate(id, dto, user);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: '撤销本人的 API Key',
    description:
      '切换或回退时传 expectedPartnerId，仅当两把密钥仍为有效配对时撤销目标。省略时直接撤销，适用于紧急停用。撤销提交后的新请求立即失效。',
  })
  @ApiNoContentResponse({
    description: '撤销成功或目标已撤销，重复请求返回相同状态',
  })
  @ApiBadRequestResponse({ description: '密钥 ID 或查询参数无效' })
  @ApiConflictResponse({ description: '轮换配对已失效，请刷新密钥列表后重试' })
  @ApiNotFoundResponse({ description: '当前账户下找不到该 API Key' })
  revoke(
    @Param('id', ParseBigIntPipe) id: string,
    @Query() query: RevokeApiKeyDto,
    @UserInfo() user: User,
  ) {
    return this.apiKeys.revoke(id, user, query.expectedPartnerId);
  }
}
