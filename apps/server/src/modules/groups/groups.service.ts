import { isRequestUser, useRequestUser } from '@/common/context/user-context';
import { GroupMemberRolesEnum } from '@/common/decorators/group-member-roles.decorator';
import { ErrorException } from '@/common/exceptions/error.exception';
import { GroupExceptionCode } from '@/common/exceptions/group.exception';
import { BaseResponse } from '@/common/response/base.response';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { pick } from 'es-toolkit';
import { In, Repository, TreeRepository } from 'typeorm';
import { AddGroupMembersDto } from './dto/create-group-members.dto';
import { CreateGroupServiceDto } from './dto/create-group.dto';
import { UpdateGroupMemberDto } from './dto/update-group-member.dto';
import { UpdateGroupDto } from './dto/update-group.dto';
import { GroupMember } from './entities/group-member.entity';
import { Group } from './entities/group.entity';

@Injectable()
export class GroupsService {
  constructor(
    @InjectRepository(Group)
    private readonly groupTreeRepository: TreeRepository<Group>,
    @InjectRepository(GroupMember)
    private readonly groupMemberRepository: Repository<GroupMember>,
  ) {}

  private async setParentAndOrganization(group: Group, parentId?: string) {
    if (parentId) {
      const parentGroup = await this.groupTreeRepository.findOne({
        where: { id: parentId },
        relations: { organizationGroup: true },
      });

      if (!parentGroup) {
        throw new ErrorException(GroupExceptionCode.PARENT_GROUP_NOT_FOUND);
      }

      group.parent = parentGroup;

      group.organizationGroup = parentGroup.isOrganization
        ? parentGroup
        : parentGroup.organizationGroup;
    }
  }

  async getGroupMemberRole(
    groupId: string,
    userId: string,
  ): Promise<GroupMemberRolesEnum | null> {
    const [group, membership] = await Promise.all([
      this.groupTreeRepository.findOne({ where: { id: groupId } }),
      this.groupMemberRepository.findOne({
        where: { group: { id: groupId }, user: { id: userId } },
      }),
    ]);

    if (!group) {
      throw new ErrorException(GroupExceptionCode.GROUP_NOT_FOUND);
    }

    // 先查祖先组中该用户是否为 Leader，再决定是否因非成员而返回 null。
    // 如果顺序反过来，父组 Leader 访问子组时会因不是子组成员而被错误拒绝。
    const ancestors = await this.groupTreeRepository.findAncestors(group);

    const ancestorIds = ancestors
      .filter((a) => a.id !== groupId)
      .map((a) => a.id);

    if (ancestorIds.length > 0) {
      const superiorLeader = await this.groupMemberRepository.findOne({
        where: {
          group: { id: In(ancestorIds) },
          user: { id: userId },
          role: GroupMemberRolesEnum.Leader,
        },
      });

      if (superiorLeader) {
        return GroupMemberRolesEnum.SuperiorLeader;
      }
    }

    if (!membership) {
      return null;
    }

    return membership.role;
  }

  async createGroup(createGroupDto: CreateGroupServiceDto) {
    const currentUser = useRequestUser();

    const values = pick(createGroupDto, [
      'name',
      'description',
      'isOrganization',
    ]);

    const newGroup = this.groupTreeRepository.create(values);

    if (!createGroupDto.isOrganization && !createGroupDto.parentId) {
      throw new ErrorException(GroupExceptionCode.PARENT_GROUP_IS_REQUIRED);
    }

    // 设置父级和组织
    await this.setParentAndOrganization(newGroup, createGroupDto.parentId);

    const savedGroup = await this.groupTreeRepository.save(newGroup);

    // 根据需要添加自己为成员
    if (createGroupDto.addSelfToGroup) {
      await this.addGroupMembers(savedGroup.id, {
        members: [currentUser.id],
      });
    }

    return savedGroup;
  }

  async updateGroup(groupId: string, { parentId, ...data }: UpdateGroupDto) {
    const group = await this.groupTreeRepository.findOne({
      where: { id: groupId },
      relations: { organizationGroup: true },
    });

    if (!group) {
      throw new ErrorException(GroupExceptionCode.GROUP_NOT_FOUND);
    }

    await this.setParentAndOrganization(group, parentId);

    const updatedGroup = this.groupTreeRepository.merge(group, data);

    const savedGroup = await this.groupTreeRepository.save(updatedGroup);

    return savedGroup;
  }

