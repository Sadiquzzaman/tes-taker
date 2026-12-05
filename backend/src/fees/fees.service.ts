import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, IsNull, MoreThanOrEqual, Repository } from 'typeorm';
import { GuardiansService } from 'src/academics/guardians.service';
import { SectionsService } from 'src/academics/sections.service';
import { SectionEntity } from 'src/academics/entities/section.entity';
import { AUDIT_ACTIONS } from 'src/audit/audit-actions';
import { AuditService } from 'src/audit/audit.service';
import { Tenant } from 'src/common/tenancy/tenant-context';
import { schoolDateIn } from 'src/common/utils/school-date.util';
import { NOTIFICATION_EVENTS, NotificationChannelEnum, RecipientTypeEnum } from 'src/notifications/notification.constants';
import { NotificationsService, OutboxMessage } from 'src/notifications/notifications.service';
import { OrganizationMemberRoleEnum } from 'src/organizations/enums/organization-member-role.enum';
import { OrgSettingsService } from 'src/organizations/org-settings.service';
import { FeesMonthQueryDto, RecordFeePaymentDto, SaveFeeAdjustmentDto, SaveFeePlanDto, VoidFeePaymentDto } from './dto/fees.dto';
import { FeeAdjustmentEntity, FeeAdjustmentKindEnum } from './entities/fee-adjustment.entity';
import { FeeDueEntity } from './entities/fee-due.entity';
import { FeePaymentEntity } from './entities/fee-payment.entity';
import { FeePlanEntity } from './entities/fee-plan.entity';
import { FEES_ERRORS } from './fees-errors';

const { OWNER, ADMIN, ASSISTANT } = OrganizationMemberRoleEnum;
export type FeeStatus = 'PAID' | 'PARTIAL' | 'UNPAID' | 'WAIVED';

export interface FeePaymentView {
  id: string;
  amount: number;
  method: string;
  paid_on: string;
  reference: string | null;
  note: string | null;
  created_at: Date;
  voided: { at: Date; reason: string | null } | null;
}

export interface FeeSheetRow {
  student: { id: string; full_name: string; roll_no: string | null };
  due_id: string;
  amount: number;
  discount: number;
  net: number;
  paid: number;
  outstanding: number;
  status: FeeStatus;
  overdue: boolean;
  last_paid_on: string | null;
  adjustment: { kind: FeeAdjustmentKindEnum; value: number | null; reason: string | null } | null;
  payments: FeePaymentView[];
}

export interface FeeTotals {
  students: number;
  expected: number;
  collected: number;
  outstanding: number;
  paid: number;
  partial: number;
  unpaid: number;
  waived: number;
  overdue: number;
}

export interface FeeSheet {
  section: { id: string; name: string; class_name: string };
  month: string;
  this_month: string;
  plan: { monthly_amount: number; due_day: number; start_month: string } | null;
  due_date: string | null;
  rows: FeeSheetRow[];
  totals: FeeTotals;
}

export interface FeeSectionSummary {
  section: { id: string; name: string; class_name: string };
  plan: FeeSheet['plan'];
  totals: FeeTotals | null;
}

const round2 = (value: number) => Math.round(value * 100) / 100;
const emptyTotals = (): FeeTotals => ({ students: 0, expected: 0, collected: 0, outstanding: 0, paid: 0, partial: 0, unpaid: 0, waived: 0, overdue: 0 });

/** What a student pays off the monthly amount, and whether the month is waived. */
export function priceOf(amount: number, adjustment: Pick<FeeAdjustmentEntity, 'kind' | 'value'> | null | undefined): { discount: number; waived: boolean } {
  if (!adjustment) return { discount: 0, waived: false };
  if (adjustment.kind === FeeAdjustmentKindEnum.WAIVER) return { discount: amount, waived: true };
  if (adjustment.kind === FeeAdjustmentKindEnum.DISCOUNT_PERCENT) return { discount: round2(Math.min(amount, (amount * Number(adjustment.value)) / 100)), waived: false };
  return { discount: round2(Math.min(amount, Number(adjustment.value))), waived: false };
}

/** Paid, part paid, unpaid or waived, from a due's money. */
export function statusOf(due: Pick<FeeDueEntity, 'amount' | 'discount' | 'paid' | 'waived'>): FeeStatus {
  if (due.waived) return 'WAIVED';
  const net = round2(due.amount - due.discount);
  if (due.paid >= net) return 'PAID';
  return due.paid > 0 ? 'PARTIAL' : 'UNPAID';
}

