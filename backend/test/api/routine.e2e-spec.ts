import { DeepPartial } from 'typeorm';
import { AcademicSessionEntity, AcademicSessionStatusEnum } from '../../src/academics/entities/academic-session.entity';
import { SectionEntity } from '../../src/academics/entities/section.entity';
import { AuditService } from '../../src/audit/audit.service';
import { AuditLogEntity } from '../../src/audit/entities/audit-log.entity';
import { RoutineSlotEntity } from '../../src/calendar/entities/routine-slot.entity';
import { RolesEnum } from '../../src/common/enums/roles.enum';
import { OrganizationMemberRoleEnum } from '../../src/organizations/enums/organization-member-role.enum';
import { SubjectEntity } from '../../src/subjects/entities/subject.entity';
import { UserEntity } from '../../src/user/entities/user.entity';
import { factories } from '../support/factories';
import { createTestApp, TestApp } from '../support/test-app';

type Body<T> = { payload: T; code?: string; message?: string; details?: Record<string, unknown> };
type Clash = { kind: 'TEACHER' | 'ROOM'; slot_id: string; section: { id: string; name: string; class_name: string | null } };
type Slot = {
  id: string;
  section: { id: string; name: string; class_name: string | null };
  subject: { offering_id: string; name: string } | null;
  teacher: { id: string; full_name: string } | null;
  room: string | null;
  day_of_week: number;
  start_time: string;
  end_time: string;
  clashes: Clash[];
};
type Routine = {
  session: { id: string };
  can_manage: boolean;
  sections: { id: string; name: string; class_name: string | null }[];
  subject_classes: { offering_id: string; section_id: string; subject: { name: string }; teacher_ids: string[] }[];
  rooms: string[];
  slots: Slot[];
};

/**
 * The weekly class routine (P5-04 part 1, CAL-01, CAL-02): owners, admins and assistants build it
 * slot by slot with a subject, teacher and room; a section never has two classes at once; a teacher
 * or room booked twice is a clash the admin must confirm, and the grid then marks it. Everyone sees
 * their own routine.
 */
