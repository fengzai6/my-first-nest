import { UserInfo } from '@/common/decorators/jwt-auth.decorator';
import { Public } from '@/common/decorators/jwt-auth.decorator';
import { User } from '@/modules/users/entities/user.entity';
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Response } from 'express';
import { AttachmentUploadInterceptor } from './attachment-upload.interceptor';
import { AttachmentsService } from './attachments.service';
import { ContentAttachmentDto } from './dto/content-attachment.dto';
import { UpdateAttachmentDto } from './dto/update-attachment.dto';
import { UploadAttachmentDto } from './dto/upload-attachment.dto';

export const encodeRFC5987ValueChars = (value: string) =>
  encodeURIComponent(value).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );

@ApiTags('Attachments - 附件')
@Controller('attachments')
export class AttachmentsController {
  constructor(private readonly attachmentsService: AttachmentsService) {}

  @Post()
  @ApiBearerAuth()
  @ApiOperation({ summary: '上传附件' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        files: {
          type: 'array',
          items: { type: 'string', format: 'binary' },
        },
        visibility: { type: 'string', enum: ['private', 'public'] },
      },
      required: ['files'],
    },
  })
  @UseInterceptors(AttachmentUploadInterceptor)
  upload(
    @UploadedFiles() files: Express.Multer.File[],
    @Body() dto: UploadAttachmentDto,
    @UserInfo() user: User,
  ) {
    return this.attachmentsService.upload(files, dto, user);
  }

  @Get(':id/signed-url')
  @ApiBearerAuth()
  @ApiOperation({ summary: '获取私有附件短时签名 URL' })
  getSignedUrl(@Param('id') id: string) {
    return this.attachmentsService.createSignedUrl(id);
  }

  @Public()
  @Get('content/:id')
  @ApiOperation({ summary: '读取附件内容' })
  async getContent(
    @Param('id') id: string,
    @Query() query: ContentAttachmentDto,
    @Res() response: Response,
  ) {
    const { attachment, content } = await this.attachmentsService.getContent(
      id,
      query.expiresAt,
      query.userId,
      query.signature,
      query.scope,
    );

    response.setHeader('Content-Type', attachment.mimeType);
    response.setHeader(
      'Content-Disposition',
      `${query.download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeRFC5987ValueChars(attachment.originalName)}`,
    );
    content.stream.pipe(response);
  }

  @Patch(':id')
  @ApiBearerAuth()
  @ApiOperation({ summary: '更新附件绑定或可见性' })
  update(@Param('id') id: string, @Body() dto: UpdateAttachmentDto) {
    return this.attachmentsService.update(id, dto);
  }

  @Delete(':id')
  @ApiBearerAuth()
  @ApiOperation({ summary: '删除附件' })
  async remove(@Param('id') id: string) {
    await this.attachmentsService.remove(id);
  }
}
