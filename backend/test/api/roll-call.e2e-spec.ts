import { DeepPartial } from 'typeorm';
import { GuardianEntity, GuardianRelationEnum } from '../../src/academics/entities/guardian.entity';
import { SectionEntity } from '../../src/academics/entities/section.entity';
import { AttendanceAlertsService } from '../../src/attendance/attendance-alerts.service';
import { AttendanceClock } from '../../src/attendance/attendance-clock';
import { AttendanceCorrectionEntity } from '../../src/attendance/entities/attendance-correction.entity';
import { AttendanceRecordEntity } from '../../src/attendance/entities/attendance-record.entity';
import { LeaveRequestEntity, LeaveStatusEnum } from '../../src/attendance/entities/leave-request.entity';
import { RollCall1756580000000 } from '../../src/migrations/1756580000000-RollCall';
import { AuditService } from '../../src/audit/audit.service';
import { AuditLogEntity } from '../../src/audit/entities/audit-log.entity';
import { ClassEntity } from '../../src/classes/entities/class.entity';
import { RolesEnum } from '../../src/common/enums/roles.enum';
import { NotificationOutboxEntity } from '../../src/notifications/entities/notification-outbox.entity';
import { OrganizationEntity } from '../../src/organizations/entities/organization.entity';
import { OrganizationMemberRoleEnum } from '../../src/organizations/enums/organization-member-role.enum';
import { UserEntity } from '../../src/user/entities/user.entity';
import { factories } from '../support/factories';
import { createTestApp, TestApp } from '../support/test-app';

type Row = { person: { id: string }; status: string; record: { status: string; source: string } | null; corrections: { reason: string; old_status: string; new_status: string }[] };
type Detail = {
  mode: string;
  can_take_roll_call: boolean;
  roll_call_taken: boolean;
  counts: { present: number; absent: number; leave: number; waiting: number };
  students: Row[];
  teachers: Row[];
};
type Body<T> = { payload: T; code?: string; details?: { missing?: string[]; unknown?: string[] } };

const SAT = 6;
const DATE = '2026-11-07';
/** Times in Dhaka (UTC+6) on a school date. */
const at = (date: string, time: string) => new Date(`${date}T${time}:00+06:00`).toISOString();

