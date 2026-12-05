import { DeepPartial } from 'typeorm';
import { GuardianEntity, GuardianRelationEnum } from '../../src/academics/entities/guardian.entity';
import { SectionEntity } from '../../src/academics/entities/section.entity';
import { AuditService } from '../../src/audit/audit.service';
import { AuditLogEntity } from '../../src/audit/entities/audit-log.entity';
import { ClassEntity } from '../../src/classes/entities/class.entity';
import { RolesEnum } from '../../src/common/enums/roles.enum';
import { schoolDateIn } from '../../src/common/utils/school-date.util';
import { FeePaymentEntity } from '../../src/fees/entities/fee-payment.entity';
import { Fees1756590000000 } from '../../src/migrations/1756590000000-Fees';
import { NotificationOutboxEntity } from '../../src/notifications/entities/notification-outbox.entity';
import { OrganizationEntity } from '../../src/organizations/entities/organization.entity';
import { OrganizationMemberRoleEnum } from '../../src/organizations/enums/organization-member-role.enum';
import { UserEntity } from '../../src/user/entities/user.entity';
import { factories } from '../support/factories';
import { createTestApp, TestApp } from '../support/test-app';

type Row = {
  student: { id: string; full_name: string; roll_no: string | null };
  due_id: string;
  amount: number;
  discount: number;
  net: number;
  paid: number;
  outstanding: number;
  status: string;
  overdue: boolean;
  adjustment: { kind: string; value: number | null } | null;
  payments: { id: string; amount: number; method: string; voided: { reason: string } | null }[];
};
type Totals = { students: number; expected: number; collected: number; outstanding: number; paid: number; partial: number; unpaid: number; waived: number; overdue: number };
type Sheet = { month: string; plan: { monthly_amount: number; due_day: number; start_month: string } | null; due_date: string | null; rows: Row[]; totals: Totals };
type Body<T> = { payload: T; code?: string; details?: { outstanding?: number } };