/**
 * Monthly fee collection (owner brief, 5 Dec 2026; feature `fees`). Each section (batch) has a monthly
 * fee; each student of it owes it every month from the plan's first month, less their discount, or
 * nothing when waived. A month's dues are made the first time its sheet is opened or paid into, for
 * every active student who had joined by the end of that month, so the sheet is always complete. A
 * new plan amount or discount re-prices the months from this one on that nothing was paid for yet;
 * earlier months keep what they were. Payments (cash, bKash, Nagad, Rocket, bank, other: a label;
 * no money moves through Instructor) can be part payments, never more than is owed, and are voided
 * with a reason instead of deleted. Reminder SMS go to the guardians of students who still owe, on
 * the organisation's SMS credits, only when staff press the button (once a day per due and guardian).
 * Who: owners, admins and staff of an organisation, and a solo teacher in their own workspace.
 */
@Injectable()
export class FeesService {
  constructor(
    @InjectRepository(FeePlanEntity)
    private readonly plans: Repository<FeePlanEntity>,
    @InjectRepository(FeeAdjustmentEntity)
    private readonly adjustments: Repository<FeeAdjustmentEntity>,
    @InjectRepository(FeeDueEntity)
    private readonly dues: Repository<FeeDueEntity>,
    @InjectRepository(FeePaymentEntity)
    private readonly payments: Repository<FeePaymentEntity>,
    private readonly sections: SectionsService,
    private readonly guardians: GuardiansService,
    private readonly orgSettings: OrgSettingsService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    private readonly dataSource: DataSource,
  ) {}

  // ----------------------------------------------------------------- reads

  /** Every section of the open sessions with its plan and, when it has one, the month's totals. */
  async overview(tenant: Tenant, query: FeesMonthQueryDto): Promise<{ month: string; this_month: string; sections: FeeSectionSummary[]; totals: FeeTotals }> {
    this.assertStaff(tenant);
    const today = await this.today(tenant.organizationId);
    const month = query.month ?? today.slice(0, 7);
    const sections = await this.sections.openSectionsWithClasses(tenant.organizationId);
    const plans = sections.length ? await this.plans.find({ where: { organization_id: tenant.organizationId, section_id: In(sections.map((s) => s.id)) } }) : [];
    const planOf = new Map(plans.map((plan) => [plan.section_id, plan]));
    const result: FeeSectionSummary[] = [];
    const total = emptyTotals();
    for (const section of sections) {
      const plan = planOf.get(section.id);
      let totals: FeeTotals | null = null;
      if (plan && month >= plan.start_month && month <= today.slice(0, 7)) {
        const sheet = await this.buildSheet(tenant.organizationId, section, plan, month, today);
        totals = sheet.totals;
        for (const key of Object.keys(total) as (keyof FeeTotals)[]) total[key] = round2(total[key] + totals[key]);
      }
      result.push({ section: sectionView(section), plan: plan ? planView(plan) : null, totals });
    }
    return { month, this_month: today.slice(0, 7), sections: result, totals: total };
  }

  /** One section's sheet for a month: every student, what they owe and paid, and the totals. */
  async sheet(tenant: Tenant, sectionId: string, query: FeesMonthQueryDto): Promise<FeeSheet> {
    this.assertStaff(tenant);
    const section = await this.section(tenant, sectionId);
    const today = await this.today(tenant.organizationId);
    const month = query.month ?? today.slice(0, 7);
    const plan = await this.plans.findOne({ where: { organization_id: tenant.organizationId, section_id: section.id } });
    if (!plan) return { section: sectionView(section), month, this_month: today.slice(0, 7), plan: null, due_date: null, rows: [], totals: emptyTotals() };
    this.assertMonth(plan, month, today);
    return this.buildSheet(tenant.organizationId, section, plan, month, today);
  }

  // ----------------------------------------------------------------- plan and adjustments

