import { Check, Column, CreateDateColumn, Entity, JoinColumn, ManyToOne, PrimaryGeneratedColumn, Unique } from 'typeorm';
import { SectionEntity } from 'src/academics/entities/section.entity';
import { OrganizationEntity } from 'src/organizations/entities/organization.entity';
import { money } from './money';

/** A section's (batch's) monthly fee (5 Dec 2026): the amount, the day of the month it is due, and the first month it is charged. */
@Entity('fee_plans')
@Unique('UQ_fee_plans_section', ['section_id'])
@Check('CHK_fee_plans_amount', `"monthly_amount" >= 0`)
@Check('CHK_fee_plans_due_day', `"due_day" BETWEEN 1 AND 28`)
@Check('CHK_fee_plans_start_month', `"start_month" ~ '^[0-9]{4}-[0-9]{2}$'`)
export class FeePlanEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organization_id: string;

  @ManyToOne(() => OrganizationEntity, { onDelete: 'NO ACTION' })
  @JoinColumn({ name: 'organization_id', foreignKeyConstraintName: 'FK_fee_plans_organization' })
  organization?: OrganizationEntity;

  @Column({ name: 'section_id', type: 'uuid' })
  section_id: string;

  @ManyToOne(() => SectionEntity, { onDelete: 'NO ACTION' })
  @JoinColumn({ name: 'section_id', foreignKeyConstraintName: 'FK_fee_plans_section' })
  section?: SectionEntity;

  @Column({ name: 'monthly_amount', type: 'numeric', precision: 12, scale: 2, transformer: money })
  monthly_amount: number;

  @Column({ name: 'due_day', type: 'smallint', default: 10 })
  due_day: number;

  /** "YYYY-MM": no dues before this month. */
  @Column({ name: 'start_month', type: 'character', length: 7 })
  start_month: string;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  created_by: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  created_at: Date;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updated_by: string | null;

  @Column({ name: 'updated_at', type: 'timestamptz', nullable: true })
  updated_at: Date | null;
}
