import {
  ErrorException,
  ErrorExceptionCode,
} from '@/common/exceptions/error.exception';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { type EntityManager, In, Repository } from 'typeorm';
import { PermissionsService } from '../permissions/permissions.service';
import { CreateRoleDto } from './dto/create-role.dto';
import { UpdateRoleDto } from './dto/update-role.dto';
import { Role } from './entities/role.entity';

@Injectable()
export class RolesService {
  constructor(
    @InjectRepository(Role)
    private readonly roleRepository: Repository<Role>,
    private readonly permissionsService: PermissionsService,
  ) {}

  async create(createRoleDto: CreateRoleDto) {
    const permissions = await this.permissionsService.findByCodes(
      createRoleDto.permissions,
    );

    const role = this.roleRepository.create({
      ...createRoleDto,
      permissions,
    });

    return this.roleRepository.save(role);
  }

  findByCodes(codes: string[]) {
    return this.roleRepository.find({
      where: { code: In(codes) },
    });
  }

  findByUser(userId: string) {
    return this.roleRepository.find({
      where: { users: { id: userId } },
    });
  }

  findAll() {
    return this.roleRepository.find({
      relations: {
        permissions: true,
      },
    });
  }

  findOne(id: string) {
    return this.roleRepository.findOne({
      where: { id },
      relations: {
        permissions: true,
      },
    });
  }

  async update(id: string, updateRoleDto: UpdateRoleDto) {
    if (!Array.isArray(updateRoleDto.permissions)) {
      return this.saveUpdate(id, updateRoleDto);
    }

    // NOTE: TypeORM 在 save 的内部事务前计算关联差集，需先锁定角色直至整组权限写入并回读。
    return this.roleRepository.manager.transaction(
      'READ COMMITTED',
      (manager) => this.saveUpdate(id, updateRoleDto, manager),
    );
  }

  private async saveUpdate(
    id: string,
    { name, description, permissions }: UpdateRoleDto,
    manager?: EntityManager,
  ) {
    const repository = manager
      ? manager.getRepository(Role)
      : this.roleRepository;
    // NOTE: 只加载 ID，避免 save 把并发修改的字段和已撤销的权限按旧快照写回。
    const role = await repository.findOne({
      select: { id: true },
      where: { id },
      lock: manager ? { mode: 'pessimistic_write' } : undefined,
    });

    if (!role) {
      throw new ErrorException(ErrorExceptionCode.ROLE_NOT_FOUND);
    }

    if (name !== undefined) role.name = name;
    if (description !== undefined) role.description = description;
    if (Array.isArray(permissions)) {
      role.permissions = await this.permissionsService.findByCodes(
        permissions,
        manager,
      );
    }

    await repository.save(role);
    const updated = await repository.findOne({
      where: { id },
      relations: { permissions: true },
    });
    if (!updated) throw new ErrorException(ErrorExceptionCode.ROLE_NOT_FOUND);
    return updated;
  }

  async remove(id: string) {
    const role = await this.roleRepository.findOne({
      where: { id },
    });

    if (!role) {
      throw new ErrorException(ErrorExceptionCode.ROLE_NOT_FOUND);
    }

    return this.roleRepository.softDelete(id);
  }
}
