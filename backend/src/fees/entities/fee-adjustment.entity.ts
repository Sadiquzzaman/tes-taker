import { Check, Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { SectionEntity } from 'src/academics/entities/section.entity';
import { OrganizationEntity } from 'src/organizations/entities/organization.entity';
import { UserEntity } from 'src/user/entities/user.entity';
import { money } from './money';

export enum FeeAdjustmentKindEnum {
  /** A fixed amount off every month. */
  DISCOUNT_AMOUNT = 'DISCOUNT_AMOUNT',
  /** A share off every month (1–100%). */
  DISCOUNT_PERCENT = 'DISCOUNT_PERCENT',
  /** Pays nothing (scholarship, staff child). */
  WAIVER = 'WAIVER',
}

/** One student's discount or waiver in a section (5 Dec 2026); one active at a time, removed softly. */
@Entity('fee_adjustments')
@Index('UQ_fee_adjustments_active', ['section_id', 'student_id'], { unique: true, where: '"removed_at" IS NULL' })
@Check('CHK_fee_adjustments_kind', `"kind" IN ('DISCOUNT_AMOUNT', 'DISCOUNT_PERCENT', 'WAIVER')`)
@Check(
  'CHK_fee_adjustments_value',
  `("kind" = 'WAIVER' AND "value" IS NULL) OR ("kind" = 'DISCOUNT_AMOUNT' AND "value" > 0) OR ("kind" = 'DISCOUNT_PERCENT' AND "value" > 0 AND "value" <= 100)`,
)
export class FeeAdjustmentEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organization_id: string;

  @ManyToOne(() => OrganizationEntity, { onDelete: 'NO ACTION' })
  @JoinColumn({ name: 'organization_id', foreignKeyConstraintName: 'FK_fee_adjustments_organization' })
  organization?: OrganizationEntity;

  @Column({ name: 'section_id', type: 'uuid' })
  section_id: string;

  @ManyToOne(() => SectionEntity, { onDelete: 'NO ACTION' })
  @JoinColumn({ name: 'section_id', foreignKeyConstraintName: 'FK_fee_adjustments_section' })
  section?: SectionEntity;

  @Column({ name: 'student_id', type: 'uuid' })
  student_id: string;

  @ManyToOne(() => UserEntity, { onDelete: 'NO ACTION' })
  @JoinColumn({ name: 'student_id', foreignKeyConstraintName: 'FK_fee_adjustments_student' })
  student?: UserEntity;

  @Column({ name: 'kind', type: 'varchar', length: 20 })
  kind: FeeAdjustmentKindEnum;

  @Column({ name: 'value', type: 'numeric', precision: 12, scale: 2, nullable: true, transformer: money })
  value: number | null;

  @Column({ name: 'reason', type: 'varchar', length: 300, nullable: true })
  reason: string | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  created_by: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  created_at: Date;

  @Column({ name: 'removed_at', type: 'timestamptz', nullable: true })
  removed_at: Date | null;

  @Column({ name: 'removed_by', type: 'uuid', nullable: true })
  removed_by: string | null;
}