/** Teacher roll call (owner brief, 5 Dec 2026): a third attendance method per section. */
describe('roll call', () => {
  let t: TestApp;
  let make: ReturnType<typeof factories>;
  let clock: AttendanceClock;
  let admin: UserEntity;

  const orgSession = (user: UserEntity, organization: OrganizationEntity, role: OrganizationMemberRoleEnum) =>
    t.tokenFor(user, { session_mode: 'organization', context_type: 'organization', organization_id: organization.id, member_role: role });
  const call = <T>(method: string, path: string, token: string, body?: unknown) => t.api.request<Body<T>>(method, path, { token, body });
  const detail = (token: string, slotId: string, date = DATE) => call<Detail>('GET', `/attendance/sessions/${slotId}/${date}`, token);
  const rollCall = (token: string, slotId: string, marks: { student_id: string; status: string }[], date = DATE) =>
    call<Detail>('POST', `/attendance/sessions/${slotId}/${date}/roll-call`, token, { marks });
  const setNow = (iso: string) => jest.spyOn(clock, 'now').mockReturnValue(new Date(iso));
  const statusOf = (view: Detail, id: string) => view.students.find((row) => row.person.id === id) as Row;

  /** A school: Class 8 A (roll call) meets Saturdays 16:00–17:30 with a named teacher and two students, each with a guardian. */
  const school = async ({ mode = 'ROLL_CALL' } = {}) => {
    const owner = await make.teacher({ personal_teacher_enabled: false });
    const organization = await make.organization(owner);
    await t.api.request('PUT', `/subscriptions/admin/organizations/${organization.id}/overrides/attendance`, { body: { value: true }, token: t.tokenFor(admin) });
    const ownerToken = orgSession(owner, organization, OrganizationMemberRoleEnum.OWNER);
    const created = await call<{ id: string }>('POST', '/classes', ownerToken, { class_name: 'Class 8' });
    const classEntity = await t.dataSource.getRepository(ClassEntity).findOneByOrFail({ id: created.body.payload.id });
    const section = await t.dataSource.getRepository(SectionEntity).findOneByOrFail({ class_id: classEntity.id });
    const teacher = await make.teacher({ personal_teacher_enabled: false, full_name: 'Rina Akter' });
    await make.member(organization, teacher, OrganizationMemberRoleEnum.TEACHER);
    const student = async (name: string, roll: string, phone: string) => {
      const user = await make.student({ full_name: name });
      await make.member(organization, user, OrganizationMemberRoleEnum.STUDENT);
      const enrolment = await make.enrol(classEntity, user);
      await t.dataSource.query(`UPDATE enrolments SET joined_at = '2026-10-01T00:00:00Z', roll_no = $2 WHERE id = $1`, [enrolment.id, roll]);
      const guardian = await t.dataSource.getRepository(GuardianEntity).save({
        organization_id: organization.id,
        student_id: user.id,
        name: 'Guardian',
        relation: GuardianRelationEnum.MOTHER,
        phone,
        is_primary: true,
        sms_locale: 'en',
      } as DeepPartial<GuardianEntity>);
      return { user, guardian, token: orgSession(user, organization, OrganizationMemberRoleEnum.STUDENT) };
    };
    const rahim = await student('Rahim', '1', '01700000011');
    const karim = await student('Karim', '2', '01800000022');
    expect((await call('PUT', `/attendance/setup/sections/${section.id}/slots`, ownerToken, { slots: [{ day_of_week: SAT, start_time: '16:00', end_time: '17:30', teacher_id: teacher.id }] })).status).toBe(200);
    expect((await call('PATCH', `/attendance/setup/sections/${section.id}`, ownerToken, { mode })).status).toBe(200);
    await t.dataSource.query(`UPDATE routine_slots SET created_at = '2026-10-01 00:00:00' WHERE section_id = $1`, [section.id]);
    const [{ id: slotId }] = (await t.dataSource.query(`SELECT id FROM routine_slots WHERE section_id = $1 AND is_active = '1'`, [section.id])) as { id: string }[];
    return { owner, organization, ownerToken, teacher, teacherToken: orgSession(teacher, organization, OrganizationMemberRoleEnum.TEACHER), rahim, karim, section, slotId };
  };
  type School = Awaited<ReturnType<typeof school>>;
  const all = (s: School, karim = 'ABSENT') => [
    { student_id: s.rahim.user.id, status: 'PRESENT' },
    { student_id: s.karim.user.id, status: karim },
  ];

  beforeAll(async () => {
    t = await createTestApp();
    make = factories(t.dataSource);
    clock = t.app.get(AttendanceClock);
    admin = await make.user(RolesEnum.SUPER_ADMIN);
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterAll(async () => {
    await t.close();
  });

  it("refuses students' own check-in in a roll-call class", async () => {
    const s = await school();
    setNow(at(DATE, '16:05'));
    const refused = await call('POST', '/attendance/check-in', s.rahim.token, { slot_id: s.slotId });
    expect([refused.status, refused.body.code]).toEqual([409, 'ATTENDANCE_CHECKIN_ROLL_CALL']);
  });

  it('lets the teacher call the roll from the start of the class, saving every mark and the teacher as present', async () => {
    const s = await school();
    setNow(at(DATE, '10:00'));
    expect((await detail(s.teacherToken, s.slotId)).body.payload.can_take_roll_call).toBe(false);
    expect((await rollCall(s.teacherToken, s.slotId, all(s))).body.code).toBe('ATTENDANCE_ROLL_CALL_NOT_NOW');

    setNow(at(DATE, '16:05'));
    const before = (await detail(s.teacherToken, s.slotId)).body.payload;
    expect(before).toMatchObject({ mode: 'ROLL_CALL', can_take_roll_call: true, roll_call_taken: false, counts: { waiting: 2 } });

    const taken = await rollCall(s.teacherToken, s.slotId, all(s));
    expect(taken.status).toBe(201);
    const view = taken.body.payload;
    expect(view).toMatchObject({ roll_call_taken: true, counts: { present: 1, absent: 1, waiting: 0 } });
    expect(statusOf(view, s.rahim.user.id).record).toMatchObject({ status: 'PRESENT', source: 'ROLL_CALL' });
    expect(statusOf(view, s.karim.user.id).record).toMatchObject({ status: 'ABSENT', source: 'ROLL_CALL' });
    expect(view.teachers.find((row) => row.person.id === s.teacher.id)?.record).toMatchObject({ status: 'PRESENT', source: 'ROLL_CALL' });

    await t.app.get(AuditService).flush();
    const audit = await t.dataSource.getRepository(AuditLogEntity).findOneByOrFail({ action: 'attendance.roll_call', organization_id: s.organization.id });
    expect(audit.after).toMatchObject({ date: DATE, present: 1, absent: 1, leave: 0 });
  });

  it('needs every student of the class, and only them', async () => {
    const s = await school();
    setNow(at(DATE, '16:05'));
    const missing = await rollCall(s.teacherToken, s.slotId, [{ student_id: s.rahim.user.id, status: 'PRESENT' }]);
    expect([missing.status, missing.body.code, missing.body.details?.missing]).toEqual([400, 'ATTENDANCE_ROLL_CALL_INCOMPLETE', [s.karim.user.id]]);
    const stranger = await make.student();
    const unknown = await rollCall(s.teacherToken, s.slotId, [...all(s), { student_id: stranger.id, status: 'PRESENT' }]);
    expect(unknown.body.details?.unknown).toEqual([stranger.id]);
    // Late is not a roll-call mark.
    expect((await rollCall(s.teacherToken, s.slotId, all(s, 'LATE'))).status).toBe(400);
    expect(await t.dataSource.getRepository(AttendanceRecordEntity).countBy({ person_id: s.karim.user.id })).toBe(0);
  });

  it('lets the teacher change the roll the same day, with a trail; later only staff fill in a past day', async () => {
    const s = await school();
    setNow(at(DATE, '16:05'));
    await rollCall(s.teacherToken, s.slotId, all(s));
    setNow(at(DATE, '20:00'));
    const changed = (await rollCall(s.teacherToken, s.slotId, all(s, 'PRESENT'))).body.payload;
    const karim = statusOf(changed, s.karim.user.id);
    expect(karim.status).toBe('PRESENT');
    expect(karim.corrections).toEqual([expect.objectContaining({ reason: 'Roll call changed', old_status: 'ABSENT', new_status: 'PRESENT' })]);
    expect(await t.dataSource.getRepository(AttendanceCorrectionEntity).countBy({ organization_id: s.organization.id })).toBe(1);

    // The next day the teacher corrects with a reason instead; the owner may still fill in the roll.
    setNow(at('2026-11-08', '10:00'));
    expect((await rollCall(s.teacherToken, s.slotId, all(s))).body.code).toBe('ATTENDANCE_ROLL_CALL_NOT_NOW');
    expect((await rollCall(s.ownerToken, s.slotId, all(s))).status).toBe(201);
  });

  it('saves a student on approved leave as Leave without asking', async () => {
    const s = await school();
    await t.dataSource.getRepository(LeaveRequestEntity).save({
      organization_id: s.organization.id,
      person_id: s.karim.user.id,
      person_type: 'STUDENT',
      from_date: DATE,
      to_date: DATE,
      reason: 'Family event',
      status: LeaveStatusEnum.APPROVED,
      decided_at: new Date('2026-11-01T00:00:00Z'),
    } as DeepPartial<LeaveRequestEntity>);
    setNow(at(DATE, '16:05'));
    // Karim is not on the roll: sending him is refused, leaving him out is complete.
    expect((await rollCall(s.teacherToken, s.slotId, all(s))).body.details?.unknown).toEqual([s.karim.user.id]);
    const view = (await rollCall(s.teacherToken, s.slotId, [{ student_id: s.rahim.user.id, status: 'PRESENT' }])).body.payload;
    expect(statusOf(view, s.karim.user.id).record).toMatchObject({ status: 'LEAVE', source: 'ROLL_CALL' });
  });

  it('refuses a roll call in a self check-in class', async () => {
    const s = await school({ mode: 'SELF_CHECKIN' });
    setNow(at(DATE, '16:05'));
    expect((await rollCall(s.teacherToken, s.slotId, all(s))).body.code).toBe('ATTENDANCE_ROLL_CALL_NOT_ROLL_CALL');
  });

  it('marks nobody Absent until the roll is in, and the absence SMS waits for it', async () => {
    const s = await school();
    const alerts = t.app.get(AttendanceAlertsService);
    const absentSms = () => t.dataSource.getRepository(NotificationOutboxEntity).find({ where: { organization_id: s.organization.id, event_type: 'attendance.absent' } });

    // The day ends without a roll call: nobody is Absent, no SMS.
    setNow(at(DATE, '23:59'));
    await alerts.endOfDay();
    const waiting = (await detail(s.ownerToken, s.slotId)).body.payload;
    expect(statusOf(waiting, s.karim.user.id).status).toBe('NOT_RECORDED');
    expect(await absentSms()).toEqual([]);

    // The owner fills it in the next morning: Karim's guardian is told once.
    setNow(at('2026-11-08', '09:00'));
    expect((await rollCall(s.ownerToken, s.slotId, all(s))).status).toBe(201);
    expect((await absentSms()).map((row) => row.recipient_id)).toEqual([s.karim.guardian.id]);
    await rollCall(s.ownerToken, s.slotId, all(s));
    expect(await absentSms()).toHaveLength(1);
  });

  it('migration: adds the roll-call values, safely twice', async () => {
    const runner = t.dataSource.createQueryRunner();
    try {
      await new RollCall1756580000000().up(runner);
      await new RollCall1756580000000().up(runner);
      const [row] = await runner.query(`SELECT 'ROLL_CALL'::section_attendance_mode::text AS mode, 'ROLL_CALL'::attendance_record_source::text AS source`);
      expect(row).toEqual({ mode: 'ROLL_CALL', source: 'ROLL_CALL' });
    } finally {
      await runner.release();
    }
  });
});
