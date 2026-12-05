import { Check, Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { OrganizationEntity } from 'src/organizations/entities/organization.entity';
import { FeeDueEntity } from './fee-due.entity';
import { money } from './money';

/** How it was paid: a label only (no money moves through Instructor). */
export enum FeePaymentMethodEnum {
  CASH = 'CASH',
  BKASH = 'BKASH',
  NAGAD = 'NAGAD',
  ROCKET = 'ROCKET',
  BANK = 'BANK',
  OTHER = 'OTHER',
}

/** One payment against a month's due (5 Dec 2026). Never deleted: a mistake is voided with a reason. */
@Entity('fee_payments')
@Index('IDX_fee_payments_due', ['due_id'])
@Check('CHK_fee_payments_amount', `"amount" > 0`)
@Check('CHK_fee_payments_method', `"method" IN ('CASH', 'BKASH', 'NAGAD', 'ROCKET', 'BANK', 'OTHER')`)
export class FeePaymentEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organization_id: string;

  @ManyToOne(() => OrganizationEntity, { onDelete: 'NO ACTION' })
  @JoinColumn({ name: 'organization_id', foreignKeyConstraintName: 'FK_fee_payments_organization' })
  organization?: OrganizationEntity;

  @Column({ name: 'due_id', type: 'uuid' })
  due_id: string;

  @ManyToOne(() => FeeDueEntity, { onDelete: 'NO ACTION' })
  @JoinColumn({ name: 'due_id', foreignKeyConstraintName: 'FK_fee_payments_due' })
  due?: FeeDueEntity;

  @Column({ name: 'amount', type: 'numeric', precision: 12, scale: 2, transformer: money })
  amount: number;

  @Column({ name: 'method', type: 'varchar', length: 10 })
  method: FeePaymentMethodEnum;

  @Column({ name: 'paid_on', type: 'date' })
  paid_on: string;

  @Column({ name: 'reference', type: 'varchar', length: 100, nullable: true })
  reference: string | null;

  @Column({ name: 'note', type: 'varchar', length: 300, nullable: true })
  note: string | null;

  @Column({ name: 'recorded_by', type: 'uuid' })
  recorded_by: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  created_at: Date;

  @Column({ name: 'voided_at', type: 'timestamptz', nullable: true })
  voided_at: Date | null;

  @Column({ name: 'voided_by', type: 'uuid', nullable: true })
  voided_by: string | null;

  @Column({ name: 'void_reason', type: 'varchar', length: 300, nullable: true })
  void_reason: string | null;
}