  /** Sets the section's monthly fee. A new amount re-prices this month on, where nothing was paid yet. */
  async savePlan(tenant: Tenant, userId: string, sectionId: string, dto: SaveFeePlanDto): Promise<FeeSheet> {
    this.assertStaff(tenant);
    const section = await this.section(tenant, sectionId);
    const today = await this.today(tenant.organizationId);
    const thisMonth = today.slice(0, 7);
    const existing = await this.plans.findOne({ where: { organization_id: tenant.organizationId, section_id: section.id } });
    const now = new Date();
    const saved = await this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(FeePlanEntity);
      const plan = await repo.save(
        repo.create({
          ...(existing ?? { organization_id: tenant.organizationId, section_id: section.id, created_by: userId }),
          monthly_amount: dto.monthly_amount,
          due_day: dto.due_day ?? existing?.due_day ?? 10,
          start_month: dto.start_month ?? existing?.start_month ?? thisMonth,
          ...(existing ? { updated_by: userId, updated_at: now } : {}),
        }),
      );
      if (existing) await this.reprice(manager, tenant.organizationId, section.id, null, thisMonth, plan);
      return plan;
    });
    this.audit.record({
      action: AUDIT_ACTIONS.FEES_PLAN_SAVE,
      organizationId: tenant.organizationId,
      actorId: userId,
      entityType: 'section',
      entityId: section.id,
      before: existing ? planView(existing) : null,
      after: planView(saved),
    });
    return this.buildSheet(tenant.organizationId, section, saved, thisMonth >= saved.start_month ? thisMonth : saved.start_month, today);
  }

  /** Gives a student a discount or waiver in the section (replacing the one they had). */
  async saveAdjustment(tenant: Tenant, userId: string, sectionId: string, studentId: string, dto: SaveFeeAdjustmentDto): Promise<FeeSheet> {
    this.assertStaff(tenant);
    if (dto.kind === FeeAdjustmentKindEnum.WAIVER) dto.value = undefined;
    else if (dto.value === undefined) throw new BadRequestException('Give the discount amount or percent');
    else if (dto.kind === FeeAdjustmentKindEnum.DISCOUNT_PERCENT && dto.value > 100) throw new BadRequestException('A percent discount is at most 100');
    const { section, plan, today } = await this.withPlan(tenant, sectionId);
    await this.assertStudentOf(tenant.organizationId, section.id, studentId);
    const saved = await this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(FeeAdjustmentEntity);
      await repo.update({ section_id: section.id, student_id: studentId, removed_at: IsNull() }, { removed_at: new Date(), removed_by: userId });
      const adjustment = await repo.save(
        repo.create({ organization_id: tenant.organizationId, section_id: section.id, student_id: studentId, kind: dto.kind, value: dto.value ?? null, reason: dto.reason || null, created_by: userId }),
      );
      await this.reprice(manager, tenant.organizationId, section.id, studentId, today.slice(0, 7), plan);
      return adjustment;
    });
    this.audit.record({
      action: AUDIT_ACTIONS.FEES_ADJUSTMENT_SAVE,
      organizationId: tenant.organizationId,
      actorId: userId,
      entityType: 'fee_adjustment',
      entityId: saved.id,
      after: { section_id: section.id, student_id: studentId, kind: saved.kind, value: saved.value },
      reason: saved.reason ?? undefined,
    });
    return this.buildSheet(tenant.organizationId, section, plan, this.sheetMonth(plan, today), today);
  }

  /** Ends a student's discount or waiver (kept, with who removed it). */
  async removeAdjustment(tenant: Tenant, userId: string, sectionId: string, studentId: string): Promise<FeeSheet> {
    this.assertStaff(tenant);
    const { section, plan, today } = await this.withPlan(tenant, sectionId);
    const removed = await this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(FeeAdjustmentEntity);
      const active = await repo.findOne({ where: { organization_id: tenant.organizationId, section_id: section.id, student_id: studentId, removed_at: IsNull() } });
      if (!active) return null;
      await repo.update({ id: active.id }, { removed_at: new Date(), removed_by: userId });
      await this.reprice(manager, tenant.organizationId, section.id, studentId, today.slice(0, 7), plan);
      return active;
    });
    if (removed) {
      this.audit.record({
        action: AUDIT_ACTIONS.FEES_ADJUSTMENT_REMOVE,
        organizationId: tenant.organizationId,
        actorId: userId,
        entityType: 'fee_adjustment',
        entityId: removed.id,
        before: { section_id: section.id, student_id: studentId, kind: removed.kind, value: removed.value },
      });
    }
    return this.buildSheet(tenant.organizationId, section, plan, this.sheetMonth(plan, today), today);
  }

  // ----------------------------------------------------------------- payments

  /** Records a payment (part or whole) against a month's due; never more than is still owed. */
  async recordPayment(tenant: Tenant, userId: string, dueId: string, dto: RecordFeePaymentDto): Promise<FeeSheetRow> {
    this.assertStaff(tenant);
    const today = await this.today(tenant.organizationId);
    const payment = await this.dataSource.transaction(async (manager) => {
      const due = await manager.getRepository(FeeDueEntity).findOne({ where: { id: dueId, organization_id: tenant.organizationId }, lock: { mode: 'pessimistic_write' } });
      if (!due) throw new NotFoundException({ message: 'Fee not found', code: FEES_ERRORS.DUE_NOT_FOUND });
      if (due.waived) throw new ConflictException({ message: 'This month is waived for the student', code: FEES_ERRORS.WAIVED });
      const outstanding = round2(due.amount - due.discount - due.paid);
      if (dto.amount > outstanding + 0.001) {
        throw new ConflictException({ message: 'That is more than is still owed', code: FEES_ERRORS.OVERPAYMENT, details: { outstanding: Math.max(0, outstanding) } });
      }
      const paidOn = dto.paid_on ?? today;
      const saved = await manager.getRepository(FeePaymentEntity).save(
        manager.getRepository(FeePaymentEntity).create({
          organization_id: tenant.organizationId,
          due_id: due.id,
          amount: dto.amount,
          method: dto.method,
          paid_on: paidOn,
          reference: dto.reference || null,
          note: dto.note || null,
          recorded_by: userId,
        }),
      );
      await manager.getRepository(FeeDueEntity).update(
        { id: due.id },
        { paid: round2(due.paid + dto.amount), last_paid_on: !due.last_paid_on || paidOn > due.last_paid_on ? paidOn : due.last_paid_on, updated_at: new Date() },
      );
      return saved;
    });
    this.audit.record({
      action: AUDIT_ACTIONS.FEES_PAYMENT_RECORD,
      organizationId: tenant.organizationId,
      actorId: userId,
      entityType: 'fee_payment',
      entityId: payment.id,
      after: { due_id: dueId, amount: payment.amount, method: payment.method, paid_on: payment.paid_on },
    });
    return this.row(tenant.organizationId, dueId, today);
  }

  /** Voids a payment recorded by mistake, with a reason; the due owes it again. */
  async voidPayment(tenant: Tenant, userId: string, paymentId: string, dto: VoidFeePaymentDto): Promise<FeeSheetRow> {
    this.assertStaff(tenant);
    const today = await this.today(tenant.organizationId);
    const payment = await this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(FeePaymentEntity);
      const found = await repo.findOne({ where: { id: paymentId, organization_id: tenant.organizationId }, lock: { mode: 'pessimistic_write' } });
      if (!found) throw new NotFoundException({ message: 'Payment not found', code: FEES_ERRORS.PAYMENT_NOT_FOUND });
      if (found.voided_at) throw new ConflictException({ message: 'This payment is already voided', code: FEES_ERRORS.PAYMENT_VOIDED });
      const due = await manager.getRepository(FeeDueEntity).findOneOrFail({ where: { id: found.due_id }, lock: { mode: 'pessimistic_write' } });
      await repo.update({ id: found.id }, { voided_at: new Date(), voided_by: userId, void_reason: dto.reason });
      const [last] = (await manager.query(`SELECT max(paid_on)::text AS last FROM fee_payments WHERE due_id = $1 AND voided_at IS NULL`, [due.id])) as { last: string | null }[];
      await manager.getRepository(FeeDueEntity).update({ id: due.id }, { paid: round2(Math.max(0, due.paid - found.amount)), last_paid_on: last?.last ?? null, updated_at: new Date() });
      return found;
    });
    this.audit.record({
      action: AUDIT_ACTIONS.FEES_PAYMENT_VOID,
      organizationId: tenant.organizationId,
      actorId: userId,
      entityType: 'fee_payment',
      entityId: payment.id,
      before: { due_id: payment.due_id, amount: payment.amount, method: payment.method, paid_on: payment.paid_on },
      reason: dto.reason,
    });
    return this.row(tenant.organizationId, payment.due_id, today);
  }

  // ----------------------------------------------------------------- reminders

  /** Reminder SMS to the guardians of every student who still owes for the month (organisation credits). */
  async remind(tenant: Tenant, userId: string, sectionId: string, query: FeesMonthQueryDto): Promise<{ students: number; sms: number }> {
    this.assertStaff(tenant);
    const sheet = await this.sheet(tenant, sectionId, query);
    if (!sheet.plan) throw new ConflictException({ message: 'Set the monthly fee first', code: FEES_ERRORS.NO_PLAN });
    const owing = sheet.rows.filter((row) => row.outstanding > 0);
    const organizationName = await this.orgSettings.organizationName(tenant.organizationId);
    const today = await this.today(tenant.organizationId);
    const classLabel = `${sheet.section.class_name} ${sheet.section.name}`.trim();
    let sms = 0;
    for (const row of owing) {
      const contacts = await this.guardians.contactsForStudent(tenant.organizationId, row.student.id);
      const ids = await this.notifications.enqueue(
        contacts.map(
          (guardian): OutboxMessage => ({
            eventType: NOTIFICATION_EVENTS.FEES_REMINDER,
            channel: NotificationChannelEnum.SMS,
            organizationId: tenant.organizationId,
            address: guardian.phone,
            recipientType: RecipientTypeEnum.GUARDIAN,
            recipientId: guardian.id,
            locale: guardian.locale,
            variables: {
              student_name: row.student.full_name,
              class_name: classLabel,
              amount: formatAmount(row.outstanding, guardian.locale),
              month: monthName(sheet.month, guardian.locale),
              organization_name: organizationName,
            },
            dedupeKey: `${NOTIFICATION_EVENTS.FEES_REMINDER}:${row.due_id}:${guardian.id}:${today}`,
          }),
        ),
      );
      sms += ids.length;
    }
    this.audit.record({
      action: AUDIT_ACTIONS.FEES_REMINDERS_SEND,
      organizationId: tenant.organizationId,
      actorId: userId,
      entityType: 'section',
      entityId: sectionId,
      after: { month: sheet.month, students: owing.length, sms },
    });
    return { students: owing.length, sms };
  }

  // ----------------------------------------------------------------- helpers

  private assertStaff(tenant: Tenant): void {
    if (tenant.viaEnrolment || ![OWNER, ADMIN, ASSISTANT].includes(tenant.memberRole)) {
      throw new ForbiddenException({ message: "Only the organisation's owners, admins and staff manage fees", code: FEES_ERRORS.STAFF_ONLY });
    }
  }

  private async today(organizationId: string): Promise<string> {
    return schoolDateIn(await this.orgSettings.timeZone(organizationId), new Date());
  }

  private async section(tenant: Tenant, sectionId: string): Promise<SectionEntity> {
    const [section] = await this.sections.findSectionsWithClasses(tenant.organizationId, [sectionId]);
    if (!section) throw new NotFoundException({ message: 'Section not found', code: FEES_ERRORS.SECTION_NOT_FOUND });
    return section;
  }

  private async withPlan(tenant: Tenant, sectionId: string): Promise<{ section: SectionEntity; plan: FeePlanEntity; today: string }> {
    const section = await this.section(tenant, sectionId);
    const plan = await this.plans.findOne({ where: { organization_id: tenant.organizationId, section_id: section.id } });
    if (!plan) throw new ConflictException({ message: 'Set the monthly fee first', code: FEES_ERRORS.NO_PLAN });
    return { section, plan, today: await this.today(tenant.organizationId) };
  }

  private assertMonth(plan: FeePlanEntity, month: string, today: string): void {
    if (month < plan.start_month || month > today.slice(0, 7)) {
      throw new BadRequestException({
        message: 'Fees can be seen from the first month of the plan until this month',
        code: FEES_ERRORS.MONTH_OUT_OF_RANGE,
        details: { start_month: plan.start_month, this_month: today.slice(0, 7) },
      });
    }
  }

  /** The month a sheet opens on after a change: this month, or the plan's first month if later. */
  private sheetMonth(plan: FeePlanEntity, today: string): string {
    return today.slice(0, 7) >= plan.start_month ? today.slice(0, 7) : plan.start_month;
  }

  private async assertStudentOf(organizationId: string, sectionId: string, studentId: string): Promise<void> {
    const roster = (await this.sections.activeStudentsOfSections(organizationId, [sectionId])).get(sectionId) ?? [];
    const due = await this.dues.findOne({ where: { organization_id: organizationId, section_id: sectionId, student_id: studentId } });
    if (!roster.some((row) => row.student_id === studentId) && !due) {
      throw new BadRequestException({ message: 'This student is not in the section', code: FEES_ERRORS.STUDENT_NOT_IN_SECTION });
    }
  }

  /**
   * Re-prices dues from `fromMonth` on that nothing was paid for yet, for one student or the whole
   * section, from the plan's amount and each student's active adjustment.
   */
  private async reprice(manager: EntityManager, organizationId: string, sectionId: string, studentId: string | null, fromMonth: string, plan: FeePlanEntity): Promise<void> {
    const dueRepo = manager.getRepository(FeeDueEntity);
    const open = await dueRepo.find({
      where: { organization_id: organizationId, section_id: sectionId, month: MoreThanOrEqual(fromMonth), paid: 0, ...(studentId ? { student_id: studentId } : {}) },
    });
    if (open.length === 0) return;
    const active = await manager.getRepository(FeeAdjustmentEntity).find({
      where: { organization_id: organizationId, section_id: sectionId, removed_at: IsNull(), student_id: In([...new Set(open.map((due) => due.student_id))]) },
    });
    const adjustmentOf = new Map(active.map((row) => [row.student_id, row]));
    for (const due of open) {
      const amount = plan.monthly_amount;
      const { discount, waived } = priceOf(amount, adjustmentOf.get(due.student_id));
      await dueRepo.update({ id: due.id }, { amount, discount, waived, due_date: dueDate(due.month, plan.due_day), updated_at: new Date() });
    }
  }

  /** Makes the month's missing dues (every active student who had joined by its end), then reads the sheet. */
  private async buildSheet(organizationId: string, section: SectionEntity, plan: FeePlanEntity, month: string, today: string): Promise<FeeSheet> {
    const timeZone = await this.orgSettings.timeZone(organizationId);
    const lastDay = monthEnd(month);
    const roster = ((await this.sections.activeStudentsOfSections(organizationId, [section.id])).get(section.id) ?? []).filter(
      (row) => schoolDateIn(timeZone, row.since) <= lastDay,
    );
    const existing = await this.dues.find({ where: { organization_id: organizationId, section_id: section.id, month } });
    const have = new Set(existing.map((due) => due.student_id));
    const missing = roster.filter((row) => !have.has(row.student_id));
    if (missing.length > 0) {
      const active = await this.adjustments.find({ where: { organization_id: organizationId, section_id: section.id, removed_at: IsNull(), student_id: In(missing.map((row) => row.student_id)) } });
      const adjustmentOf = new Map(active.map((row) => [row.student_id, row]));
      await this.dues
        .createQueryBuilder()
        .insert()
        .into(FeeDueEntity)
        .values(
          missing.map((row) => ({
            organization_id: organizationId,
            section_id: section.id,
            student_id: row.student_id,
            month,
            amount: plan.monthly_amount,
            ...priceOf(plan.monthly_amount, adjustmentOf.get(row.student_id)),
            due_date: dueDate(month, plan.due_day),
          })),
        )
        .orIgnore()
        .execute();
    }

    const dues = await this.dues.find({ where: { organization_id: organizationId, section_id: section.id, month }, relations: ['student'] });
    const [payments, adjustments] = await Promise.all([
      dues.length ? this.payments.find({ where: { due_id: In(dues.map((due) => due.id)) }, order: { created_at: 'ASC' } }) : Promise.resolve([] as FeePaymentEntity[]),
      this.adjustments.find({ where: { organization_id: organizationId, section_id: section.id, removed_at: IsNull() } }),
    ]);
    const rollOf = new Map(roster.map((row) => [row.student_id, row.roll_no]));
    const adjustmentOf = new Map(adjustments.map((row) => [row.student_id, row]));
    const rows = dues
      .map((due) =>
        rowView(
          due,
          payments.filter((payment) => payment.due_id === due.id),
          adjustmentOf.get(due.student_id),
          rollOf.get(due.student_id) ?? null,
          today,
        ),
      )
      .sort((a, b) => compareRoll(a.student.roll_no, b.student.roll_no) || a.student.full_name.localeCompare(b.student.full_name));
    return {
      section: sectionView(section),
      month,
      this_month: today.slice(0, 7),
      plan: planView(plan),
      due_date: dueDate(month, plan.due_day),
      rows,
      totals: totalsOf(rows),
    };
  }

  /** One due as a sheet row, after a payment or a void. */
  private async row(organizationId: string, dueId: string, today: string): Promise<FeeSheetRow> {
    const due = await this.dues.findOneOrFail({ where: { id: dueId, organization_id: organizationId }, relations: ['student'] });
    const [payments, adjustment, roster] = await Promise.all([
      this.payments.find({ where: { due_id: due.id }, order: { created_at: 'ASC' } }),
      this.adjustments.findOne({ where: { organization_id: organizationId, section_id: due.section_id, student_id: due.student_id, removed_at: IsNull() } }),
      this.sections.activeStudentsOfSections(organizationId, [due.section_id]),
    ]);
    const roll = (roster.get(due.section_id) ?? []).find((row) => row.student_id === due.student_id)?.roll_no ?? null;
    return rowView(due, payments, adjustment, roll, today);
  }
}

