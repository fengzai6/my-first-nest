import type { ApiKeyScope } from '@/common/constants/api-key';
import { User } from '@/modules/users/entities/user.entity';
import { BaseEntity } from '@/shared/entity/base.entity';
import { Exclude } from 'class-transformer';
import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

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

  @Column({ type: 'text', array: true })
  scopes: ApiKeyScope[];

  @Column({ type: 'timestamptz' })
  expiresAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  revokedAt: Date | null;
}
