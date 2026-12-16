import { DeepPartial } from 'typeorm';
import { AcademicSessionEntity } from '../../src/academics/entities/academic-session.entity';
import { RolesEnum } from '../../src/common/enums/roles.enum';
import { OrganizationMemberRoleEnum } from '../../src/organizations/enums/organization-member-role.enum';
import { SubjectEntity } from '../../src/subjects/entities/subject.entity';
import { UserEntity } from '../../src/user/entities/user.entity';
import { factories } from '../support/factories';
import { createTestApp, TestApp } from '../support/test-app';

type Body<T> = { payload: T; code?: string; message?: string };
type Editable = { id: string; can_edit: boolean };

const HOUR = 3_600_000;

/**
 * A section's class teacher sees every subject of that section, read-only (owner decision,
 * 16 Dec 2026): homework with its hand-ins and marks, paper exams and their marks, behaviour
 * ratings and shared resources. Only each subject's teachers change them. Other teachers still see
 * only the subjects they teach, and nobody gets the class-teacher view when the school does not
 * use class teachers. The score sheet and report cards are covered in scores.e2e-spec.ts.
 */
describe('class teacher view', () => {
  let t: TestApp;
  let make: ReturnType<typeof factories>;
  let admin: UserEntity;

  const call = <T>(method: string, path: string, token: string, body?: unknown) => t.api.request<Body<T>>(method, path, { token, body });

  /**
   * Class 6 with Math and English in sections A and B. Rina teaches Math in both, Karim English in A.
   * Lina is A's class teacher and teaches nothing; Bina is B's class teacher. Mitu studies in A.
   * Rina has set Math homework, a paper exam, behaviour ratings and a resource for A.
   */
  const school = async () => {
    const owner = await make.teacher({ personal_teacher_enabled: false });
    const organization = await make.organization(owner);
    const token = (user: UserEntity, role = OrganizationMemberRoleEnum.TEACHER) =>
      t.tokenFor(user, { session_mode: 'organization', context_type: 'organization', organization_id: organization.id, member_role: role });
    const ownerToken = token(owner, OrganizationMemberRoleEnum.OWNER);
    for (const feature of ['homework', 'performance', 'resources']) {
      const on = await t.api.request('PUT', `/subscriptions/admin/organizations/${organization.id}/overrides/${feature}`, { body: { value: true, reason: 'class teacher view test' }, token: t.tokenFor(admin) });
      expect(on.status).toBe(200);
    }
    const subjects = t.dataSource.getRepository(SubjectEntity);
    const math = await subjects.save({ name: 'Math', code: 'MTH', organization_id: organization.id } as DeepPartial<SubjectEntity>);
    const english = await subjects.save({ name: 'English', code: 'ENG', organization_id: organization.id } as DeepPartial<SubjectEntity>);
    const classId = (await call<{ id: string }>('POST', '/classes', ownerToken, { class_name: 'Class 6' })).body.payload.id;
    for (const subject of [math, english]) await call('POST', `/classes/${classId}/subjects`, ownerToken, { subject_id: subject.id });
    const mitu = await make.student({ full_name: 'Mitu' });
    await call('POST', `/classes/${classId}/students`, ownerToken, { students: [mitu.email] });
    expect((await call('POST', `/classes/${classId}/sections`, ownerToken, { name: 'B' })).status).toBe(201);
    const sections = (await call<{ id: string; name: string; session_id: string }[]>('GET', `/classes/${classId}/sections`, ownerToken)).body.payload;
    const [a, b] = ['A', 'B'].map((name) => sections.find((section) => section.name === name)!);
    const offeringsOf = async (sectionId: string) => (await call<{ id: string; subject: { id: string } }[]>('GET', `/sections/${sectionId}/offerings`, ownerToken)).body.payload;
    const [offA, offB] = [await offeringsOf(a.id), await offeringsOf(b.id)];
    const mathA = offA.find((o) => o.subject.id === math.id)!.id;
    const englishA = offA.find((o) => o.subject.id === english.id)!.id;
    const mathB = offB.find((o) => o.subject.id === math.id)!.id;

    const [rina, karim, lina, bina] = await Promise.all(['Rina', 'Karim', 'Lina', 'Bina'].map((full_name) => make.teacher({ full_name })));
    for (const teacher of [rina, karim, lina, bina]) await make.member(organization, teacher, OrganizationMemberRoleEnum.TEACHER);
    await call('PUT', `/offerings/${mathA}/teachers`, ownerToken, { teacher_ids: [rina.id] });
    await call('PUT', `/offerings/${mathB}/teachers`, ownerToken, { teacher_ids: [rina.id] });
    await call('PUT', `/offerings/${englishA}/teachers`, ownerToken, { teacher_ids: [karim.id] });
    await t.dataSource.query(`UPDATE sections SET class_teacher_id = $2 WHERE id = $1`, [a.id, lina.id]);
    await t.dataSource.query(`UPDATE sections SET class_teacher_id = $2 WHERE id = $1`, [b.id, bina.id]);
    const rinaToken = token(rina);

    const homework = await call<Editable>('POST', '/homework', rinaToken, {
      title: 'Fractions',
      submission_type: 'PAPER',
      total_marks: 10,
      due_at: new Date(Date.now() + 3 * 24 * HOUR).toISOString(),
      offering_ids: [mathA],
    });
    expect(homework.status).toBe(201);
    expect((await call('POST', `/homework/${homework.body.payload.id}/publish`, rinaToken, {})).status).toBe(200);

    const session = await t.dataSource.getRepository(AcademicSessionEntity).findOneByOrFail({ id: a.session_id });
    const paper = await call<Editable>('POST', '/offline-exams', rinaToken, { offering_id: mathA, name: 'Math class test', exam_date: session.start_date, total_marks: 20 });
    expect(paper.status).toBe(201);

    const [criterion] = (await call<{ id: string }[]>('GET', '/behaviour/criteria', rinaToken)).body.payload;
    const rated = await call('PUT', '/behaviour/grid', rinaToken, { offering_id: mathA, date: session.start_date, rows: [{ student_id: mitu.id, ratings: { [criterion.id]: 4 } }] });
    expect(rated.status).toBe(200);

    const resource = await call<Editable>('POST', '/resources', rinaToken, { type: 'LINK', title: 'Fractions video', url: 'https://www.youtube.com/watch?v=abc', offering_ids: [mathA] });
    expect(resource.status).toBe(201);

    return {
      organization,
      ownerToken,
      mitu,
      mathA,
      day: session.start_date,
      criterionId: criterion.id,
      rinaToken,
      karimToken: token(karim),
      linaToken: token(lina),
      binaToken: token(bina),
      homeworkId: homework.body.payload.id,
      paperId: paper.body.payload.id,
      resourceId: resource.body.payload.id,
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

  it("shows the class teacher another subject's homework, hand-ins and marks, but only its teachers change them", async () => {
    const s = await school();
    const list = (await call<Editable[]>('GET', '/homework', s.linaToken)).body.payload;
    expect(list.map((h) => [h.id, h.can_edit])).toEqual([[s.homeworkId, false]]);
    expect((await call<Editable>('GET', `/homework/${s.homeworkId}`, s.linaToken)).body.payload.can_edit).toBe(false);
    expect((await call('GET', `/homework/${s.homeworkId}/submissions`, s.linaToken)).status).toBe(200);
    expect((await call('GET', `/homework/${s.homeworkId}/grid`, s.linaToken)).status).toBe(200);
    expect((await call<Editable>('GET', `/homework/${s.homeworkId}`, s.rinaToken)).body.payload.can_edit).toBe(true);

    const changes: [string, string, unknown][] = [
      ['PATCH', `/homework/${s.homeworkId}`, { title: 'Changed' }],
      ['PUT', `/homework/${s.homeworkId}/scores`, { rows: [{ student_id: s.mitu.id, raw_score: 5 }] }],
      ['POST', `/homework/${s.homeworkId}/publish-scores`, {}],
      ['POST', `/homework/${s.homeworkId}/remind-missing`, {}],
      ['POST', `/homework/${s.homeworkId}/cancel`, {}],
    ];
    for (const [method, path, body] of changes) {
      const refused = await call(method, path, s.linaToken, body);
      expect([path, refused.status, refused.body.code]).toEqual([path, 403, 'HOMEWORK_READ_ONLY']);
    }
    // A class teacher cannot set homework in a subject they do not teach.
    expect((await call<unknown[]>('GET', '/homework/subject-classes', s.linaToken)).body.payload).toEqual([]);

    // Teachers of another subject, and the class teacher of another section, still see nothing.
    for (const token of [s.karimToken, s.binaToken]) {
      expect((await call<unknown[]>('GET', '/homework', token)).body.payload).toEqual([]);
      expect((await call('GET', `/homework/${s.homeworkId}`, token)).status).toBe(404);
    }
  });

  it("shows the class teacher another subject's paper exams, marks and behaviour ratings, read-only", async () => {
    const s = await school();
    const exams = (await call<Editable[]>('GET', '/offline-exams', s.linaToken)).body.payload;
    expect(exams.map((e) => [e.id, e.can_edit])).toEqual([[s.paperId, false]]);
    const marks = await call<{ exam: Editable }>('GET', `/offline-exams/${s.paperId}/marks`, s.linaToken);
    expect([marks.status, marks.body.payload.exam.can_edit]).toEqual([200, false]);
    const save = await call('PUT', `/offline-exams/${s.paperId}/marks`, s.linaToken, { rows: [{ student_id: s.mitu.id, marks: 15 }] });
    expect([save.status, save.body.code]).toEqual([403, 'OFFLINE_EXAM_NOT_ALLOWED']);
    expect((await call('POST', `/offline-exams/${s.paperId}/publish`, s.linaToken)).status).toBe(403);
    expect((await call<unknown[]>('GET', '/offline-exams/subject-classes', s.linaToken)).body.payload).toEqual([]);
    // To pick a subject to look at (behaviour), scope=visible adds the section's subjects, not to change.
    type Pick = { offering_id: string; subject: { name: string }; can_edit: boolean };
    const picks = (await call<Pick[]>('GET', '/offline-exams/subject-classes?scope=visible', s.linaToken)).body.payload;
    expect(picks.map((p) => [p.subject.name, p.can_edit])).toEqual([['English', false], ['Math', false]]);
    expect((await call<Pick[]>('GET', '/offline-exams/subject-classes?scope=visible', s.rinaToken)).body.payload.every((p) => p.can_edit)).toBe(true);

    const grid = await call<{ can_edit: boolean }>('GET', `/behaviour/grid?offering_id=${s.mathA}&date=${s.day}`, s.linaToken);
    expect([grid.status, grid.body.payload.can_edit]).toEqual([200, false]);
    const rate = await call('PUT', '/behaviour/grid', s.linaToken, { offering_id: s.mathA, date: s.day, rows: [{ student_id: s.mitu.id, ratings: { [s.criterionId]: 1 } }] });
    expect([rate.status, rate.body.code]).toEqual([403, 'RESULTS_NOT_ALLOWED']);

    for (const token of [s.karimToken, s.binaToken]) {
      expect((await call<unknown[]>('GET', '/offline-exams', token)).body.payload).toEqual([]);
      expect((await call('GET', `/offline-exams/${s.paperId}/marks`, token)).status).toBe(404);
      expect((await call('GET', `/behaviour/grid?offering_id=${s.mathA}&date=${s.day}`, token)).status).toBe(404);
    }
  });

  it("shows the class teacher resources shared with the section's other subjects, without letting them change them", async () => {
    const s = await school();
    const list = (await call<Editable[]>('GET', '/resources', s.linaToken)).body.payload;
    expect(list.map((r) => [r.id, r.can_edit])).toEqual([[s.resourceId, false]]);
    const change = await call('PATCH', `/resources/${s.resourceId}`, s.linaToken, { title: 'Mine now' });
    expect([change.status, change.body.code]).toEqual([403, 'RESOURCE_NOT_YOURS']);
    for (const token of [s.karimToken, s.binaToken]) expect((await call<unknown[]>('GET', '/resources', token)).body.payload).toEqual([]);
  });

  it('gives nobody the class teacher view while the school does not use class teachers', async () => {
    const s = await school();
    const off = await call('PATCH', `/organizations/${s.organization.id}/settings`, s.ownerToken, { class_teacher_enabled: false });
    expect(off.status).toBe(200);
    expect((await call<unknown[]>('GET', '/homework', s.linaToken)).body.payload).toEqual([]);
    expect((await call('GET', `/homework/${s.homeworkId}`, s.linaToken)).status).toBe(404);
    expect((await call<unknown[]>('GET', '/offline-exams', s.linaToken)).body.payload).toEqual([]);
    expect((await call('GET', `/behaviour/grid?offering_id=${s.mathA}&date=${s.day}`, s.linaToken)).status).toBe(404);
    expect((await call<unknown[]>('GET', '/resources', s.linaToken)).body.payload).toEqual([]);
    // The subject's own teacher is unaffected.
    expect((await call<Editable>('GET', `/homework/${s.homeworkId}`, s.rinaToken)).body.payload.can_edit).toBe(true);
  });
});
