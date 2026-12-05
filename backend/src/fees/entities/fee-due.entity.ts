import { Check, Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn, Unique } from 'typeorm';
import { SectionEntity } from 'src/academics/entities/section.entity';
import { OrganizationEntity } from 'src/organizations/entities/organization.entity';
import { UserEntity } from 'src/user/entities/user.entity';
import { money } from './money';

/**
 * What one student owes for one month in one section (5 Dec 2026). Made when the month's sheet is
 * first opened or paid into, from the section's plan and the student's adjustment at that moment;
 * `paid` is the sum of the payments not voided.
 */
@Entity('fee_dues')
@Unique('UQ_fee_dues_student_month', ['section_id', 'student_id', 'month'])
@Index('IDX_fee_dues_org_month', ['organization_id', 'month'])
@Check('CHK_fee_dues_money', `"amount" >= 0 AND "discount" >= 0 AND "discount" <= "amount" AND "paid" >= 0`)
export class FeeDueEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organization_id: string;

  @ManyToOne(() => OrganizationEntity, { onDelete: 'NO ACTION' })
  @JoinColumn({ name: 'organization_id', foreignKeyConstraintName: 'FK_fee_dues_organization' })
  organization?: OrganizationEntity;

  @Column({ name: 'section_id', type: 'uuid' })
  section_id: string;

  @ManyToOne(() => SectionEntity, { onDelete: 'NO ACTION' })
  @JoinColumn({ name: 'section_id', foreignKeyConstraintName: 'FK_fee_dues_section' })
  section?: SectionEntity;

  @Column({ name: 'student_id', type: 'uuid' })
  student_id: string;

  @ManyToOne(() => UserEntity, { onDelete: 'NO ACTION' })
  @JoinColumn({ name: 'student_id', foreignKeyConstraintName: 'FK_fee_dues_student' })
  student?: UserEntity;

  /** "YYYY-MM". */
  @Column({ name: 'month', type: 'character', length: 7 })
  month: string;

  @Column({ name: 'amount', type: 'numeric', precision: 12, scale: 2, transformer: money })
  amount: number;

  @Column({ name: 'discount', type: 'numeric', precision: 12, scale: 2, default: 0, transformer: money })
  discount: number;

  @Column({ name: 'waived', type: 'boolean', default: false })
  waived: boolean;

  @Column({ name: 'paid', type: 'numeric', precision: 12, scale: 2, default: 0, transformer: money })
  paid: number;

  @Column({ name: 'due_date', type: 'date' })
  due_date: string;

  @Column({ name: 'last_paid_on', type: 'date', nullable: true })
  last_paid_on: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  created_at: Date;

  @Column({ name: 'updated_at', type: 'timestamptz', nullable: true })
  updated_at: Date | null;
}