const sectionView = (section: SectionEntity) => ({ id: section.id, name: section.name, class_name: section.class?.class_name ?? '' });
const planView = (plan: FeePlanEntity) => ({ monthly_amount: plan.monthly_amount, due_day: plan.due_day, start_month: plan.start_month });
const pad2 = (value: number) => String(value).padStart(2, '0');
const dueDate = (month: string, day: number) => `${month}-${pad2(day)}`;
/** The last day of a "YYYY-MM" month, "YYYY-MM-DD". */
const monthEnd = (month: string) => {
  const [year, m] = month.split('-').map(Number);
  return `${month}-${pad2(new Date(Date.UTC(year, m, 0)).getUTCDate())}`;
};
const compareRoll = (a: string | null, b: string | null) => {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a.localeCompare(b, 'en', { numeric: true });
};

function rowView(due: FeeDueEntity, payments: FeePaymentEntity[], adjustment: FeeAdjustmentEntity | null | undefined, roll: string | null, today: string): FeeSheetRow {
  const net = round2(due.amount - due.discount);
  const outstanding = due.waived ? 0 : round2(Math.max(0, net - due.paid));
  const status = statusOf(due);
  return {
    student: { id: due.student_id, full_name: due.student?.full_name ?? '', roll_no: roll },
    due_id: due.id,
    amount: due.amount,
    discount: due.discount,
    net: due.waived ? 0 : net,
    paid: due.paid,
    outstanding,
    status,
    overdue: (status === 'UNPAID' || status === 'PARTIAL') && today > due.due_date,
    last_paid_on: due.last_paid_on,
    adjustment: adjustment ? { kind: adjustment.kind, value: adjustment.value, reason: adjustment.reason } : null,
    payments: payments.map((payment) => ({
      id: payment.id,
      amount: payment.amount,
      method: payment.method,
      paid_on: payment.paid_on,
      reference: payment.reference,
      note: payment.note,
      created_at: payment.created_at,
      voided: payment.voided_at ? { at: payment.voided_at, reason: payment.void_reason } : null,
    })),
  };
}

function totalsOf(rows: FeeSheetRow[]): FeeTotals {
  const totals = emptyTotals();
  for (const row of rows) {
    totals.students++;
    totals.expected = round2(totals.expected + row.net);
    totals.collected = round2(totals.collected + (row.status === 'WAIVED' ? 0 : row.paid));
    totals.outstanding = round2(totals.outstanding + row.outstanding);
    if (row.status === 'PAID') totals.paid++;
    else if (row.status === 'PARTIAL') totals.partial++;
    else if (row.status === 'UNPAID') totals.unpaid++;
    else totals.waived++;
    if (row.overdue) totals.overdue++;
  }
  return totals;
}

/** The month in the guardian's language, e.g. "December 2026" or "ডিসেম্বর ২০২৬". */
function monthName(month: string, locale: string): string {
  const [year, m] = month.split('-').map(Number);
  return new Intl.DateTimeFormat(locale === 'bn' ? 'bn-BD' : 'en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(year, m - 1, 1)));
}

function formatAmount(value: number, locale: string): string {
  return new Intl.NumberFormat(locale === 'bn' ? 'bn-BD' : 'en-IN', { maximumFractionDigits: 2 }).format(value);
}
