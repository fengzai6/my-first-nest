import type { ApiKeyScope } from '@/common/constants/api-key';
import { User } from '@/modules/users/entities/user.entity';
import { BaseEntity } from '@/shared/entity/base.entity';
import { Exclude } from 'class-transformer';
import {
  Column,
  Entity,
  ForeignKey,
  Index,
  JoinColumn,
  ManyToOne,
} from 'typeorm';

@Entity('api_keys')
@Index('IDX_api_keys_owner_created', ['ownerId', 'createdAt', 'id'])
export class ApiKey extends BaseEntity {
  // NOTE: SnakeNamingStrategy 按属性名生成列名，显式声明 ownerId 让关联复用 owner_id。
  @Column({ type: 'bigint' })
  ownerId: string;

  @Exclude()
  @ManyToOne(() => User, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'owner_id',
    foreignKeyConstraintName: 'FK_api_keys_owner',
  })
  owner: User;

  @Column({ length: 64 })
  name: string;

  @Exclude()
  @Index('UQ_api_keys_key_hash', { unique: true })
  @Column({ length: 64, select: false })
  keyHash: string;

  @Column({ type: 'varchar', length: 8, nullable: true })
  keyHint: string | null;

  // NOTE: 替代钥失效后原钥还能再轮换，历史关联允许重复。
  @Index('IDX_api_keys_replaces_key_id')
  @ForeignKey(() => ApiKey, {
    name: 'FK_api_keys_replaces',
    onDelete: 'SET NULL',
  })
  @Column({ type: 'bigint', nullable: true })
  replacesKeyId: string | null;

  @Column({ type: 'text', array: true })
  scopes: ApiKeyScope[];

  @Column({ type: 'timestamptz' })
  expiresAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  revokedAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  lastAllowedAt: Date | null;

  @Column({ type: 'int', default: 0 })
  allowedCount: number;

  @Column({ type: 'timestamptz', nullable: true })
  windowStartedAt: Date | null;

  @Column({ type: 'int', default: 0 })
  windowCount: number;
}
