import { DeepPartial } from 'typeorm';
import { ExamQuestionEntity, QuestionTypeEnum } from '../../src/exams/entities/exam-question.entity';
import { ExamSubmissionStatusEnum, StudentExamSubmissionEntity } from '../../src/exams/entities/student-exam-answer.entity';
import { TestAudienceEnum } from '../../src/exams/enums/exam-wizard.enums';
import { OrganizationMemberRoleEnum } from '../../src/organizations/enums/organization-member-role.enum';
import { SubjectEntity } from '../../src/subjects/entities/subject.entity';
import { UserEntity } from '../../src/user/entities/user.entity';
import { factories } from '../support/factories';
import { createTestApp, TestApp } from '../support/test-app';

type Body<T> = { payload: T; code?: string; message?: string };
type ExamItem = { id: string; view_only: boolean; participant_count: number; submitted_count: number };
type GradingItem = { id: string; view_only: boolean; total_participants: number; submitted_count: number };
type Summary = { exam: { view_only: boolean }; stats: { total_students: number; submissions: number }; submissions: { student_id: string }[] };
type Roster = { exam: { view_only: boolean }; students: { student_id: string }[] };

const HOUR = 3_600_000;

/**
 * Online tests and their results for a section's class teacher (owner decision, 17 Dec 2026):
 * they read the tests that reach their section, made by anyone, and see the results of their own
 * section's students only. Grading, publishing and changing the test stay with the teacher who
 * made it. A subject teacher still sees only the tests they made.
 */
