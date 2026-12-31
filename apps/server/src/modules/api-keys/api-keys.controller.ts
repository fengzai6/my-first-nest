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
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { ApiKeysService } from './api-keys.service';
import { ApiKeyListDto, CreatedApiKeyDto } from './dto/api-key-response.dto';
import { CreateApiKeyDto } from './dto/create-api-key.dto';
import { FindApiKeysDto } from './dto/find-api-keys.dto';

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
  @ApiOperation({ summary: '创建个人 API Key，密钥仅返回一次' })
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

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: '撤销本人的 API Key' })
  @ApiNoContentResponse({ description: '已撤销，重复请求返回相同状态' })
  @ApiNotFoundResponse({ description: '当前账户下找不到该 API Key' })
  revoke(@Param('id', ParseBigIntPipe) id: string, @UserInfo() user: User) {
    return this.apiKeys.revoke(id, user);
  }
}
