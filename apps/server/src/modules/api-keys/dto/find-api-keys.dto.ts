import { FindUsersDto } from '@/modules/users/dto/find-users.dto';
import { PickType } from '@nestjs/swagger';

export class FindApiKeysDto extends PickType(FindUsersDto, [
  'page',
  'pageSize',
] as const) {}