describe('class teacher and online tests', () => {
  let t: TestApp;
  let make: ReturnType<typeof factories>;

  const call = <T>(method: string, path: string, token: string, body?: unknown) => t.api.request<Body<T>>(method, path, { token, body });

  /**
   * Class 6 with sections A (Mitu) and B (Rafi). Rina teaches Math in both and made two ended tests:
   * one for the whole class, and one for Math in B only. Lina is A's class teacher, Bina B's; Karim
   * teaches English in A.
   */
  const school = async () => {
    const owner = await make.teacher({ personal_teacher_enabled: false });
    const organization = await make.organization(owner);
    const token = (user: UserEntity, role = OrganizationMemberRoleEnum.TEACHER) =>
      t.tokenFor(user, { session_mode: 'organization', context_type: 'organization', organization_id: organization.id, member_role: role });
    const ownerToken = token(owner, OrganizationMemberRoleEnum.OWNER);
    const subjects = t.dataSource.getRepository(SubjectEntity);
    const math = await subjects.save({ name: 'Math', code: 'MTH', organization_id: organization.id } as DeepPartial<SubjectEntity>);
    const english = await subjects.save({ name: 'English', code: 'ENG', organization_id: organization.id } as DeepPartial<SubjectEntity>);
    const classId = (await call<{ id: string }>('POST', '/classes', ownerToken, { class_name: 'Class 6' })).body.payload.id;
    for (const subject of [math, english]) await call('POST', `/classes/${classId}/subjects`, ownerToken, { subject_id: subject.id });
    expect((await call('POST', `/classes/${classId}/sections`, ownerToken, { name: 'B' })).status).toBe(201);
    const sections = (await call<{ id: string; name: string; session_id: string }[]>('GET', `/classes/${classId}/sections`, ownerToken)).body.payload;
    const [a, b] = ['A', 'B'].map((name) => sections.find((section) => section.name === name)!);
    const [mitu, rafi] = await Promise.all(['Mitu', 'Rafi'].map((full_name) => make.student({ full_name })));
    expect((await call('POST', `/sections/${a.id}/enrolments`, ownerToken, { student_id: mitu.id })).status).toBe(201);
    expect((await call('POST', `/sections/${b.id}/enrolments`, ownerToken, { student_id: rafi.id })).status).toBe(201);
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

    const ended = { organization_id: organization.id, test_audience: TestAudienceEnum.SELECTED_CLASS, class_id: classId, session_id: a.session_id, exam_start_time: new Date(Date.now() - 3 * HOUR), exam_end_time: new Date(Date.now() - HOUR) };
    const wholeClass = await make.openExam(rina, { ...ended, test_name: 'Class 6 quiz' });
    const onlyB = await make.openExam(rina, { ...ended, test_name: 'Math B quiz', offering_id: mathB });
    const question = await t.dataSource.getRepository(ExamQuestionEntity).save({
      exam: { id: wholeClass.id },
      question: 'Explain fractions.',
      question_type: QuestionTypeEnum.SUBJECTIVE,
      points: 10,
    } as DeepPartial<ExamQuestionEntity>);
    const submissions = t.dataSource.getRepository(StudentExamSubmissionEntity);
    const [mituWork, rafiWork] = await Promise.all(
      [mitu, rafi].map((student) =>
        submissions.save({ exam_id: wholeClass.id, student_id: student.id, status: ExamSubmissionStatusEnum.SUBMITTED, submitted_at: new Date(Date.now() - 2 * HOUR) } as Partial<StudentExamSubmissionEntity>),
      ),
    );
    return { organization, ownerToken, classId, mitu, rafi, wholeClass, onlyB, question, mituWork, rafiWork, rina: token(rina), karim: token(karim), lina: token(lina), bina: token(bina) };
  };

  beforeAll(async () => {
    t = await createTestApp();
    make = factories(t.dataSource);
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterAll(async () => {
    await t.close();
  });

  it("shows a class teacher the tests that reach their section, read-only, with their section's students only", async () => {
    const s = await school();

    // Tests list and the class's tests: Lina (A) sees the class-wide test only, Bina (B) both.
    const linaTests = (await call<ExamItem[]>('GET', '/exams', s.lina)).body.payload;
    expect(linaTests.map((exam) => [exam.id, exam.view_only, exam.participant_count, exam.submitted_count])).toEqual([[s.wholeClass.id, true, 1, 1]]);
    expect((await call<ExamItem[]>('GET', `/exams/class/${s.classId}`, s.lina)).body.payload.map((exam) => exam.id)).toEqual([s.wholeClass.id]);
    expect((await call<ExamItem[]>('GET', '/exams', s.bina)).body.payload.map((exam) => exam.id).sort()).toEqual([s.wholeClass.id, s.onlyB.id].sort());
    const one = await call<{ view_only: boolean }>('GET', `/exams/${s.wholeClass.id}`, s.lina);
    expect(one.status).toBe(200);
    expect(one.body.payload.view_only).toBe(true);
    expect((await call('GET', `/exams/${s.onlyB.id}`, s.lina)).status).toBe(403);

    // Results: Mitu only.
    const list = (await call<GradingItem[]>('GET', '/exams/grading/list', s.lina)).body.payload;
    expect(list.map((item) => [item.id, item.view_only, item.total_participants, item.submitted_count])).toEqual([[s.wholeClass.id, true, 1, 1]]);
    const summary = (await call<Summary>('GET', `/exams/grading/${s.wholeClass.id}`, s.lina)).body.payload;
    expect(summary.exam.view_only).toBe(true);
    expect(summary.stats).toMatchObject({ total_students: 1, submissions: 1 });
    expect(summary.submissions.map((row) => row.student_id)).toEqual([s.mitu.id]);
    const roster = (await call<Roster>('GET', `/exams/grading/${s.wholeClass.id}/roster`, s.lina)).body.payload;
    expect(roster.exam.view_only).toBe(true);
    expect(roster.students.map((row) => row.student_id)).toEqual([s.mitu.id]);
    const work = await call<{ submission: { view_only: boolean } }>('GET', `/exams/grading/${s.wholeClass.id}/submissions/${s.mituWork.id}`, s.lina);
    expect(work.status).toBe(200);
    expect(work.body.payload.submission.view_only).toBe(true);
    expect((await call('GET', `/exams/grading/${s.wholeClass.id}/submissions/${s.rafiWork.id}`, s.lina)).status).toBe(403);

    // Nothing to change.
    const grades = { grades: [{ question_id: s.question.id, marks_obtained: 8 }] };
    expect((await call('PATCH', `/exams/grading/${s.wholeClass.id}/submissions/${s.mituWork.id}`, s.lina, grades)).status).toBe(403);
    expect((await call('POST', `/exams/grading/${s.wholeClass.id}/publish`, s.lina, {})).status).toBe(403);
    expect((await call('PATCH', `/exams/${s.wholeClass.id}/status`, s.lina, { active: false })).status).toBe(403);
    expect((await call('DELETE', `/exams/${s.wholeClass.id}`, s.lina)).status).toBe(403);

    // The teacher who made it still sees everyone and grades.
    const full = (await call<Summary>('GET', `/exams/grading/${s.wholeClass.id}`, s.rina)).body.payload;
    expect(full.exam.view_only).toBe(false);
    expect(full.submissions.map((row) => row.student_id).sort()).toEqual([s.mitu.id, s.rafi.id].sort());
    expect((await call('PATCH', `/exams/grading/${s.wholeClass.id}/submissions/${s.mituWork.id}`, s.rina, grades)).status).toBe(200);
  });

  it("keeps a subject teacher to their own tests, and switches the class teacher's view off with class teachers", async () => {
    const s = await school();
    expect((await call<ExamItem[]>('GET', '/exams', s.karim)).body.payload).toEqual([]);
    expect((await call('GET', `/exams/${s.wholeClass.id}`, s.karim)).status).toBe(403);
    expect((await call('GET', `/exams/grading/${s.wholeClass.id}`, s.karim)).status).toBe(403);
    expect((await call<GradingItem[]>('GET', '/exams/grading/list', s.karim)).body.payload).toEqual([]);

    const off = await call('PATCH', `/organizations/${s.organization.id}/settings`, s.ownerToken, { class_teacher_enabled: false });
    expect(off.status).toBe(200);
    expect((await call<ExamItem[]>('GET', '/exams', s.lina)).body.payload).toEqual([]);
    expect((await call('GET', `/exams/${s.wholeClass.id}`, s.lina)).status).toBe(403);
    expect((await call('GET', `/exams/grading/${s.wholeClass.id}/roster`, s.lina)).status).toBe(403);
  });
});