describe('routine API', () => {
  let t: TestApp;
  let make: ReturnType<typeof factories>;
  let admin: UserEntity;

  const call = <T>(method: string, path: string, token: string, body?: unknown) => t.api.request<Body<T>>(method, path, { token, body });
  const slots = () => t.dataSource.getRepository(RoutineSlotEntity);

  /** Class 6 with sections A and B, each with Math (Rina teaches A's), a student in A, and the calendar feature. */
  const school = async ({ calendarOn = true, attendanceOn = true } = {}) => {
    const owner = await make.teacher({ personal_teacher_enabled: false });
    const organization = await make.organization(owner);
    const token = (user: UserEntity, role: OrganizationMemberRoleEnum) =>
      t.tokenFor(user, { session_mode: 'organization', context_type: 'organization', organization_id: organization.id, member_role: role });
    const ownerToken = token(owner, OrganizationMemberRoleEnum.OWNER);
    const features = [...(calendarOn ? ['calendar'] : []), ...(attendanceOn ? ['attendance'] : [])];
    for (const feature of features) {
      const enabled = await t.api.request('PUT', `/subscriptions/admin/organizations/${organization.id}/overrides/${feature}`, {
        body: { value: true, reason: 'P5-04 test' },
        token: t.tokenFor(admin),
      });
      expect(enabled.status).toBe(200);
    }
    const math = await t.dataSource.getRepository(SubjectEntity).save({ name: 'Math', code: 'MTH', organization_id: organization.id } as DeepPartial<SubjectEntity>);
    const classId = (await call<{ id: string }>('POST', '/classes', ownerToken, { class_name: 'Class 6' })).body.payload.id;
    await call('POST', `/classes/${classId}/subjects`, ownerToken, { subject_id: math.id });
    const student = await make.student({ full_name: 'Mitu' });
    await call('POST', `/classes/${classId}/students`, ownerToken, { students: [student.email] });
    expect((await call('POST', `/classes/${classId}/sections`, ownerToken, { name: 'B', shift: 'DAY' })).status).toBe(201);
    const sections = (await call<{ id: string; name: string }[]>('GET', `/classes/${classId}/sections`, ownerToken)).body.payload;
    const a = sections.find((s) => s.name === 'A')!.id;
    const b = sections.find((s) => s.name === 'B')!.id;
    const mathOf = async (sectionId: string) =>
      (await call<{ id: string; subject: { id: string } }[]>('GET', `/sections/${sectionId}/offerings`, ownerToken)).body.payload.find((o) => o.subject.id === math.id)!.id;
    const [mathA, mathB] = [await mathOf(a), await mathOf(b)];
    const rina = await make.teacher({ full_name: 'Rina' });
    const karim = await make.teacher({ full_name: 'Karim' });
    for (const teacher of [rina, karim]) await make.member(organization, teacher, OrganizationMemberRoleEnum.TEACHER);
    await call('PUT', `/offerings/${mathA}/teachers`, ownerToken, { teacher_ids: [rina.id] });
    return {
      organization,
      ownerToken,
      rina,
      karim,
      rinaToken: token(rina, OrganizationMemberRoleEnum.TEACHER),
      karimToken: token(karim, OrganizationMemberRoleEnum.TEACHER),
      student,
      studentToken: token(student, OrganizationMemberRoleEnum.STUDENT),
      a,
      b,
      mathA,
      mathB,
    };
  };

  beforeAll(async () => {
    t = await createTestApp();
    make = factories(t.dataSource);
    admin = await make.user(RolesEnum.SUPER_ADMIN);
  });

  afterAll(async () => {
    await t.close();
  });

  it('builds the routine slot by slot and shows each person their own routine', async () => {
    const s = await school();
    const added = await call<Slot>('POST', '/routine/slots', s.ownerToken, {
      section_id: s.a,
      offering_id: s.mathA,
      teacher_id: s.rina.id,
      room: '  Room   201 ',
      day_of_week: 6,
      start_time: '10:00',
      end_time: '10:45',
    });
    expect(added.status).toBe(201);
    expect(added.body.payload).toMatchObject({
      section: { id: s.a, name: 'A', class_name: 'Class 6' },
      subject: { offering_id: s.mathA, name: 'Math' },
      teacher: { id: s.rina.id, full_name: 'Rina' },
      room: 'Room 201',
      day_of_week: 6,
      start_time: '10:00',
      end_time: '10:45',
      clashes: [],
    });

    const routine = await call<Routine>('GET', '/routine', s.ownerToken);
    expect(routine.status).toBe(200);
    expect(routine.body.payload.can_manage).toBe(true);
    expect(routine.body.payload.sections.map((x) => x.name)).toEqual(['A', 'B']);
    expect(routine.body.payload.subject_classes).toEqual(
      expect.arrayContaining([{ offering_id: s.mathA, section_id: s.a, subject: expect.objectContaining({ name: 'Math' }), teacher_ids: [s.rina.id] }]),
    );
    expect(routine.body.payload.rooms).toEqual(['Room 201']);
    expect(routine.body.payload.slots.map((x) => x.id)).toEqual([added.body.payload.id]);

    // Teachers read the routine but can't change it; students only see their own.
    const asTeacher = await call<Routine>('GET', '/routine', s.karimToken);
    expect(asTeacher.status).toBe(200);
    expect(asTeacher.body.payload.can_manage).toBe(false);
    expect((await call('POST', '/routine/slots', s.rinaToken, { section_id: s.b, day_of_week: 1, start_time: '09:00', end_time: '09:45' })).status).toBe(403);
    // Students read the routine of their own section only, and change nothing.
    const asStudent = (await call<Routine & { editable_section_ids: string[] }>('GET', '/routine', s.studentToken)).body.payload;
    expect(asStudent.sections.map((x) => x.id)).toEqual([s.a]);
    expect(asStudent.slots.map((x) => x.id)).toEqual([added.body.payload.id]);
    expect([asStudent.can_manage, asStudent.editable_section_ids]).toEqual([false, []]);

    // The subject shows wherever the class does: Class attendance and the student's month.
    // A Saturday two weeks or more ahead of the real date: the slot exists before that class starts
    // (a fixed date broke on that very day, once the class had started before the slot was added).
    const ahead = new Date(Date.now() + 14 * 86_400_000);
    ahead.setUTCDate(ahead.getUTCDate() + ((6 - ahead.getUTCDay() + 7) % 7));
    const saturday = ahead.toISOString().slice(0, 10);
    const day = await call<{ sessions: { slot_id: string; subject: { name: string } | null }[] }>('GET', `/attendance/sessions?date=${saturday}`, s.ownerToken);
    expect(day.body.payload.sessions.find((x) => x.slot_id === added.body.payload.id)?.subject).toMatchObject({ name: 'Math' });
    const month = await call<{ days: { date: string; classes: { slot_id: string; subject: { name: string } | null }[] }[] }>('GET', `/attendance/me/calendar?month=${saturday.slice(0, 7)}`, s.studentToken);
    expect(month.body.payload.days.find((d) => d.date === saturday)?.classes[0]?.subject).toMatchObject({ name: 'Math' });
  });

  it('lists everyone who teaches: subject teachers and teachers named on a period', async () => {
    const s = await school();
    const teachersOf = async (token: string) => (await call<{ teachers: { id: string; full_name: string }[] }>('GET', '/routine', token)).body.payload.teachers;
    // Rina teaches Math in A (the Subject teachers page), with no period yet.
    expect(await teachersOf(s.ownerToken)).toEqual([{ id: s.rina.id, full_name: 'Rina' }]);
    // Karim is named on a period of B without being its subject teacher.
    expect((await call('POST', '/routine/slots', s.ownerToken, { section_id: s.b, offering_id: s.mathB, teacher_id: s.karim.id, day_of_week: 1, start_time: '09:00', end_time: '09:45' })).status).toBe(201);
    expect(await teachersOf(s.rinaToken)).toEqual([
      { id: s.karim.id, full_name: 'Karim' },
      { id: s.rina.id, full_name: 'Rina' },
    ]);
    // A student sees only their own sections' teachers.
    expect(await teachersOf(s.studentToken)).toEqual([{ id: s.rina.id, full_name: 'Rina' }]);
  });

  it("gives each section's own room, the default for its new periods (not shown to students)", async () => {
    const s = await school();
    expect((await call('PATCH', `/sections/${s.a}`, s.ownerToken, { room: 'Room 101' })).status).toBe(200);
    const sections = async (token: string) => (await call<{ sections: { id: string; room: string | null }[] }>('GET', '/routine', token)).body.payload.sections;
    expect((await sections(s.ownerToken)).find((x) => x.id === s.a)?.room).toBe('Room 101');
    expect((await sections(s.studentToken)).find((x) => x.id === s.a)?.room).toBeNull();
  });

  it('refuses two classes of one section at once, and asks to confirm a teacher or room booked twice, then marks it', async () => {
    const s = await school();
    const first = await call<Slot>('POST', '/routine/slots', s.ownerToken, {
      section_id: s.a,
      teacher_id: s.rina.id,
      room: 'Lab',
      day_of_week: 1,
      start_time: '09:00',
      end_time: '10:00',
    });
    expect(first.status).toBe(201);

    const sameSection = await call('POST', '/routine/slots', s.ownerToken, { section_id: s.a, day_of_week: 1, start_time: '09:30', end_time: '10:30' });
    expect(sameSection.status).toBe(400);
    expect(sameSection.body.code).toBe('SCHEDULE_OVERLAP');

    // Section B at an overlapping time with the same teacher and the same room (any case).
    const clashing = { section_id: s.b, teacher_id: s.rina.id, room: 'LAB', day_of_week: 1, start_time: '09:45', end_time: '10:30' };
    const refused = await call<null>('POST', '/routine/slots', s.ownerToken, clashing);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('ROUTINE_CLASH');
    expect((refused.body.details as { clashes: Clash[] }).clashes).toEqual([
      expect.objectContaining({ kind: 'TEACHER', slot_id: first.body.payload.id, section: { id: s.a, name: 'A', class_name: 'Class 6' } }),
      expect.objectContaining({ kind: 'ROOM', slot_id: first.body.payload.id }),
    ]);
    expect(await slots().countBy({ section_id: s.b })).toBe(0);

    // Back to back is not a clash.
    expect((await call('POST', '/routine/slots', s.ownerToken, { ...clashing, start_time: '10:00', end_time: '10:45' })).status).toBe(201);

    const saved = await call<Slot>('POST', '/routine/slots', s.ownerToken, { ...clashing, day_of_week: 1, start_time: '09:15', end_time: '09:50', confirm_clashes: true });
    expect(saved.status).toBe(201);
    expect(saved.body.payload.clashes.map((c) => c.kind)).toEqual(['TEACHER', 'ROOM']);
    const grid = (await call<Routine>('GET', '/routine', s.ownerToken)).body.payload;
    expect(grid.slots.find((x) => x.id === first.body.payload.id)!.clashes).toEqual([
      expect.objectContaining({ kind: 'TEACHER', slot_id: saved.body.payload.id }),
      expect.objectContaining({ kind: 'ROOM', slot_id: saved.body.payload.id }),
    ]);

    // Class setup can still save section B's schedule with the confirmed clash in it (only new slots are checked).
    const setup = (await call<{ sections: { id: string; slots: unknown[] }[] }>('GET', '/attendance/setup', s.ownerToken)).body.payload;
    const bSlots = setup.sections.find((x) => x.id === s.b)!.slots;
    expect((await call('PUT', `/attendance/setup/sections/${s.b}/slots`, s.ownerToken, { slots: bSlots })).status).toBe(200);
  });

  it('changes a slot in place, or as a new row when the time moves; removing keeps the row; every change is in the activity log', async () => {
    const s = await school();
    const added = (await call<Slot>('POST', '/routine/slots', s.ownerToken, { section_id: s.a, offering_id: s.mathA, day_of_week: 2, start_time: '11:00', end_time: '11:45' })).body.payload;

    const roomOnly = await call<Slot>('PATCH', `/routine/slots/${added.id}`, s.ownerToken, { room: 'Room 5', teacher_id: s.karim.id });
    expect(roomOnly.status).toBe(200);
    expect(roomOnly.body.payload).toMatchObject({ id: added.id, room: 'Room 5', teacher: { id: s.karim.id }, subject: { offering_id: s.mathA } });

    const moved = await call<Slot>('PATCH', `/routine/slots/${added.id}`, s.ownerToken, { start_time: '12:00', end_time: '12:45' });
    expect(moved.status).toBe(200);
    expect(moved.body.payload.id).not.toBe(added.id);
    expect(moved.body.payload).toMatchObject({ room: 'Room 5', teacher: { id: s.karim.id }, start_time: '12:00', end_time: '12:45' });
    const old = await slots().findOneByOrFail({ id: added.id });
    expect(Number(old.is_active)).toBe(0);
    expect(old.removed_at).not.toBeNull();

    const removed = await call('DELETE', `/routine/slots/${moved.body.payload.id}`, s.ownerToken);
    expect(removed.status).toBe(200);
    expect(Number((await slots().findOneByOrFail({ id: moved.body.payload.id })).is_active)).toBe(0);
    expect((await call<Routine>('GET', '/routine', s.ownerToken)).body.payload.slots).toEqual([]);
    expect((await call('PATCH', `/routine/slots/${moved.body.payload.id}`, s.ownerToken, { room: 'X' })).status).toBe(404);

    await t.app.get(AuditService).flush();
    const actions = (await t.dataSource.getRepository(AuditLogEntity).find({ where: { organization_id: s.organization.id }, order: { created_at: 'ASC' } }))
      .map((row) => row.action)
      .filter((action) => action.startsWith('routine.'));
    expect(actions).toEqual(['routine.add', 'routine.change', 'routine.change', 'routine.remove']);
  });

  it("refuses another section's subject, a non-teacher, bad times, and works only with the calendar feature", async () => {
    const s = await school();
    const wrongSubject = await call('POST', '/routine/slots', s.ownerToken, { section_id: s.a, offering_id: s.mathB, day_of_week: 3, start_time: '09:00', end_time: '09:45' });
    expect(wrongSubject.status).toBe(400);
    expect(wrongSubject.body.code).toBe('ROUTINE_SUBJECT_INVALID');
    const notTeacher = await call('POST', '/routine/slots', s.ownerToken, { section_id: s.a, teacher_id: s.student.id, day_of_week: 3, start_time: '09:00', end_time: '09:45' });
    expect(notTeacher.status).toBe(400);
    expect(notTeacher.body.code).toBe('ROUTINE_TEACHER_INVALID');
    const backwards = await call('POST', '/routine/slots', s.ownerToken, { section_id: s.a, day_of_week: 3, start_time: '10:00', end_time: '09:00' });
    expect(backwards.status).toBe(400);
    expect(backwards.body.code).toBe('SCHEDULE_TIME_INVALID');

    const other = await school();
    // Another organisation's slot is never found.
    const theirs = (await call<Slot>('POST', '/routine/slots', other.ownerToken, { section_id: other.a, day_of_week: 3, start_time: '09:00', end_time: '09:45' })).body.payload;
    expect((await call('DELETE', `/routine/slots/${theirs.id}`, s.ownerToken)).status).toBe(404);
    expect((await call('POST', '/routine/slots', s.ownerToken, { section_id: other.a, day_of_week: 4, start_time: '09:00', end_time: '09:45' })).status).toBe(404);

    // The routine works with either the calendar or attendance, and needs one of them.
    const attendanceOnly = await school({ calendarOn: false });
    expect((await call('GET', '/routine', attendanceOnly.ownerToken)).status).toBe(200);
    const off = await school({ calendarOn: false, attendanceOn: false });
    expect((await call('GET', '/routine', off.ownerToken)).status).toBe(403);
  });

  it('lets a teacher change the routine of the sections they teach only', async () => {
    const s = await school();
    const asRina = (await call<Routine & { editable_section_ids: string[] }>('GET', '/routine', s.rinaToken)).body.payload;
    expect([asRina.can_manage, asRina.editable_section_ids]).toEqual([true, [s.a]]);
    const mine = await call<Slot>('POST', '/routine/slots', s.rinaToken, { section_id: s.a, offering_id: s.mathA, day_of_week: 1, start_time: '09:00', end_time: '09:45' });
    expect(mine.status).toBe(201);
    expect((await call('PATCH', `/routine/slots/${mine.body.payload.id}`, s.rinaToken, { room: 'Lab' })).status).toBe(200);
    const other = await call('POST', '/routine/slots', s.rinaToken, { section_id: s.b, day_of_week: 1, start_time: '09:00', end_time: '09:45' });
    expect([other.status, other.body.code]).toEqual([403, 'ROUTINE_NOT_ALLOWED']);
    // Karim teaches no section here: he reads the routine and changes nothing.
    const asKarim = (await call<Routine & { editable_section_ids: string[] }>('GET', '/routine', s.karimToken)).body.payload;
    expect([asKarim.can_manage, asKarim.editable_section_ids]).toEqual([false, []]);
    expect((await call('DELETE', `/routine/slots/${mine.body.payload.id}`, s.karimToken)).status).toBe(403);
  });

  it('adds a period on several days at once, all or none, listing every day\'s clashes', async () => {
    const s = await school();
    const many = await call<Slot[]>('POST', '/routine/slots/many', s.ownerToken, {
      section_id: s.a,
      offering_id: s.mathA,
      teacher_id: s.rina.id,
      room: 'Room 201',
      days: [6, 1, 3],
      start_time: '10:00',
      end_time: '10:45',
    });
    expect(many.status).toBe(201);
    expect(many.body.payload.map((x) => x.day_of_week).sort()).toEqual([1, 3, 6]);
    expect(many.body.payload.every((x) => x.subject?.name === 'Math' && x.teacher?.id === s.rina.id)).toBe(true);

    // Section B at the same times with Rina: one 409 naming every clashing day; nothing is saved.
    const refused = await call<null>('POST', '/routine/slots/many', s.ownerToken, { section_id: s.b, teacher_id: s.rina.id, days: [6, 1, 2], start_time: '10:15', end_time: '11:00' });
    expect([refused.status, refused.body.code]).toEqual([409, 'ROUTINE_CLASH']);
    expect((refused.body.details as { clashes: Clash[] }).clashes.map((c) => c.kind)).toEqual(['TEACHER', 'TEACHER']);
    expect(await slots().countBy({ section_id: s.b })).toBe(0);
    // Overlapping its own section on one day stops it all.
    const overlap = await call('POST', '/routine/slots/many', s.ownerToken, { section_id: s.a, days: [2, 3], start_time: '10:30', end_time: '11:00' });
    expect([overlap.status, overlap.body.code]).toEqual([400, 'SCHEDULE_OVERLAP']);
    expect(await slots().countBy({ section_id: s.a, day_of_week: 2 })).toBe(0);
  });

  it("copies another section's week: subjects matched, the subject's only teacher when free, no rooms", async () => {
    const s = await school();
    await call('PUT', `/offerings/${s.mathB}/teachers`, s.ownerToken, { teacher_ids: [s.karim.id] });
    await call('POST', '/routine/slots/many', s.ownerToken, { section_id: s.a, offering_id: s.mathA, teacher_id: s.rina.id, room: 'Room 201', days: [6, 1], start_time: '10:00', end_time: '10:45' });
    await call('POST', '/routine/slots', s.ownerToken, { section_id: s.a, day_of_week: 3, start_time: '12:00', end_time: '12:45' });
    // B already has a period: copying replaces it (the row is kept, removed).
    const old = (await call<Slot>('POST', '/routine/slots', s.ownerToken, { section_id: s.b, day_of_week: 4, start_time: '08:00', end_time: '08:45' })).body.payload;

    const copied = await call<{ slots: number; without_teacher: number }>('POST', `/routine/sections/${s.b}/copy`, s.ownerToken, { from_section_id: s.a });
    expect(copied.status).toBe(200);
    expect(copied.body.payload).toEqual({ slots: 3, without_teacher: 1 });
    const b = (await call<Routine>('GET', '/routine', s.ownerToken)).body.payload.slots.filter((x) => x.section.id === s.b);
    expect(b.map((x) => [x.day_of_week, x.start_time, x.subject?.offering_id ?? null, x.teacher?.id ?? null, x.room])).toEqual([
      [1, '10:00', s.mathB, s.karim.id, null],
      [3, '12:00', null, null, null],
      [6, '10:00', s.mathB, s.karim.id, null],
    ]);
    expect(Number((await slots().findOneByOrFail({ id: old.id })).is_active)).toBe(0);
    const same = await call('POST', `/routine/sections/${s.a}/copy`, s.ownerToken, { from_section_id: s.a });
    expect([same.status, same.body.code]).toEqual([400, 'ROUTINE_COPY_INVALID']);
    expect((await call('POST', `/routine/sections/${s.b}/copy`, s.rinaToken, { from_section_id: s.a })).status).toBe(403);
  });
  it('copies only within one session and one organisation, lets a teacher fill their own section, logs it, and not in a closed session', async () => {
    const s = await school();
    await call('POST', '/routine/slots', s.ownerToken, { section_id: s.b, day_of_week: 2, start_time: '11:00', end_time: '11:45' });
    // Rina teaches Math in A: she may copy into A, not into B.
    expect((await call('POST', `/routine/sections/${s.a}/copy`, s.rinaToken, { from_section_id: s.b })).status).toBe(200);

    // A section of another session.
    const next = await t.dataSource.getRepository(AcademicSessionEntity).save({
      organization_id: s.organization.id, name: 'Next year', start_date: '2099-01-01', end_date: '2099-12-31', status: AcademicSessionStatusEnum.ACTIVE, is_default: false,
    } as DeepPartial<AcademicSessionEntity>);
    const sectionA = await t.dataSource.getRepository(SectionEntity).findOneByOrFail({ id: s.a });
    const later = await t.dataSource.getRepository(SectionEntity).save({ organization_id: s.organization.id, class_id: sectionA.class_id, session_id: next.id, name: 'A' } as DeepPartial<SectionEntity>);
    const across = await call('POST', `/routine/sections/${later.id}/copy`, s.ownerToken, { from_section_id: s.a });
    expect([across.status, across.body.code]).toEqual([400, 'ROUTINE_COPY_INVALID']);

    // Another organisation's sections are not found, either way round.
    const other = await school();
    expect((await call('POST', `/routine/sections/${other.a}/copy`, s.ownerToken, { from_section_id: s.a })).status).toBe(404);
    expect((await call('POST', `/routine/sections/${s.a}/copy`, s.ownerToken, { from_section_id: other.b })).status).toBe(404);

    await t.app.get(AuditService).flush();
    const logged = await t.dataSource.getRepository(AuditLogEntity).find({ where: { organization_id: s.organization.id, action: 'routine.copy' } });
    expect(logged.map((row) => [row.entity_id, row.actor_id, (row.after as { from_section_id: string }).from_section_id])).toEqual([[s.a, s.rina.id, s.b]]);

    await t.dataSource.getRepository(AcademicSessionEntity).update({ organization_id: s.organization.id }, { status: AcademicSessionStatusEnum.CLOSED });
    expect((await call('POST', `/routine/sections/${s.b}/copy`, s.ownerToken, { from_section_id: s.a })).status).toBe(400);
  });
});
