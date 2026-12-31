import { API_KEY_SCOPE } from '@/common/constants/api-key';
import { RequireApiKeyScope } from '@/common/decorators/api-key.decorator';
import {
  JOB_NAMES,
  JOB_STATUS,
  type JobStatus,
} from '@/shared/jobs/constants/job.constants';
import { JobRecordService } from '@/shared/jobs/records/job-record.service';
import type { ApiKeyRequest } from '@/types/express';
import {
  Controller,
  Get,
  Req,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';

class CleanupJobStatusDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ enum: Object.values(JOB_STATUS) })
  status: JobStatus;

  @ApiProperty()
  progress: number;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty({ type: Date, nullable: true })
  finishedAt: Date | null;
}

class LatestAttachmentCleanupDto {
  @ApiProperty({ type: CleanupJobStatusDto, nullable: true })
  job: CleanupJobStatusDto | null;
}

@ApiTags('External - 对外只读接口')
@Controller('external/attachment-cleanups')
export class ExternalAttachmentCleanupsController {
  constructor(private readonly records: JobRecordService) {}

  @Get('latest')
  @RequireApiKeyScope(API_KEY_SCOPE.ATTACHMENT_CLEANUP_READ)
  @ApiOperation({
    summary: '读取本人最近一次手动提交的附件清理状态',
    description:
      '需要 attachment-cleanup:read，所属账户须拥有 attachment:read 权限或为超级管理员。',
  })
  @ApiOkResponse({ type: LatestAttachmentCleanupDto })
  async getLatest(
    @Req() request: ApiKeyRequest,
  ): Promise<LatestAttachmentCleanupDto> {
    try {
      const job = await this.records.findLatestManualStatus(
        JOB_NAMES.CLEANUP_ATTACHMENTS,
        request.apiKey.profile.id,
      );
      return { job };
    } catch (cause) {
      throw new ServiceUnavailableException('暂时无法读取附件清理状态', {
        cause,
      });
    }
  }
}