  async getGroupTreesByUser() {
    const user = useRequestUser();

    const userGroups = await this.groupTreeRepository.find({
      where: {
        members: {
          user: { id: user.id },
        },
      },
      relations: {
        organizationGroup: true,
      },
    });

    if (userGroups.length === 0) {
      return [];
    }

    const organizationGroupIds = new Set<string>();

    for (const group of userGroups) {
      if (group.isOrganization) {
        organizationGroupIds.add(group.id);
      } else if (group.organizationGroup) {
        organizationGroupIds.add(group.organizationGroup.id);
      }
    }

    // 一次性查出所有相关 group（组织根 + 它们的所有子群组），避免在循环中
    // 对每个根调用 findDescendantsTree 产生 N+1 查询。
    // 利用 organizationGroup 关联：非根 group 的 organizationGroup 始终指向其顶层组织
    // （见 setParentAndOrganization 的赋值逻辑）。
    const ids = [...organizationGroupIds];
    const allGroups = await this.groupTreeRepository
      .createQueryBuilder('group')
      .leftJoinAndSelect('group.members', 'members')
      .leftJoinAndSelect('members.user', 'memberUser')
      .leftJoinAndSelect('group.parent', 'parent')
      .leftJoinAndSelect('group.organizationGroup', 'org')
      .where('group.id IN (:...ids) OR org.id IN (:...ids)', { ids })
      .getMany();

    // 内存中按 parent 关系组装树
    const nodeMap = new Map<string, Group>();
    for (const g of allGroups) {
      nodeMap.set(g.id, Object.assign(g, { children: [] as Group[] }));
    }
    for (const g of allGroups) {
      if (g.parent && nodeMap.has(g.parent.id)) {
        nodeMap.get(g.parent.id)!.children.push(nodeMap.get(g.id)!);
      }
    }

    return ids
      .map((id) => nodeMap.get(id))
      .filter((node): node is Group => Boolean(node));
  }

  async getGroupTrees() {
    const groupTrees = await this.groupTreeRepository.findTrees({
      relations: ['members', 'members.user'],
    });

    return groupTrees;
  }

  async addGroupMembers(groupId: string, { members }: AddGroupMembersDto) {
    const group = await this.groupTreeRepository.findOne({
      where: { id: groupId },
    });

    if (!group) {
      throw new ErrorException(GroupExceptionCode.GROUP_NOT_FOUND);
    }

    const existingMembers = await this.groupMemberRepository.find({
      where: {
        group: { id: groupId },
        user: { id: In(members) },
      },
    });

    if (existingMembers.length > 0) {
      throw new ErrorException(GroupExceptionCode.USER_ALREADY_IN_GROUP);
    }

    const newGroupMembers = members.map((userId) =>
      this.groupMemberRepository.create({
        group,
        user: { id: userId },
        role: GroupMemberRolesEnum.Member,
      }),
    );

    return this.groupMemberRepository.save(newGroupMembers);
  }

  async updateGroupMember(
    groupId: string,
    userId: string,
    { role }: UpdateGroupMemberDto,
  ) {
    const groupMember = await this.groupMemberRepository.findOne({
      where: { group: { id: groupId }, user: { id: userId } },
    });

    if (!groupMember) {
      throw new ErrorException(GroupExceptionCode.GROUP_MEMBER_NOT_FOUND);
    }

    if (
      isRequestUser(userId) &&
      role === GroupMemberRolesEnum.Member &&
      groupMember.role === GroupMemberRolesEnum.Leader
    ) {
      throw new ErrorException(
        GroupExceptionCode.CANNOT_UPDATE_SELF_ROLE_TO_MEMBER,
      );
    }

    // 升级为 Leader 时需要先降级原 Leader：两步写操作必须在同一事务里，
    // 否则并发场景下会出现「两个 Leader 同时存在」的中间态。
    if (
      role === GroupMemberRolesEnum.Leader &&
      groupMember.role !== GroupMemberRolesEnum.Leader
    ) {
      return this.groupMemberRepository.manager.transaction(async (manager) => {
        // 对组行加悲观写锁，序列化同一组内的角色变更，防止并发晋升产生多个 Leader
        await manager.getRepository(Group).findOne({
          where: { id: groupId },
          lock: { mode: 'pessimistic_write' },
        });

        const memberRepo = manager.getRepository(GroupMember);

        const existingLeader = await memberRepo.findOne({
          where: {
            group: { id: groupId },
            role: GroupMemberRolesEnum.Leader,
          },
          lock: { mode: 'pessimistic_write' },
        });

        if (existingLeader) {
          existingLeader.role = GroupMemberRolesEnum.Member;
          await memberRepo.save(existingLeader);
        }

        groupMember.role = role;
        return memberRepo.save(groupMember);
      });
    }

    groupMember.role = role;

    return this.groupMemberRepository.save(groupMember);
  }

  async removeGroupMember(groupId: string, userId: string) {
    if (isRequestUser(userId)) {
      throw new ErrorException(GroupExceptionCode.CANNOT_REMOVE_SELF);
    }

    const groupMember = await this.groupMemberRepository.findOne({
      where: {
        group: { id: groupId },
        user: { id: userId },
      },
    });

    if (!groupMember) {
      throw new ErrorException(GroupExceptionCode.GROUP_MEMBER_NOT_FOUND);
    }

    if (groupMember.role === GroupMemberRolesEnum.Leader) {
      throw new ErrorException(GroupExceptionCode.CANNOT_REMOVE_LEADER);
    }

    await this.groupMemberRepository.remove(groupMember);

    return new BaseResponse('Group member removed successfully');
  }
}