/** Monthly fee collection (owner brief, 5 Dec 2026). */
describe('fees API', () => {
  let t: TestApp;
  let make: ReturnType<typeof factories>;
  let admin: UserEntity;
  // The real month: dues are made up to this month, so the tests use it rather than a fixed date.
  const today = schoolDateIn('Asia/Dhaka', new Date());
  const thisMonth = today.slice(0, 7);

  const orgSession = (user: UserEntity, organization: OrganizationEntity, role: OrganizationMemberRoleEnum) =>
    t.tokenFor(user, { session_mode: 'organization', context_type: 'organization', organization_id: organization.id, member_role: role });
  const call = <T>(method: string, path: string, token: string, body?: unknown) => t.api.request<Body<T>>(method, path, { token, body });
  const sheet = (token: string, sectionId: string, month = thisMonth) => call<Sheet>('GET', `/fees/sections/${sectionId}?month=${month}`, token);
  const rowOf = (view: Sheet, studentId: string) => view.rows.find((row) => row.student.id === studentId) as Row;

  /** A school with fees on: Class 6 A with three students (Rahim, Karim, Sumi), each with a guardian. */
  const school = async ({ fees = true } = {}) => {
    const owner = await make.teacher({ personal_teacher_enabled: false });
    const organization = await make.organization(owner);
    if (fees) await t.api.request('PUT', `/subscriptions/admin/organizations/${organization.id}/overrides/fees`, { body: { value: true }, token: t.tokenFor(admin) });
    const ownerToken = orgSession(owner, organization, OrganizationMemberRoleEnum.OWNER);
    const created = await call<{ id: string }>('POST', '/classes', ownerToken, { class_name: 'Class 6' });
    const classEntity = await t.dataSource.getRepository(ClassEntity).findOneByOrFail({ id: created.body.payload.id });
    const section = await t.dataSource.getRepository(SectionEntity).findOneByOrFail({ class_id: classEntity.id });
    const student = async (name: string, roll: string, phone: string) => {
      const user = await make.student({ full_name: name });
      await make.member(organization, user, OrganizationMemberRoleEnum.STUDENT);
      const enrolment = await make.enrol(classEntity, user);
      await t.dataSource.query(`UPDATE enrolments SET joined_at = '2026-01-01T00:00:00Z', roll_no = $2 WHERE id = $1`, [enrolment.id, roll]);
      const guardian = await t.dataSource.getRepository(GuardianEntity).save({
        organization_id: organization.id,
        student_id: user.id,
        name: 'Guardian',
        relation: GuardianRelationEnum.FATHER,
        phone,
        is_primary: true,
        sms_locale: 'bn',
      } as DeepPartial<GuardianEntity>);
      return { user, guardian };
    };
    const rahim = await student('Rahim', '1', '01700000101');
    const karim = await student('Karim', '2', '01700000102');
    const sumi = await student('Sumi', '3', '01700000103');
    const teacher = await make.teacher({ personal_teacher_enabled: false });
    await make.member(organization, teacher, OrganizationMemberRoleEnum.TEACHER);
    const staff = await make.teacher({ personal_teacher_enabled: false });
    await make.member(organization, staff, OrganizationMemberRoleEnum.ASSISTANT);
    return {
      organization,
      ownerToken,
      staffToken: orgSession(staff, organization, OrganizationMemberRoleEnum.ASSISTANT),
      teacherToken: orgSession(teacher, organization, OrganizationMemberRoleEnum.TEACHER),
      studentToken: orgSession(rahim.user, organization, OrganizationMemberRoleEnum.STUDENT),
      section,
      rahim,
      karim,
      sumi,
    };
  };
  type School = Awaited<ReturnType<typeof school>>;
  const withPlan = async (s: School, amount = 1500) => {
    const saved = await call<Sheet>('PUT', `/fees/sections/${s.section.id}/plan`, s.ownerToken, { monthly_amount: amount, due_day: 10, start_month: thisMonth });
    expect(saved.status).toBe(200);
    return saved.body.payload;
  };

  beforeAll(async () => {
    t = await createTestApp();
    make = factories(t.dataSource);
    admin = await make.user(RolesEnum.SUPER_ADMIN);
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterAll(async () => {
    await t.close();
  });

  it('is an optional feature: refused until switched on, and only for owners, admins and staff', async () => {
    const off = await school({ fees: false });
    expect((await sheet(off.ownerToken, off.section.id)).body.code).toBe('FEATURE_NOT_IN_PLAN');
    const s = await school();
    expect((await sheet(s.teacherToken, s.section.id)).body.code).toBe('FEES_STAFF_ONLY');
    expect((await sheet(s.studentToken, s.section.id)).status).toBe(403);
    expect((await sheet(s.staffToken, s.section.id)).status).toBe(200);
  });

  it("makes a month's sheet for every student from the section's monthly fee, with the totals", async () => {
    const s = await school();
    const before = (await sheet(s.ownerToken, s.section.id)).body.payload;
    expect(before).toMatchObject({ plan: null, rows: [] });

    const view = await withPlan(s);
    expect(view).toMatchObject({ month: thisMonth, plan: { monthly_amount: 1500, due_day: 10 }, due_date: `${thisMonth}-10` });
    expect(view.rows.map((row) => [row.student.roll_no, row.student.full_name, row.net, row.status])).toEqual([
      ['1', 'Rahim', 1500, 'UNPAID'],
      ['2', 'Karim', 1500, 'UNPAID'],
      ['3', 'Sumi', 1500, 'UNPAID'],
    ]);
    expect(view.totals).toMatchObject({ students: 3, expected: 4500, collected: 0, outstanding: 4500, unpaid: 3 });
    // Opening it again makes nothing twice.
    expect((await sheet(s.ownerToken, s.section.id)).body.payload.rows).toHaveLength(3);
    // No months before the plan, nor after this month.
    const [year, month] = thisMonth.split('-').map(Number);
    const next = month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, '0')}`;
    expect((await sheet(s.ownerToken, s.section.id, next)).body.code).toBe('FEES_MONTH_OUT_OF_RANGE');
  });

  it('records part and full payments, refuses paying more than is owed, and voids a mistake with a reason', async () => {
    const s = await school();
    const view = await withPlan(s);
    const rahim = rowOf(view, s.rahim.user.id);
    const pay = (dueId: string, amount: number, method = 'CASH') => call<Row>('POST', `/fees/dues/${dueId}/payments`, s.staffToken, { amount, method, reference: 'Receipt 12' });

    const part = await pay(rahim.due_id, 500, 'BKASH');
    expect(part.status).toBe(201);
    expect(part.body.payload).toMatchObject({ paid: 500, outstanding: 1000, status: 'PARTIAL' });
    const tooMuch = await pay(rahim.due_id, 1200);
    expect([tooMuch.status, tooMuch.body.code, tooMuch.body.details?.outstanding]).toEqual([409, 'FEES_OVERPAYMENT', 1000]);
    expect((await pay(rahim.due_id, 1000)).body.payload).toMatchObject({ paid: 1500, outstanding: 0, status: 'PAID' });

    const karim = rowOf(view, s.karim.user.id);
    const mistake = (await pay(karim.due_id, 1500)).body.payload.payments[0];
    expect((await call('POST', `/fees/payments/${mistake.id}/void`, s.ownerToken, { reason: '' })).status).toBe(400);
    const voided = await call<Row>('POST', `/fees/payments/${mistake.id}/void`, s.ownerToken, { reason: 'Recorded for the wrong student' });
    expect(voided.body.payload).toMatchObject({ paid: 0, status: 'UNPAID' });
    expect(voided.body.payload.payments[0].voided).toMatchObject({ reason: 'Recorded for the wrong student' });
    expect((await call('POST', `/fees/payments/${mistake.id}/void`, s.ownerToken, { reason: 'Again' })).body.code).toBe('FEES_PAYMENT_VOIDED');
    // Kept, not deleted.
    expect(await t.dataSource.getRepository(FeePaymentEntity).countBy({ due_id: karim.due_id })).toBe(1);

    const totals = (await sheet(s.ownerToken, s.section.id)).body.payload.totals;
    expect(totals).toMatchObject({ expected: 4500, collected: 1500, outstanding: 3000, paid: 1, unpaid: 2 });

    await t.app.get(AuditService).flush();
    const actions = (await t.dataSource.getRepository(AuditLogEntity).findBy({ organization_id: s.organization.id })).map((row) => row.action).sort();
    expect(actions).toEqual(expect.arrayContaining(['fees.plan_save', 'fees.payment_record', 'fees.payment_void']));
  });

  it('gives discounts and waivers, and re-prices months nothing was paid for yet', async () => {
    const s = await school();
    await withPlan(s);
    const adjust = (studentId: string, body: unknown) => call<Sheet>('PUT', `/fees/sections/${s.section.id}/students/${studentId}/adjustment`, s.ownerToken, body);
    expect((await adjust(s.rahim.user.id, { kind: 'DISCOUNT_PERCENT', value: 120 })).status).toBe(400);
    expect(rowOf((await adjust(s.rahim.user.id, { kind: 'DISCOUNT_AMOUNT', value: 300, reason: 'Sibling' })).body.payload, s.rahim.user.id)).toMatchObject({
      discount: 300,
      net: 1200,
      adjustment: { kind: 'DISCOUNT_AMOUNT', value: 300 },
    });
    const waived = (await adjust(s.sumi.user.id, { kind: 'WAIVER', reason: 'Scholarship' })).body.payload;
    expect(rowOf(waived, s.sumi.user.id)).toMatchObject({ net: 0, outstanding: 0, status: 'WAIVED' });
    expect(waived.totals).toMatchObject({ expected: 2700, waived: 1 });
    expect((await call('POST', `/fees/dues/${rowOf(waived, s.sumi.user.id).due_id}/payments`, s.ownerToken, { amount: 100, method: 'CASH' })).body.code).toBe('FEES_WAIVED');

    // A month already paid into keeps its price when the fee changes; the others follow it.
    await call('POST', `/fees/dues/${rowOf(waived, s.karim.user.id).due_id}/payments`, s.ownerToken, { amount: 1500, method: 'CASH' });
    const raised = (await call<Sheet>('PUT', `/fees/sections/${s.section.id}/plan`, s.ownerToken, { monthly_amount: 2000 })).body.payload;
    expect(rowOf(raised, s.karim.user.id)).toMatchObject({ amount: 1500, status: 'PAID' });
    expect(rowOf(raised, s.rahim.user.id)).toMatchObject({ amount: 2000, discount: 300, net: 1700 });

    const removed = (await call<Sheet>('DELETE', `/fees/sections/${s.section.id}/students/${s.sumi.user.id}/adjustment`, s.ownerToken)).body.payload;
    expect(rowOf(removed, s.sumi.user.id)).toMatchObject({ net: 2000, status: 'UNPAID', adjustment: null });
  });

  it("texts the guardians of students who still owe, in their language, once a day", async () => {
    const s = await school();
    const view = await withPlan(s);
    await call('POST', `/fees/dues/${rowOf(view, s.rahim.user.id).due_id}/payments`, s.ownerToken, { amount: 1500, method: 'CASH' });
    const sent = await call<{ students: number; sms: number }>('POST', `/fees/sections/${s.section.id}/reminders?month=${thisMonth}`, s.staffToken);
    expect(sent.body.payload).toEqual({ students: 2, sms: 2 });
    const rows = await t.dataSource.getRepository(NotificationOutboxEntity).find({ where: { organization_id: s.organization.id, event_type: 'fees.reminder' } });
    expect(rows.map((row) => row.recipient_id).sort()).toEqual([s.karim.guardian.id, s.sumi.guardian.id].sort());
    expect(rows.every((row) => row.channel === 'SMS' && row.locale === 'bn')).toBe(true);
    // Pressing it again the same day sends nothing more.
    await call('POST', `/fees/sections/${s.section.id}/reminders?month=${thisMonth}`, s.staffToken);
    expect(await t.dataSource.getRepository(NotificationOutboxEntity).countBy({ organization_id: s.organization.id, event_type: 'fees.reminder' })).toBe(2);
  });

  it("lists every section with its fee and the month's totals", async () => {
    const s = await school();
    const before = (await call<{ sections: { section: { id: string }; plan: unknown; totals: Totals | null }[] }>('GET', `/fees?month=${thisMonth}`, s.ownerToken)).body.payload;
    expect(before.sections.find((row) => row.section.id === s.section.id)).toMatchObject({ plan: null, totals: null });
    await withPlan(s, 1000);
    const after = (await call<{ sections: { section: { id: string }; totals: Totals | null }[]; totals: Totals }>('GET', `/fees?month=${thisMonth}`, s.ownerToken)).body.payload;
    expect(after.sections.find((row) => row.section.id === s.section.id)?.totals).toMatchObject({ students: 3, expected: 3000 });
    expect(after.totals).toMatchObject({ expected: 3000, outstanding: 3000 });
  });

  it("never shows another organisation's sheet", async () => {
    const s = await school();
    const other = await school();
    expect((await sheet(other.ownerToken, s.section.id)).body.code).toBe('FEES_SECTION_NOT_FOUND');
    const view = await withPlan(s);
    expect((await call('POST', `/fees/dues/${view.rows[0].due_id}/payments`, other.ownerToken, { amount: 10, method: 'CASH' })).body.code).toBe('FEES_DUE_NOT_FOUND');
  });

  it('migration: makes the tables, safely twice, and drops them', async () => {
    const migration = new Fees1756590000000();
    const runner = t.dataSource.createQueryRunner();
    const tables = async () =>
      (await runner.query(`SELECT table_name FROM information_schema.tables WHERE table_name LIKE 'fee\\_%' ORDER BY 1`)).map((r: { table_name: string }) => r.table_name);
    try {
      await migration.down(runner);
      expect(await tables()).toEqual([]);
      await migration.up(runner);
      await migration.up(runner);
      expect(await tables()).toEqual(['fee_adjustments', 'fee_dues', 'fee_payments', 'fee_plans']);
    } finally {
      await runner.release();
    }
  });
});
