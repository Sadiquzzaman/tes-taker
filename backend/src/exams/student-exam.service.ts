import { SoloOrganizationService } from 'src/organizations/solo-organization.service';
import { soloOrganizationOf } from 'src/organizations/organization-rules';
import {
  Injectable,
  BadRequestException,
  ConflictException,
  Logger,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ExamReadAccessService } from './exam-read-access.service';
import {
  DataSource,
  Repository,
  In,
  WhereExpressionBuilder,
} from 'typeorm';
import { EntitlementsService } from 'src/subscriptions/entitlements.service';
import { LimitKey } from 'src/subscriptions/constants/feature-catalog';
import { ALL_PROCTORING_FEATURES, DEFAULT_DISQUALIFY_THRESHOLD, EffectiveProctoring, effectiveProctoring, ProctoringLevelEnum } from './proctoring-settings';
import { ProctoringEventSourceEnum } from './entities/proctoring-event.entity';
import { AttemptReviewDecisionEnum, ExamAttemptReviewEntity } from './entities/exam-attempt-review.entity';
import { ProctoringEventsService } from './proctoring-events.service';
import type { ProctoringEventRecord } from './utils/proctoring-events.util';
import { ExamEntity } from './entities/exam.entity';
import { TestAudienceEnum } from './enums/exam-wizard.enums';
import {
  ExamQuestionEntity,
  QuestionTypeEnum,
  CorrectAnswerEnum,
  CORRECT_ANSWER_ENUM_BY_OPTION_INDEX,
} from './entities/exam-question.entity';
import { 
  StudentExamSubmissionEntity, 
  StudentExamAnswerEntity,
  ExamSubmissionStatusEnum 
} from './entities/student-exam-answer.entity';
import { ClassEntity } from 'src/classes/entities/class.entity';
import { AcademicSessionEntity } from 'src/academics/entities/academic-session.entity';
import { EnrolmentEntity } from 'src/academics/entities/enrolment.entity';
import { assertExamSessionOpen } from 'src/academics/session-lock';
import {
  activeEnrolmentCondition,
  inOfferingRosterCondition,
  isInExamClassAudience,
  promotedFromExamClassCondition,
  wasPromotedOutOfExamClass,
} from 'src/academics/enrolment-queries';
import { UserEntity } from 'src/user/entities/user.entity';
import { ActiveStatusEnum } from 'src/common/enums/active-status.enum';
import {
  StartExamDto,
  SaveAnswerDto,
  SubmitAnswerSheetDto,
  ReportViolationDto,
} from './dto/student-exam.dto';
import {
  findObjectiveOptionIndexBySubmittedId,
  getObjectiveOptionSlotCount,
  buildResponseOptionId,
} from './utils/exam-option-ids.util';
import { isAutoScoredQuestion, scoreStudentAnswer } from './utils/exam-question.util';
import { resolveExamSubjectLabel } from './utils/exam-subject.util';
import {
  assertSubmissionWritable,
  computeEffectiveDeadline,
  EXAM_TIME_EXPIRED_MESSAGE,
  isPastDeadlineWithGrace,
  resolveSubmissionDeadline,
  SUBMIT_GRACE_SECONDS,
} from './utils/exam-deadline.util';
import { QuestionCategoryEnum } from './enums/question.enums';
import { RolesEnum } from 'src/common/enums/roles.enum';
import {
  ExamAccessReasonCodeEnum,
  ExamFinalizeReasonEnum,
} from './enums/exam-access-reason.enum';
import { JwtPayloadInterface } from 'src/auth/interfaces/jwt-payload.interface';
import { GradeSubmissionDto } from './dto/grade-submission.dto';
import { SubmissionGradingStatusEnum } from './enums/grading-status.enum';
import { AnswerValueTypeEnum } from './enums/question.enums';
import {
  computePercentage,
  examHasManualQuestions,
  FINALIZED_SUBMISSION_STATUSES,
  getAutoScoredQuestions,
  getManualQuestions,
} from './utils/exam-grading.util';
import {
  buildSubmissionQuestions,
  persistSubmissionScores,
  resolveSubmissionScores,
} from './utils/submission-response.util';
import { ClassService } from 'src/classes/class.service';
import { ExamPaperCacheService } from './exam-paper-cache.service';
import { AUDIT_ACTIONS } from 'src/audit/audit-actions';
import { AuditService } from 'src/audit/audit.service';
import { TenantContext } from 'src/common/tenancy/tenant-context';
import { GradingScaleService } from 'src/performance/grading-scale.service';
import { gradeForPercentage } from 'src/performance/grading-scale.util';

export type ExamAccessValidation = {
  canAccess: boolean;
  reason?: string;
  reason_code: ExamAccessReasonCodeEnum;
  exam?: ExamEntity;
};

/** Attempts finalised per auto-submit run; the next run (a minute later) picks up the rest. */
const AUTO_SUBMIT_BATCH_SIZE = 200;

/** Statuses after which an attempt can no longer change. */
const FINALIZED_STATUSES = [
  ExamSubmissionStatusEnum.SUBMITTED,
  ExamSubmissionStatusEnum.AUTO_SUBMITTED,
  ExamSubmissionStatusEnum.DISQUALIFIED,
];

export type FinalizeSubmissionResult = {
  submission_id: string;
  status: ExamSubmissionStatusEnum;
  saved_count: number;
  total_score: number | null;
  max_score: number | null;
  already_finalized?: boolean;
};

export const EXAM_FULL_MESSAGE =
  "This exam is full: it has reached the student limit of the teacher's plan.";

@Injectable()
export class StudentExamService {
  private readonly logger = new Logger(StudentExamService.name);

  constructor(
    @InjectRepository(ExamEntity)
    private readonly examRepo: Repository<ExamEntity>,

    @InjectRepository(ExamQuestionEntity)
    private readonly questionRepo: Repository<ExamQuestionEntity>,

    @InjectRepository(StudentExamSubmissionEntity)
    private readonly submissionRepo: Repository<StudentExamSubmissionEntity>,

    @InjectRepository(StudentExamAnswerEntity)
    private readonly answerRepo: Repository<StudentExamAnswerEntity>,

    @InjectRepository(ClassEntity)
    private readonly classRepo: Repository<ClassEntity>,

    @InjectRepository(EnrolmentEntity)
    private readonly enrolmentRepo: Repository<EnrolmentEntity>,

    @InjectRepository(UserEntity)
    private readonly userRepo: Repository<UserEntity>,

    private readonly dataSource: DataSource,

    private readonly classService: ClassService,

    private readonly examPaperCache: ExamPaperCacheService,

    private readonly entitlementsService: EntitlementsService,
    private readonly soloOrganizations: SoloOrganizationService,
    @InjectRepository(AcademicSessionEntity)
    private readonly sessionRepo: Repository<AcademicSessionEntity>,
    private readonly audit: AuditService,
    private readonly gradingScales: GradingScaleService,
    private readonly proctoringEvents: ProctoringEventsService,
    private readonly readAccess: ExamReadAccessService,
  ) {}

  private static readonly UUID_V4_RE =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

  private isUuidV4(value: string): boolean {
    return StudentExamService.UUID_V4_RE.test(value);
  }

  /**
   * For a student who chose a solo teacher's classes: that teacher's SOLO organisation, which the
   * exam must belong to. Undefined for other sessions (P2-01).
   */
  private async studentSoloOrganizationId(jwtPayload?: JwtPayloadInterface): Promise<string | null | undefined> {
    if (jwtPayload?.context_type !== 'individual_teacher' || !jwtPayload.teacher_id) return undefined;
    return this.soloOrganizations.findIdForOwner(jwtPayload.teacher_id);
  }

  private examMatchesStudentWorkspace(
    exam: Pick<ExamEntity, 'organization_id' | 'created_by'> & { class?: Pick<ClassEntity, 'teacher_id'> | null },
    jwtPayload?: JwtPayloadInterface,
    soloOrganizationId?: string | null,
  ): boolean {
    if (!jwtPayload) {
      return true;
    }

    if (jwtPayload.session_mode === 'organization' && jwtPayload.organization_id) {
      return exam.organization_id === jwtPayload.organization_id;
    }

    if (jwtPayload.context_type === 'individual_teacher' && jwtPayload.teacher_id) {
      // The exam must be in that teacher's SOLO organisation.
      return Boolean(soloOrganizationId) && exam.organization_id === soloOrganizationId;
    }

    return true;
  }

  private async assertExamMatchesStudentWorkspace(
    exam: Pick<ExamEntity, 'organization_id' | 'created_by'> & { class?: Pick<ClassEntity, 'teacher_id'> | null },
    jwtPayload?: JwtPayloadInterface,
  ): Promise<void> {
    if (!this.examMatchesStudentWorkspace(exam, jwtPayload, await this.studentSoloOrganizationId(jwtPayload))) {
      throw new ForbiddenException({ message: 'This exam is outside your selected workspace', code: 'EXAM_OUTSIDE_WORKSPACE' });
    }
  }

  private applyStudentWorkspaceScopeToClassQuery(qb: WhereExpressionBuilder, jwtPayload?: JwtPayloadInterface): void {
    if (jwtPayload?.session_mode === 'organization' && jwtPayload.organization_id) {
      qb.andWhere('class.organization_id = :studentScopeOrgId', {
        studentScopeOrgId: jwtPayload.organization_id,
      });
      return;
    }

    if (jwtPayload?.context_type === 'individual_teacher' && jwtPayload.teacher_id) {
      qb.andWhere(`class.organization_id = (${soloOrganizationOf('studentScopeTeacherId')})`, {
        studentScopeTeacherId: jwtPayload.teacher_id,
      });
    }
  }

  private applyStudentWorkspaceScopeToExamQuery(qb: WhereExpressionBuilder, jwtPayload?: JwtPayloadInterface): void {
    if (jwtPayload?.session_mode === 'organization' && jwtPayload.organization_id) {
      qb.andWhere('exam.organization_id = :studentScopeOrgId', {
        studentScopeOrgId: jwtPayload.organization_id,
      });
      return;
    }

    if (jwtPayload?.context_type === 'individual_teacher' && jwtPayload.teacher_id) {
      qb.andWhere(`exam.organization_id = (${soloOrganizationOf('studentScopeTeacherId')})`, {
        studentScopeTeacherId: jwtPayload.teacher_id,
      });
    }
  }

  /** Flatten scorable questions; wizard exams use exam-wide sort_order */
  private getOrderedQuestions(exam: ExamEntity): ExamQuestionEntity[] {
    let ordered: ExamQuestionEntity[];
    if (exam.questionSections?.length) {
      ordered = exam.questionSections.flatMap((s) => s.questions || []);
    } else {
      ordered = [...(exam.questions || [])];
    }

    return ordered
      .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
      .filter((q) => !(q.category === QuestionCategoryEnum.PASSAGE && !q.parent_id));
  }

  // ========================
  // STUDENT DASHBOARD
  // ========================

  /**
   * Get upcoming exams for a student
   */
  async getUpcomingExams(
    studentId: string,
    jwtPayload?: JwtPayloadInterface,
    sortOrder: 'ASC' | 'DESC' = 'ASC',
    includePast: boolean = false,
  ) {
    const now = new Date();
    const byId = new Map<string, ExamEntity>();

    const active = activeEnrolmentCondition('classStudent');
    const classes = await this.classRepo
      .createQueryBuilder('class')
      .innerJoin(
        EnrolmentEntity,
        'classStudent',
        `classStudent.class_id = class.id AND classStudent.student_id = :studentId AND ${active.sql}`,
        { studentId, ...active.params },
      )
      .select(['class.id']);

    this.applyStudentWorkspaceScopeToClassQuery(classes, jwtPayload);

    const joinedClasses = await classes
      .getMany();

    const classIds = joinedClasses.map((c) => c.id);
    // Tests of the student's classes, and of a class and session they were promoted out of (FND-05).
    let examQuery = this.examRepo
      .createQueryBuilder('exam')
      .leftJoinAndSelect('exam.class', 'class')
      .leftJoinAndSelect('exam.primary_subject', 'primary_subject')
      .leftJoinAndSelect('exam.questionSections', 'questionSections')
      .leftJoinAndSelect('questionSections.subject', 'sectionSubject')
      .leftJoin('exam.excluded_students', 'excluded')
      .where(
        classIds.length > 0
          ? `(exam.class_id IN (:...classIds) OR ${promotedFromExamClassCondition('exam')})`
          : promotedFromExamClassCondition('exam'),
        { classIds, studentId },
      )
      .andWhere('exam.is_active = :active', { active: ActiveStatusEnum.ACTIVE })
      .andWhere('(excluded.id IS NULL OR excluded.id != :studentId)', { studentId })
      // A subject-class test only for the students who take that subject class (FND-19).
      .andWhere(`("exam"."offering_id" IS NULL OR ${inOfferingRosterCondition('"exam"."offering_id"')})`);

    this.applyStudentWorkspaceScopeToExamQuery(examQuery, jwtPayload);

    if (!includePast) {
      examQuery = examQuery.andWhere('exam.exam_end_time > :now', { now });
    }
    examQuery = examQuery.orderBy('exam.exam_start_time', sortOrder);
    const classExams = await examQuery.getMany();
    classExams.forEach((e) => byId.set(e.id, e));

    let targetQuery = this.examRepo
      .createQueryBuilder('exam')
      .innerJoin('exam.target_students', 'st', 'st.id = :studentId', { studentId })
      .leftJoinAndSelect('exam.class', 'class')
      .leftJoinAndSelect('exam.primary_subject', 'primary_subject')
      .leftJoinAndSelect('exam.questionSections', 'questionSections')
      .leftJoinAndSelect('questionSections.subject', 'sectionSubject')
      .where('exam.is_active = :active', { active: ActiveStatusEnum.ACTIVE });
    this.applyStudentWorkspaceScopeToExamQuery(targetQuery, jwtPayload);
    if (!includePast) {
      targetQuery = targetQuery.andWhere('exam.exam_end_time > :now', { now });
    }
    targetQuery = targetQuery.orderBy('exam.exam_start_time', sortOrder);
    const targetExams = await targetQuery.getMany();
    targetExams.forEach((e) => byId.set(e.id, e));

    const exams = Array.from(byId.values()).sort(
      (a, b) =>
        (sortOrder === 'ASC' ? 1 : -1) *
        (new Date(a.exam_start_time).getTime() - new Date(b.exam_start_time).getTime()),
    );

    const examIds = exams.map((e) => e.id);
    const submissions =
      examIds.length === 0
        ? []
        : await this.submissionRepo.find({
            where: { student_id: studentId, exam_id: In(examIds) },
          });

    const submissionMap = new Map(submissions.map((s) => [s.exam_id, s]));

    return exams.map((exam) => {
      const submission = submissionMap.get(exam.id);
      const examStartTime = new Date(exam.exam_start_time);
      const examEndTime = new Date(exam.exam_end_time);

      let examStatus: string;
      if (
        submission?.status === ExamSubmissionStatusEnum.SUBMITTED ||
        submission?.status === ExamSubmissionStatusEnum.AUTO_SUBMITTED
      ) {
        examStatus = 'COMPLETED';
      } else if (now < examStartTime) {
        examStatus = 'UPCOMING';
      } else if (now >= examStartTime && now <= examEndTime) {
        if (submission?.status === ExamSubmissionStatusEnum.IN_PROGRESS) {
          examStatus = 'IN_PROGRESS';
        } else {
          examStatus = 'AVAILABLE';
        }
      } else {
        examStatus = 'EXPIRED';
      }

      return {
        id: exam.id,
        subject: resolveExamSubjectLabel(exam),
        test_name: exam.test_name,
        exam_type: exam.exam_type,
        exam_kind: exam.exam_kind,
        exam_start_time: exam.exam_start_time,
        exam_end_time: exam.exam_end_time,
        class_name: exam.class?.class_name,
        status: examStatus,
        submission_status: submission?.status || null,
        score: submission?.total_score || null,
        can_start: examStatus === 'AVAILABLE' && !submission,
        can_continue:
          examStatus === 'IN_PROGRESS' ||
          (examStatus === 'AVAILABLE' &&
            submission?.status === ExamSubmissionStatusEnum.IN_PROGRESS),
      };
    });
  }

  /**
   * Get exam history for a student (completed exams)
   */
  async getExamHistory(studentId: string, jwtPayload?: JwtPayloadInterface) {
    const submissions = await this.submissionRepo.find({
      where: {
        student_id: studentId,
        status: In([ExamSubmissionStatusEnum.SUBMITTED, ExamSubmissionStatusEnum.AUTO_SUBMITTED]),
      },
      relations: [
        'exam',
        'exam.class',
        'exam.primary_subject',
        'exam.questionSections',
        'exam.questionSections.subject',
      ],
      order: { submitted_at: 'DESC' },
    });

    const soloOrganizationId = await this.studentSoloOrganizationId(jwtPayload);
    const visible = submissions.filter((sub) => this.examMatchesStudentWorkspace(sub.exam, jwtPayload, soloOrganizationId));
    // Each exam is graded on its own organisation's scale (FND-11).
    const scales = await this.gradingScales.getScales(visible.map((sub) => sub.exam.organization_id ?? null));
    return visible.map((sub) => {
      const hasManualQuestions = examHasManualQuestions(sub.exam);
      const resultPublished = Boolean(sub.exam.result_published_at);
      const canShowScores = !hasManualQuestions || resultPublished;
      const percentage = canShowScores ? computePercentage(sub.total_score, sub.max_score) : null;

      return {
        id: sub.exam_id,
        subject: resolveExamSubjectLabel(sub.exam),
        test_name: sub.exam.test_name,
        exam_type: sub.exam.exam_type,
        class_name: sub.exam.class?.class_name,
        submitted_at: sub.submitted_at,
        result_published: resultPublished,
        total_score: canShowScores ? sub.total_score : null,
        max_score: canShowScores ? sub.max_score : null,
        correct_answers: canShowScores ? sub.correct_answers : null,
        wrong_answers: canShowScores ? sub.wrong_answers : null,
        total_questions: sub.total_questions,
        percentage,
        grade: gradeForPercentage(scales.get(sub.exam.organization_id ?? null)?.bands ?? [], percentage),
      };
    });
  }

  // ========================
  // EXAM ACCESS VALIDATION
  // ========================

  /**
   * Eligibility for taking an exam (audience rules, exclusions, submission state).
   * Schedule window is enforced separately when loading questions, saving answers, and starting the exam.
   * For `anyone` audience, any authenticated student who knows the exam id may take the exam.
   * `forWrite` (answer saves) lets an IN_PROGRESS attempt through until its deadline + grace.
   */
  /**
   * A teacher ends one student's exam from the live monitor (P8-03, PRO-03): the answers saved so
   * far are kept and marked, and the attempt is disqualified with the reason. Reviewed (and
   * possibly reinstated) later (PRO-05). The caller checks the teacher may monitor the exam.
   */
  async endByTeacher(examId: string, studentId: string, reason: string): Promise<FinalizeSubmissionResult> {
    const exam = await this.examPaperCache.getExamGraph(examId);
    if (!exam) throw new NotFoundException('Exam not found');
    const submission = await this.submissionRepo.findOne({ where: { exam_id: examId, student_id: studentId } });
    if (!submission || submission.status !== ExamSubmissionStatusEnum.IN_PROGRESS) {
      throw new ConflictException({ message: 'The student is not writing this exam', code: 'EXAM_STUDENT_NOT_WRITING' });
    }
    return this.completeSubmission(exam, submission, {
      status: ExamSubmissionStatusEnum.DISQUALIFIED,
      savedCount: 0,
      disqualificationReason: `Ended by the teacher: ${reason.trim()}`,
    });
  }

  /**
   * A teacher's decision on a finished attempt (P8-04, PRO-05): REINSTATE (a disqualified attempt
   * counts as submitted), RETAKE (opened again for the full time; the previous answers and score
   * are kept in the review) or CONFIRM. Recorded with the reason and who decided. The caller
   * checks the teacher may watch the exam, audits and tells the student.
   */
  async reviewAttempt(
    examId: string,
    studentId: string,
    teacherId: string,
    decision: AttemptReviewDecisionEnum,
    reason: string,
  ): Promise<{ review: ExamAttemptReviewEntity; status: ExamSubmissionStatusEnum; organizationId: string | null; examName: string }> {
    const exam = await this.examRepo.findOne({ where: { id: examId }, select: ['id', 'organization_id', 'test_name', 'exam_end_time'] });
    if (!exam) throw new NotFoundException('Exam not found');
    const submission = await this.submissionRepo.findOne({ where: { exam_id: examId, student_id: studentId } });
    if (!submission || !FINALIZED_STATUSES.includes(submission.status)) {
      throw new ConflictException({ message: 'Only a finished attempt can be reviewed', code: 'EXAM_ATTEMPT_NOT_FINISHED' });
    }
    if (decision === AttemptReviewDecisionEnum.REINSTATE && submission.status !== ExamSubmissionStatusEnum.DISQUALIFIED) {
      throw new ConflictException({ message: 'Only a disqualified attempt can be reinstated', code: 'EXAM_ATTEMPT_NOT_DISQUALIFIED' });
    }
    // A retake is written inside the exam's window, like every attempt (deadlines stop at its end).
    if (decision === AttemptReviewDecisionEnum.RETAKE && new Date(exam.exam_end_time).getTime() <= Date.now()) {
      throw new ConflictException({ message: 'The exam has ended; move its end time to allow a retake', code: 'EXAM_RETAKE_WINDOW_CLOSED' });
    }
    const previousStatus = submission.status;
    const previousScore = submission.total_score ?? null;
    const nextStatus =
      decision === AttemptReviewDecisionEnum.REINSTATE
        ? ExamSubmissionStatusEnum.SUBMITTED
        : decision === AttemptReviewDecisionEnum.RETAKE
          ? ExamSubmissionStatusEnum.IN_PROGRESS
          : submission.status;

    const review = await this.dataSource.transaction(async (manager) => {
      const submissions = manager.getRepository(StudentExamSubmissionEntity);
      let previousAttempt: Record<string, unknown> | null = null;
      if (decision === AttemptReviewDecisionEnum.RETAKE) {
        // Keep what the student wrote and scored in the review, then clear the answers (rows stay)
        // and reopen the attempt unstarted: the clock starts when the student presses Start again.
        const answerRepo = manager.getRepository(StudentExamAnswerEntity);
        const answers = await answerRepo.find({ where: { submission_id: submission.id } });
        previousAttempt = {
          status: previousStatus,
          started_at: submission.started_at ?? null,
          submitted_at: submission.submitted_at ?? null,
          total_score: previousScore,
          max_score: submission.max_score ?? null,
          disqualification_reason: submission.disqualification_reason ?? null,
          answers: answers.map((answer) => ({
            question_id: answer.question_id,
            selected_answer: answer.selected_answer ?? null,
            text_answer: answer.text_answer ?? null,
            media_url: answer.media_url ?? null,
            is_correct: answer.is_correct ?? null,
            marks_obtained: answer.marks_obtained ?? null,
          })),
        };
        await answerRepo.update(
          { submission_id: submission.id },
          { selected_answer: null as never, text_answer: null as never, media_url: null, word_count: null as never, is_correct: null as never, marks_obtained: null as never, grader_explanation: null, answered_at: null as never },
        );
        await submissions.update(
          { id: submission.id },
          {
            status: ExamSubmissionStatusEnum.IN_PROGRESS,
            started_at: null as never,
            effective_deadline: null,
            submitted_at: null as never,
            total_score: null as never,
            correct_answers: 0,
            wrong_answers: 0,
            unanswered: 0,
            browser_switch_count: 0,
            tab_switch_count: 0,
            disqualification_reason: null as never,
            answersheet_json: null as never,
            is_graded: false,
            graded_at: null,
            graded_by: null,
          },
        );
      } else if (decision === AttemptReviewDecisionEnum.REINSTATE) {
        await submissions.update({ id: submission.id }, { status: ExamSubmissionStatusEnum.SUBMITTED, disqualification_reason: null as never });
      }
      const repo = manager.getRepository(ExamAttemptReviewEntity);
      return repo.save(
        repo.create({
          organization_id: exam.organization_id ?? null,
          exam_id: examId,
          student_id: studentId,
          submission_id: submission.id,
          decision,
          reason: reason.trim(),
          previous_status: previousStatus,
          previous_score: previousScore === null ? null : String(previousScore),
          previous_attempt: previousAttempt,
          decided_by: teacherId,
        }),
      );
    });
    return { review, status: nextStatus, organizationId: exam.organization_id ?? null, examName: exam.test_name ?? '' };
  }

  /** Each started student's attempt for the live monitor: status and deadline (time left, PRO-03). */
  async liveAttempts(examId: string): Promise<Map<string, { status: ExamSubmissionStatusEnum; deadline: Date | null }>> {
    const rows = await this.submissionRepo.find({ where: { exam_id: examId }, select: ['student_id', 'status', 'effective_deadline'] });
    return new Map(rows.map((row) => [row.student_id, { status: row.status, deadline: row.effective_deadline ?? null }]));
  }

  /**
   * What the student's browser runs for this exam (P8-01): its level's checks that the exam's
   * organisation's plan has, minus those switched off, and whether it auto-disqualifies.
   */
  async proctoringOf(exam: Pick<ExamEntity, 'organization_id' | 'proctoring_level' | 'proctoring_checks_off' | 'auto_disqualify' | 'disqualify_threshold' | 'disqualify_checks'>): Promise<EffectiveProctoring> {
    // Exams from before organisations ran every check.
    const features = exam.organization_id ? (await this.entitlementsService.getEntitlements(exam.organization_id)).features : ALL_PROCTORING_FEATURES;
    return effectiveProctoring(features, {
      proctoring_level: exam.proctoring_level ?? ProctoringLevelEnum.STRICT,
      proctoring_checks_off: exam.proctoring_checks_off ?? [],
      auto_disqualify: exam.auto_disqualify ?? false,
      disqualify_threshold: exam.disqualify_threshold ?? DEFAULT_DISQUALIFY_THRESHOLD,
      disqualify_checks: exam.disqualify_checks ?? null,
      alert_flags: null,
    });
  }

  async proctoringForExam(examId: string): Promise<EffectiveProctoring> {
    const exam = await this.examRepo.findOne({
      where: { id: examId },
      select: ['id', 'organization_id', 'proctoring_level', 'proctoring_checks_off', 'auto_disqualify', 'disqualify_threshold', 'disqualify_checks'],
    });
    if (!exam) throw new NotFoundException('Exam not found');
    return this.proctoringOf(exam);
  }

  async validateExamAccess(
    examId: string,
    studentId: string,
    jwtPayload?: JwtPayloadInterface,
    options: { forWrite?: boolean } = {},
  ): Promise<ExamAccessValidation> {
    // Cache-aside exam graph (questions/sections/audience lists). Authorization
    // still runs below; class membership is resolved live via ClassService.
    const exam = await this.examPaperCache.getExamGraph(examId);

    if (!exam) {
      return {
        canAccess: false,
        reason: 'Exam not found',
        reason_code: ExamAccessReasonCodeEnum.NOT_ASSIGNED,
      };
    }

    if (!this.examMatchesStudentWorkspace(exam, jwtPayload, await this.studentSoloOrganizationId(jwtPayload))) {
      return {
        canAccess: false,
        reason: 'This exam is outside your selected workspace',
        reason_code: ExamAccessReasonCodeEnum.NOT_ASSIGNED,
        exam,
      };
    }

    if (exam.is_active !== ActiveStatusEnum.ACTIVE) {
      return {
        canAccess: false,
        reason: 'This exam is not available',
        reason_code: ExamAccessReasonCodeEnum.NOT_ASSIGNED,
        exam,
      };
    }

    const existingSubmission = await this.submissionRepo.findOne({
      where: { exam_id: examId, student_id: studentId },
    });

    if (
      existingSubmission?.status === ExamSubmissionStatusEnum.SUBMITTED ||
      existingSubmission?.status === ExamSubmissionStatusEnum.AUTO_SUBMITTED
    ) {
      return {
        canAccess: false,
        reason: 'You have already submitted this exam',
        reason_code: ExamAccessReasonCodeEnum.ALREADY_SUBMITTED,
        exam,
      };
    }

    if (existingSubmission?.status === ExamSubmissionStatusEnum.DISQUALIFIED) {
      return {
        canAccess: false,
        reason: 'You have been disqualified from this exam',
        reason_code: ExamAccessReasonCodeEnum.DISQUALIFIED,
        exam,
      };
    }

    const now = new Date();
    const examStart = new Date(exam.exam_start_time);
    const examEnd = new Date(exam.exam_end_time);
    const isInProgress = existingSubmission?.status === ExamSubmissionStatusEnum.IN_PROGRESS;

    if (now < examStart) {
      return {
        canAccess: false,
        reason: 'Exam has not started yet',
        reason_code: ExamAccessReasonCodeEnum.NOT_STARTED,
        exam,
      };
    }

    if (now > examEnd && !(options.forWrite && isInProgress)) {
      return {
        canAccess: false,
        reason: 'Exam has ended',
        reason_code: ExamAccessReasonCodeEnum.ENDED,
        exam,
      };
    }

    if (isInProgress && existingSubmission!.started_at) {
      const expired = options.forWrite
        ? isPastDeadlineWithGrace(exam, existingSubmission, now)
        : now > resolveSubmissionDeadline(exam, existingSubmission);
      if (expired) {
        return {
          canAccess: false,
          reason: EXAM_TIME_EXPIRED_MESSAGE,
          reason_code: ExamAccessReasonCodeEnum.ENDED,
          exam,
        };
      }
    }

    const audience = exam.test_audience;

    if (audience === TestAudienceEnum.SPECIFIC_STUDENTS) {
      const allowed = exam.target_students?.some((s) => s.id === studentId);
      if (!allowed) {
        return {
          canAccess: false,
          reason: 'You are not on the list for this exam',
          reason_code: ExamAccessReasonCodeEnum.NOT_ASSIGNED,
          exam,
        };
      }
    } else if (audience !== TestAudienceEnum.ANYONE) {
      if (!exam.class) {
        return {
          canAccess: false,
          reason: 'Exam is not assigned to any class',
          reason_code: ExamAccessReasonCodeEnum.NOT_ASSIGNED,
          exam,
        };
      }
      // In the class (an invitation is claimed here), and for a subject-class test also in that subject class;
      // or promoted out of the class in the test's session (FND-05: last year's tests stay theirs).
      const isInClass =
        ((await this.classService.resolveStudentClassMembership(exam.class_id as string, studentId)) &&
          (!exam.offering_id || (await isInExamClassAudience(this.enrolmentRepo, exam, studentId)))) ||
        (await wasPromotedOutOfExamClass(this.enrolmentRepo, exam, studentId));
      if (!isInClass) {
        return {
          canAccess: false,
          reason: 'You are not enrolled in this class',
          reason_code: ExamAccessReasonCodeEnum.NOT_ASSIGNED,
          exam,
        };
      }
      const isExcluded = exam.excluded_students?.some((s) => s.id === studentId);
      if (isExcluded) {
        return {
          canAccess: false,
          reason: 'You have been excluded from this exam',
          reason_code: ExamAccessReasonCodeEnum.NOT_ASSIGNED,
          exam,
        };
      }
    }

    if (!existingSubmission) {
      const studentCap = await this.getStudentCap(exam);
      if (studentCap > 0 && (await this.submissionRepo.count({ where: { exam_id: exam.id } })) >= studentCap) {
        return {
          canAccess: false,
          reason: EXAM_FULL_MESSAGE,
          reason_code: ExamAccessReasonCodeEnum.EXAM_FULL,
          exam,
        };
      }
    }

    return { canAccess: true, reason_code: ExamAccessReasonCodeEnum.OK, exam };
  }

  /**
   * max_students_per_exam from the plan of the exam's organisation (the same limit checked when
   * the exam is created; P2-02). 0 means no limit.
   */
  private async getStudentCap(exam: ExamEntity): Promise<number> {
    if (!exam.organization_id) {
      return 0;
    }
    const entitlements = await this.entitlementsService.getEntitlements(exam.organization_id);
    return entitlements.limits[LimitKey.MAX_STUDENTS_PER_EXAM] ?? 0;
  }

  // ========================
  // EXAM TAKING
  // ========================

  /**
   * Start an exam
   */
  async startExam(
    examId: string,
    studentId: string,
    jwtPayload: JwtPayloadInterface | undefined,
    dto: StartExamDto,
    ipAddress?: string,
  ): Promise<StudentExamSubmissionEntity> {
    const validation = await this.validateExamAccess(examId, studentId, jwtPayload);
    
    if (!validation.canAccess) {
      throw new ForbiddenException(validation.reason);
    }

    const exam = validation.exam!;

    const now = new Date();
    if (now < new Date(exam.exam_start_time)) {
      throw new BadRequestException('Exam has not started yet');
    }
    if (now > new Date(exam.exam_end_time)) {
      throw new BadRequestException('Exam has ended');
    }

    let submission = await this.submissionRepo.findOne({
      where: { exam_id: examId, student_id: studentId },
    });

    if (submission) {
      if (submission.status === ExamSubmissionStatusEnum.IN_PROGRESS) {
        if (!submission.started_at) {
          // Reopened for a retake (P8-04): the clock starts now.
          const startedAt = new Date();
          submission.started_at = startedAt;
          submission.effective_deadline = computeEffectiveDeadline(exam, { started_at: startedAt });
          await this.submissionRepo.update({ id: submission.id }, { started_at: startedAt, effective_deadline: submission.effective_deadline });
        }
        return submission;
      }
      throw new BadRequestException('You have already started or completed this exam');
    }

    const totalQs = this.getOrderedQuestions(exam).length;
    const startedAt = new Date();

    submission = this.submissionRepo.create({
      student_id: studentId,
      exam_id: examId,
      status: ExamSubmissionStatusEnum.IN_PROGRESS,
      started_at: startedAt,
      effective_deadline: computeEffectiveDeadline(exam, { started_at: startedAt }),
      total_questions: totalQs,
      ip_address: ipAddress,
      user_agent: dto.user_agent,
      created_by: studentId,
      created_at: new Date(),
    });

    const studentCap = await this.getStudentCap(exam);
    if (studentCap <= 0) {
      return this.submissionRepo.save(submission);
    }

    // Lock the exam row so students starting at the same moment are counted one at a time
    // and cannot both take the last place.
    const newSubmission = submission;
    return this.dataSource.transaction(async (manager) => {
      await manager.query('SELECT id FROM exams WHERE id = $1 FOR UPDATE', [examId]);
      const submissions = manager.getRepository(StudentExamSubmissionEntity);
      if ((await submissions.count({ where: { exam_id: examId } })) >= studentCap) {
        throw new ForbiddenException(EXAM_FULL_MESSAGE);
      }
      return submissions.save(newSubmission);
    });
  }

  /**
   * Save an answer (auto-save)
   */
  async saveAnswer(
    examId: string,
    studentId: string,
    jwtPayload: JwtPayloadInterface | undefined,
    dto: SaveAnswerDto,
  ): Promise<StudentExamAnswerEntity> {
    const validation = await this.validateExamAccess(examId, studentId, jwtPayload, {
      forWrite: true,
    });
    if (!validation.canAccess) {
      throw new ForbiddenException(validation.reason);
    }

    const exam = validation.exam!;
    await this.assertExamOpenForTaking(exam, studentId);

    // Get submission
    const submission = await this.submissionRepo.findOne({
      where: { 
        exam_id: examId, 
        student_id: studentId,
      },
    });

    if (!submission) {
      throw new BadRequestException('Please start the exam first');
    }

    assertSubmissionWritable(exam, submission);

    // Validate question belongs to this exam
    const question = await this.questionRepo.findOne({
      where: { id: dto.question_id, exam: { id: examId } },
    });

    if (!question) {
      throw new BadRequestException('Invalid question');
    }

    // Check if answer already exists
    let answer = await this.answerRepo.findOne({
      where: { submission_id: submission.id, question_id: dto.question_id },
    });

    const wordCount = dto.text_answer 
      ? dto.text_answer.trim().split(/\s+/).filter(w => w.length > 0).length 
      : undefined;

    if (answer) {
      // Update existing answer
      answer.selected_answer = dto.selected_answer;
      answer.text_answer = dto.text_answer;
      answer.word_count = wordCount;
      answer.answered_at = new Date();
      answer.updated_at = new Date();
    } else {
      // Create new answer
      const answerData: Partial<StudentExamAnswerEntity> = {
        submission_id: submission.id,
        question_id: dto.question_id,
        selected_answer: dto.selected_answer,
        text_answer: dto.text_answer,
        answered_at: new Date(),
        created_by: studentId,
        created_at: new Date(),
      };

      if (wordCount !== undefined) {
        answerData.word_count = wordCount;
      }

      answer = this.answerRepo.create(answerData);
    }

    // Re-check under a row lock so a save racing a final submit cannot land after it.
    return this.dataSource.transaction(async (manager) => {
      const locked = await manager.getRepository(StudentExamSubmissionEntity).findOne({
        where: { id: submission.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) {
        throw new BadRequestException('Please start the exam first');
      }
      assertSubmissionWritable(exam, locked);
      return manager.getRepository(StudentExamAnswerEntity).save(answer);
    });
  }

  /**
   * Finalize a student's answersheet (manual submit, timeout auto-submit, or disqualification).
   */
  async finalizeAnswerSheet(
    examId: string,
    studentId: string,
    jwtPayload: JwtPayloadInterface | undefined,
    dto: SubmitAnswerSheetDto,
  ): Promise<FinalizeSubmissionResult> {
    if (dto.studentId && dto.studentId !== studentId) {
      throw new BadRequestException('studentId does not match the authenticated user');
    }

    const exam = await this.examPaperCache.getExamGraph(examId);

    if (!exam) {
      throw new NotFoundException('Exam not found');
    }

    await this.assertExamMatchesStudentWorkspace(exam, jwtPayload);

    const submission = await this.submissionRepo.findOne({
      where: { exam_id: examId, student_id: studentId },
    });

    if (!submission) {
      throw new BadRequestException('Please start the exam first');
    }


    if (FINALIZED_STATUSES.includes(submission.status)) {
      return {
        submission_id: submission.id,
        status: submission.status,
        saved_count: 0,
        total_score: submission.total_score ?? null,
        max_score: submission.max_score ?? null,
        already_finalized: true,
      };
    }

    // A time-up submit sent at zero arrives a little late; the grace window covers it.
    assertSubmissionWritable(exam, submission);

    const answersheet = dto.answersheet ?? {};
    const savedCount = await this.syncAnswersheetToSubmission(
      exam,
      submission,
      answersheet,
      studentId,
      { strict: false },
    );

    const reason = dto.reason ?? ExamFinalizeReasonEnum.MANUAL;
    let status = ExamSubmissionStatusEnum.SUBMITTED;
    if (reason === ExamFinalizeReasonEnum.TIMEOUT) {
      status = ExamSubmissionStatusEnum.AUTO_SUBMITTED;
    } else if (reason === ExamFinalizeReasonEnum.DISQUALIFIED && (await this.proctoringOf(exam)).auto_disqualify) {
      // Only an exam that auto-disqualifies does (P8-01, PRO-02); otherwise it is a normal submit.
      status = ExamSubmissionStatusEnum.DISQUALIFIED;
    }

    return this.completeSubmission(exam, submission, {
      status,
      savedCount,
      disqualificationReason: dto.disqualification_reason,
      proctoringEvents: dto.proctoring_events,
    });
  }

  /**
   * The exams.auto-submit job (worker, every minute): finalises abandoned attempts, i.e.
   * IN_PROGRESS past their deadline + 60 s grace, with the answers autosave already stored,
   * as AUTO_SUBMITTED. Attempts started before effective_deadline existed get their deadline
   * computed from the exam. Safe to run twice: completeSubmission only claims IN_PROGRESS rows.
   * Throws after the batch if any attempt failed, so the job is retried.
   */
  async autoSubmitExpired(
    now: Date = new Date(),
    batchSize = AUTO_SUBMIT_BATCH_SIZE,
  ): Promise<{ checked: number; submitted: number }> {
    const cutoff = new Date(now.getTime() - SUBMIT_GRACE_SECONDS * 1000);
    const candidates = await this.submissionRepo
      .createQueryBuilder('submission')
      .where('submission.status = :inProgress', { inProgress: ExamSubmissionStatusEnum.IN_PROGRESS })
      .andWhere('(submission.effective_deadline < :cutoff OR submission.effective_deadline IS NULL)', { cutoff })
      .orderBy('submission.started_at', 'ASC')
      .take(batchSize)
      .getMany();

    let submitted = 0;
    const failures: string[] = [];
    for (const candidate of candidates) {
      try {
        const exam = await this.examPaperCache.getExamGraph(candidate.exam_id);
        if (!exam || !isPastDeadlineWithGrace(exam, candidate, now)) {
          continue;
        }
        const result = await this.completeSubmission(exam, candidate, {
          status: ExamSubmissionStatusEnum.AUTO_SUBMITTED,
          savedCount: 0,
        });
        if (!result.already_finalized) {
          submitted += 1;
        }
      } catch (error) {
        failures.push(candidate.id);
        this.logger.error(
          `Auto-submit failed | submission=${candidate.id} error=${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    if (submitted > 0) {
      this.logger.log(`Auto-submitted ${submitted} expired attempt(s)`);
    }
    if (failures.length > 0) {
      throw new Error(`Auto-submit failed for ${failures.length} attempt(s): ${failures.join(', ')}`);
    }
    return { checked: candidates.length, submitted };
  }

  /**
   * Scores a submission and moves it from IN_PROGRESS to `status` with one conditional
   * update, so concurrent finalisers (the student's submit, the socket, the auto-submit
   * job) can only finalise it once. Used by finalizeAnswerSheet and autoSubmitExpired.
   */
  private async completeSubmission(
    exam: ExamEntity,
    submission: StudentExamSubmissionEntity,
    options: {
      status: ExamSubmissionStatusEnum;
      savedCount: number;
      disqualificationReason?: string;
      proctoringEvents?: SubmitAnswerSheetDto['proctoring_events'];
    },
  ): Promise<FinalizeSubmissionResult> {
    const { status, savedCount } = options;
    const ordered = this.getOrderedQuestions(exam);
    const hasObjective = ordered.some(
      (q) =>
        q.question_type === QuestionTypeEnum.OBJECTIVE ||
        isAutoScoredQuestion(q.category, q.sub_type),
    );
    const hasSubjective = ordered.some(
      (q) =>
        q.question_type === QuestionTypeEnum.SUBJECTIVE &&
        !isAutoScoredQuestion(q.category, q.sub_type),
    );

    if (hasObjective) {
      await this.calculateObjectiveScore(submission.id, exam);
    }
    if (hasSubjective) {
      await this.calculateSubjectiveMaxScore(submission.id, exam);
    }
    await this.syncSubmissionScoresFromExam(submission.id, exam);


    // Re-load after scoring so we merge the latest score columns.
    const toFinalize = await this.submissionRepo.findOne({ where: { id: submission.id } });
    if (!toFinalize) {
      throw new NotFoundException('Submission not found');
    }
    if (FINALIZED_STATUSES.includes(toFinalize.status)) {
      return {
        submission_id: toFinalize.id,
        status: toFinalize.status,
        saved_count: savedCount,
        total_score: toFinalize.total_score ?? null,
        max_score: toFinalize.max_score ?? null,
        already_finalized: true,
      };
    }

    toFinalize.status = status;
    toFinalize.submitted_at = new Date();
    toFinalize.updated_at = new Date();
    if (status === ExamSubmissionStatusEnum.DISQUALIFIED) {
      toFinalize.disqualification_reason =
        options.disqualificationReason?.trim() || 'Exam session disqualified.';
    }
    let incoming: ProctoringEventRecord[] = [];
    if (Array.isArray(options.proctoringEvents) && options.proctoringEvents.length) {
      const { serializeProctoringEvents, parseProctoringEvents } = await import(
        './utils/proctoring-events.util'
      );
      const existing = parseProctoringEvents(toFinalize.proctoring_events_json);
      incoming = options.proctoringEvents.map((event, index) => ({
        id: event.id || `client-${index}-${Date.now()}`,
        type: event.type,
        message: event.message || event.type,
        points: Number(event.points ?? 0),
        timestamp: event.timestamp || new Date().toISOString(),
        source: 'client' as const,
      }));
      toFinalize.proctoring_events_json = serializeProctoringEvents([...existing, ...incoming]);
    }
    this.applySubmissionGradingState(toFinalize, exam);

    // Conditional update prevents double-finalize races from socket + HTTP.
    const claim = await this.submissionRepo
      .createQueryBuilder()
      .update(StudentExamSubmissionEntity)
      .set({
        status: toFinalize.status,
        submitted_at: toFinalize.submitted_at,
        updated_at: toFinalize.updated_at,
        disqualification_reason: toFinalize.disqualification_reason,
        proctoring_events_json: toFinalize.proctoring_events_json,
        is_graded: toFinalize.is_graded,
        graded_at: toFinalize.graded_at,
        graded_by: toFinalize.graded_by,
        total_score: toFinalize.total_score,
        max_score: toFinalize.max_score,
      })
      .where('id = :id AND status = :inProgress', {
        id: toFinalize.id,
        inProgress: ExamSubmissionStatusEnum.IN_PROGRESS,
      })
      .execute();

    if (!claim.affected) {
      const existing = await this.submissionRepo.findOne({ where: { id: submission.id } });
      return {
        submission_id: submission.id,
        status: existing?.status ?? status,
        saved_count: savedCount,
        total_score: existing?.total_score ?? null,
        max_score: existing?.max_score ?? null,
        already_finalized: true,
      };
    }

    // The flags as rows too (P8-02); those already sent live are kept once.
    await this.proctoringEvents.record(
      { id: exam.id, organization_id: exam.organization_id ?? null },
      submission.student_id,
      ProctoringEventSourceEnum.SUBMIT,
      incoming.map((event) => ({ client_id: event.id, type: event.type, message: event.message, points: event.points, occurred_at: new Date(event.timestamp) })),
    );

    const result = await this.submissionRepo.findOne({ where: { id: submission.id } });

    return {
      submission_id: submission.id,
      status,
      saved_count: savedCount,
      total_score: result?.total_score ?? null,
      max_score: result?.max_score ?? null,
    };
  }

  /**
   * Save answers while writing (P8-05, PRO-09): the questions that changed since the browser's
   * last save, merged into the saved sheet and its answer rows; an empty value clears that answer.
   * Keys are question UUIDs; MCQ values are option UUIDs; essay values are text (max 10000 chars).
   * The abandoned-attempt job finalises with what was saved here.
   */
  async saveAnswerSheet(
    examId: string,
    studentId: string,
    jwtPayload: JwtPayloadInterface | undefined,
    dto: SubmitAnswerSheetDto,
  ): Promise<{ submission_id: string; saved_count: number; saved_at: string }> {
    if (dto.studentId && dto.studentId !== studentId) {
      throw new BadRequestException('studentId does not match the authenticated user');
    }

    const validation = await this.validateExamAccess(examId, studentId, jwtPayload, {
      forWrite: true,
    });
    if (!validation.canAccess) {
      throw new ForbiddenException(validation.reason);
    }

    const exam = validation.exam!;
    await this.assertExamOpenForTaking(exam, studentId);

    const answersheet = dto.answersheet;
    if (!answersheet || typeof answersheet !== 'object' || Array.isArray(answersheet)) {
      throw new BadRequestException('answersheet must be a non-array object');
    }

    const submission = await this.submissionRepo.findOne({
      where: {
        exam_id: examId,
        student_id: studentId,
      },
    });

    if (!submission) {
      throw new BadRequestException('Please start the exam first');
    }

    assertSubmissionWritable(exam, submission);

    const savedCount = await this.syncAnswersheetToSubmission(
      exam,
      submission,
      answersheet,
      studentId,
      { strict: false, merge: true },
    );

    return {
      submission_id: submission.id,
      saved_count: savedCount,
      saved_at: new Date().toISOString(),
    };
  }

  private async syncAnswersheetToSubmission(
    exam: ExamEntity,
    submission: StudentExamSubmissionEntity,
    answersheet: Record<string, string>,
    studentId: string,
    options: { strict: boolean; merge?: boolean },
  ): Promise<number> {
    const ordered = this.getOrderedQuestions(exam);
    const questionById = new Map(ordered.map((q) => [q.id, q]));

    for (const questionId of Object.keys(answersheet)) {
      if (!this.isUuidV4(questionId)) {
        throw new BadRequestException(`Invalid question id: ${questionId}`);
      }
      if (!questionById.has(questionId)) {
        throw new BadRequestException(`Unknown question id: ${questionId}`);
      }
    }

    await this.dataSource.transaction(async (manager) => {
      const submissionRepo = manager.getRepository(StudentExamSubmissionEntity);
      const answerRepo = manager.getRepository(StudentExamAnswerEntity);

      // Row lock: a concurrent finalize waits for this write, or this write sees it finished.
      const subRow = await submissionRepo.findOne({
        where: { id: submission.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!subRow) {
        throw new BadRequestException('No active exam session for this submission');
      }
      assertSubmissionWritable(exam, subRow);

      // A draft carries only what changed: merge it into the sheet saved so far.
      let saved: Record<string, unknown> = {};
      if (options.merge && subRow.answersheet_json) {
        try {
          saved = JSON.parse(subRow.answersheet_json) as Record<string, unknown>;
        } catch {
          saved = {};
        }
      }
      subRow.answersheet_json = JSON.stringify(options.merge ? { ...saved, ...answersheet } : answersheet);
      subRow.updated_at = new Date();
      await submissionRepo.save(subRow);

      // One read for all existing answers — avoids per-question findOne (N+1).
      const existingAnswers = await answerRepo.find({
        where: { submission_id: subRow.id },
      });
      const existingByQuestion = new Map(
        existingAnswers.map((row) => [row.question_id, row]),
      );

      const toSave: StudentExamAnswerEntity[] = [];
      const now = new Date();

      const queueSelected = (questionId: string, selected: CorrectAnswerEnum) => {
        const existing = existingByQuestion.get(questionId);
        if (existing) {
          Object.assign(existing, {
            selected_answer: selected,
            text_answer: null,
            media_url: null,
            word_count: null,
            answered_at: now,
            updated_at: now,
          });
          toSave.push(existing);
          return;
        }
        const row = answerRepo.create({
          submission_id: subRow.id,
          question_id: questionId,
          selected_answer: selected,
          answered_at: now,
          created_by: studentId,
          created_at: now,
        });
        existingByQuestion.set(questionId, row);
        toSave.push(row);
      };

      const queueText = (questionId: string, text: string, wordCount?: number | null) => {
        const existing = existingByQuestion.get(questionId);
        if (existing) {
          Object.assign(existing, {
            text_answer: text,
            selected_answer: null,
            media_url: null,
            word_count: wordCount ?? null,
            answered_at: now,
            updated_at: now,
          });
          toSave.push(existing);
          return;
        }
        const row = answerRepo.create({
          submission_id: subRow.id,
          question_id: questionId,
          text_answer: text,
          word_count: wordCount ?? undefined,
          answered_at: now,
          created_by: studentId,
          created_at: now,
        });
        existingByQuestion.set(questionId, row);
        toSave.push(row);
      };

      const queueMedia = (questionId: string, mediaUrl: string) => {
        const existing = existingByQuestion.get(questionId);
        if (existing) {
          Object.assign(existing, {
            media_url: mediaUrl,
            text_answer: null,
            selected_answer: null,
            word_count: null,
            answered_at: now,
            updated_at: now,
          });
          toSave.push(existing);
          return;
        }
        const row = answerRepo.create({
          submission_id: subRow.id,
          question_id: questionId,
          media_url: mediaUrl,
          answered_at: now,
          created_by: studentId,
          created_at: now,
        });
        existingByQuestion.set(questionId, row);
        toSave.push(row);
      };

      for (const [questionId, rawValue] of Object.entries(answersheet)) {
        const question = questionById.get(questionId)!;
        const value = rawValue === undefined || rawValue === null ? '' : String(rawValue);
        const trimmed = value.trim();

        if (!trimmed) {
          if (options.strict) {
            throw new BadRequestException(`Answer required for question ${questionId}`);
          }
          // Cleared by the student after an earlier save: clear the saved answer too.
          const existing = existingByQuestion.get(questionId);
          if (existing && (existing.selected_answer || existing.text_answer || existing.media_url)) {
            Object.assign(existing, { selected_answer: null, text_answer: null, media_url: null, word_count: null, updated_at: now });
            toSave.push(existing);
          }
          continue;
        }

        if (isAutoScoredQuestion(question.category, question.sub_type)) {
          if (
            question.sub_type === 'multiple-response' ||
            question.sub_type === 'matching-ordering' ||
            question.sub_type === 'fill-in-the-blanks' ||
            question.sub_type === 'answer-box' ||
            question.sub_type === 'sentence-completion' ||
            question.sub_type === 'summary-completion' ||
            question.sub_type === 'table-completion' ||
            question.sub_type === 'diagram-label' ||
            question.sub_type === 'short-answer'
          ) {
            queueText(questionId, trimmed, null);
            continue;
          }

          if (question.options_json?.length) {
            const validIds = new Set(question.options_json.map((o) => o.id));
            if (!validIds.has(trimmed)) {
              throw new BadRequestException(`Invalid option selection for question ${questionId}`);
            }
            const idx = question.options_json.findIndex((o) => o.id === trimmed);
            const selected = CORRECT_ANSWER_ENUM_BY_OPTION_INDEX[idx];
            queueSelected(questionId, selected);
            continue;
          }
        }

        if (question.question_type === QuestionTypeEnum.OBJECTIVE) {
          const slotCount = getObjectiveOptionSlotCount(question);
          const idx = findObjectiveOptionIndexBySubmittedId(questionId, trimmed, slotCount);
          if (idx === null) {
            throw new BadRequestException(`Invalid MCQ option selection for question ${questionId}`);
          }
          const selected = CORRECT_ANSWER_ENUM_BY_OPTION_INDEX[idx];
          if (!selected) {
            throw new BadRequestException(`Invalid MCQ option index for question ${questionId}`);
          }
          queueSelected(questionId, selected);
        } else {
          const isSpeaking =
            typeof question.sub_type === 'string' && question.sub_type.startsWith('speaking-part-');
          const looksLikeMedia =
            trimmed.startsWith('data:audio') ||
            trimmed.startsWith('/uploads/') ||
            trimmed.startsWith('http://') ||
            trimmed.startsWith('https://');

          if (isSpeaking || looksLikeMedia) {
            if (value.length > 5_000_000) {
              throw new BadRequestException(
                `Recording for question ${questionId} exceeds the maximum allowed size`,
              );
            }
            queueMedia(questionId, value);
            continue;
          }

          if (value.length > 10000) {
            throw new BadRequestException(
              `Essay answer for question ${questionId} exceeds 10000 characters`,
            );
          }
          const wordCount = trimmed.length
            ? trimmed.split(/\s+/).filter((w) => w.length > 0).length
            : 0;
          queueText(questionId, value, wordCount);
        }
      }

      if (toSave.length > 0) {
        await answerRepo.save(toSave);
      }
    });

    return Object.keys(answersheet).length;
  }

  private resolveSubmittedAnswerValue(
    answer: StudentExamAnswerEntity,
    question: ExamQuestionEntity,
  ): string {
    if (answer.text_answer?.trim()) {
      return answer.text_answer.trim();
    }
    if (answer.selected_answer && question.options_json?.length) {
      const idx = CORRECT_ANSWER_ENUM_BY_OPTION_INDEX.indexOf(answer.selected_answer);
      if (idx >= 0 && question.options_json[idx]) {
        return question.options_json[idx].id;
      }
    }
    if (answer.selected_answer) {
      const idx = CORRECT_ANSWER_ENUM_BY_OPTION_INDEX.indexOf(answer.selected_answer);
      if (idx >= 0) {
        return buildResponseOptionId(question.id, idx);
      }
    }
    return '';
  }

  /**
   * Calculate score for objective exam
   */
  private expectedCorrectAnswer(q: ExamQuestionEntity): CorrectAnswerEnum | undefined {
    if (q.correct_answer) {
      return q.correct_answer;
    }
    const idx = q.correct_option_index;
    if (idx === null || idx === undefined) {
      return undefined;
    }
    if (idx < 0 || idx >= CORRECT_ANSWER_ENUM_BY_OPTION_INDEX.length) {
      return undefined;
    }
    return CORRECT_ANSWER_ENUM_BY_OPTION_INDEX[idx];
  }

  private async calculateObjectiveScore(submissionId: string, exam: ExamEntity): Promise<void> {
    const submission = await this.submissionRepo.findOne({
      where: { id: submissionId },
    });

    if (!submission) return;

    const answers = await this.answerRepo.find({
      where: { submission_id: submissionId },
      relations: ['question'],
    });

    const ordered = this.getOrderedQuestions(exam);
    const questionMap = new Map(ordered.map((q) => [q.id, q]));

    let correctCount = 0;
    let wrongCount = 0;
    let totalScore = 0;

    const objectiveQs = ordered.filter(
      (q) =>
        q.question_type === QuestionTypeEnum.OBJECTIVE ||
        isAutoScoredQuestion(q.category, q.sub_type),
    );
    const maxObjective = objectiveQs.reduce((sum, q) => sum + (q.points ?? 1), 0);

    for (const answer of answers) {
      const question = questionMap.get(answer.question_id);
      if (!question) continue;

      const autoScored =
        isAutoScoredQuestion(question.category, question.sub_type) ||
        question.question_type === QuestionTypeEnum.OBJECTIVE;
      if (!autoScored) continue;

      const pts = question.points ?? 1;

      let isCorrect = false;
      if (isAutoScoredQuestion(question.category, question.sub_type) && question.answer_json) {
        const rawAnswer = this.resolveSubmittedAnswerValue(answer, question);
        isCorrect = scoreStudentAnswer(question, rawAnswer);
      } else {
        const expected = this.expectedCorrectAnswer(question);
        isCorrect = !!(expected && answer.selected_answer === expected);
      }

      if (isCorrect) {
        answer.is_correct = true;
        answer.marks_obtained = pts;
        correctCount++;
        totalScore += pts;
      } else if (answer.selected_answer || answer.text_answer) {
        answer.is_correct = false;
        const nm = exam.negative_mark_value ?? 0;
        const usePercentPenalty = nm > 0 && nm <= 100;
        const penalty = exam.is_negative_marking
          ? usePercentPenalty
            ? (nm / 100) * pts
            : nm
          : 0;
        answer.marks_obtained = exam.is_negative_marking ? -penalty : 0;
        wrongCount++;
        if (exam.is_negative_marking && penalty > 0) {
          totalScore -= Math.min(penalty, pts);
        }
      }
    }

    if (answers.length > 0) {
      await this.answerRepo.save(answers);
    }

    const answeredObjectiveIds = new Set(
      answers
        .filter((a) => {
          const q = questionMap.get(a.question_id);
          if (!q) return false;
          const auto =
            isAutoScoredQuestion(q.category, q.sub_type) ||
            q.question_type === QuestionTypeEnum.OBJECTIVE;
          return auto && (!!a.selected_answer || !!a.text_answer?.trim());
        })
        .map((a) => a.question_id),
    );
    const unanswered = objectiveQs.length - answeredObjectiveIds.size;

    submission.correct_answers = correctCount;
    submission.wrong_answers = wrongCount;
    submission.unanswered = Math.max(0, unanswered);
    submission.total_score = Math.max(0, totalScore);
    const prevMax = Number(submission.max_score || 0);
    submission.max_score = prevMax + maxObjective;

    await this.submissionRepo.save(submission);
  }

  /**
   * Calculate max score for subjective questions (per-question points)
   */
  private async calculateSubjectiveMaxScore(submissionId: string, exam: ExamEntity): Promise<void> {
    const submission = await this.submissionRepo.findOne({
      where: { id: submissionId },
    });

    if (!submission) return;

    const answers = await this.answerRepo.find({
      where: { submission_id: submissionId },
    });

    const ordered = this.getOrderedQuestions(exam);
    const subjectiveQs = ordered.filter(
      (q) =>
        q.question_type === QuestionTypeEnum.SUBJECTIVE &&
        !isAutoScoredQuestion(q.category, q.sub_type),
    );
    const maxScore = subjectiveQs.reduce(
      (sum, q) => sum + (q.points ?? q.marks_per_question ?? 0),
      0,
    );

    const answeredCount = answers.filter((a) => a.text_answer && a.text_answer.trim().length > 0).length;
    const unanswered = subjectiveQs.length - answeredCount;

    const prevMax = Number(submission.max_score || 0);
    submission.max_score = prevMax + maxScore;
    submission.unanswered = (submission.unanswered || 0) + Math.max(0, unanswered);
    submission.total_questions = ordered.length;

    await this.submissionRepo.save(submission);
  }

  /**
   * Report a violation (browser switch, tab switch, etc.)
   */
  async reportViolation(
    examId: string,
    studentId: string,
    jwtPayload: JwtPayloadInterface | undefined,
    dto: ReportViolationDto,
  ): Promise<void> {
    const validation = await this.validateExamAccess(examId, studentId, jwtPayload);
    if (!validation.canAccess) {
      throw new ForbiddenException(validation.reason);
    }

    await this.assertExamOpenForTaking(validation.exam!, studentId);

    const submission = await this.submissionRepo.findOne({
      where: { 
        exam_id: examId, 
        student_id: studentId,
        status: ExamSubmissionStatusEnum.IN_PROGRESS,
      },
    });

    if (!submission) {
      throw new BadRequestException('No active exam session');
    }

    switch (dto.violation_type) {
      case 'BROWSER_SWITCH':
      case 'browser-switch':
      case 'window-blur':
        submission.browser_switch_count += 1;
        break;
      case 'TAB_SWITCH':
      case 'tab-switch':
        submission.tab_switch_count += 1;
        break;
    }

    const { appendProctoringEvent } = await import('./utils/proctoring-events.util');
    submission.proctoring_events_json = appendProctoringEvent(submission.proctoring_events_json, {
      id: `rest-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      type: dto.violation_type,
      message: dto.details || dto.violation_type,
      points: Number(dto.points ?? 0),
      timestamp: dto.timestamp || new Date().toISOString(),
      source: 'rest',
    });

    await this.submissionRepo.save(submission);
  }

  private async assertExamOpenForTaking(exam: ExamEntity, studentId: string): Promise<void> {
    const now = new Date();
    const start = new Date(exam.exam_start_time);
    const end = new Date(exam.exam_end_time);

    if (now < start) {
      throw new ForbiddenException('Exam has not started yet');
    }

    if (now > end) {
      const inProgress = await this.submissionRepo.findOne({
        where: {
          exam_id: exam.id,
          student_id: studentId,
          status: ExamSubmissionStatusEnum.IN_PROGRESS,
        },
      });
      if (!inProgress) {
        throw new ForbiddenException('Exam has ended');
      }
    }
  }

  /**
   * Get exam result for student
   */
  async getExamResult(
    examId: string,
    studentId: string,
    jwtPayload?: JwtPayloadInterface,
  ) {
    const submission = await this.submissionRepo.findOne({
      where: { 
        exam_id: examId, 
        student_id: studentId,
        status: In([ExamSubmissionStatusEnum.SUBMITTED, ExamSubmissionStatusEnum.AUTO_SUBMITTED]),
      },
      relations: [
        'exam',
        'exam.questions',
        'exam.primary_subject',
        'exam.questionSections',
        'exam.questionSections.subject',
        'exam.questionSections.questions',
      ],
    });

    if (!submission) {
      throw new NotFoundException('No submission found for this exam');
    }

    await this.assertExamMatchesStudentWorkspace(submission.exam, jwtPayload);

    if (
      examHasManualQuestions(submission.exam) &&
      !submission.exam.result_published_at
    ) {
      // A code the apps act on (mobile-api #351): "your result shows here once your teacher publishes it".
      throw new ForbiddenException({ message: 'Result has not been published yet', code: 'RESULT_NOT_PUBLISHED' });
    }

    const answers = await this.answerRepo.find({
      where: { submission_id: submission.id },
    });
    const answerByQuestionId = new Map(answers.map((answer) => [answer.question_id, answer]));
    const scores = resolveSubmissionScores(submission.exam, answers);
    const grade = await this.gradingScales.gradeFor(submission.exam.organization_id ?? null, scores.percentage);
    const questions = buildSubmissionQuestions(submission.exam, answerByQuestionId);
    const manualQuestions = getManualQuestions(submission.exam);
    const autoQuestions = getAutoScoredQuestions(submission.exam);
    const manualGradedCount = manualQuestions.filter((question) => {
      const answer = answerByQuestionId.get(question.id);
      return answer?.marks_obtained !== undefined && answer?.marks_obtained !== null;
    }).length;

    return {
      exam_id: submission.exam_id,
      subject: resolveExamSubjectLabel(submission.exam),
      exam_type: submission.exam.exam_type,
      submitted_at: submission.submitted_at,
      status: submission.status,
      total_questions: submission.total_questions,
      correct_answers: submission.correct_answers,
      wrong_answers: submission.wrong_answers,
      unanswered: submission.unanswered,
      total_score: scores.total_score,
      max_score: scores.max_score,
      percentage: scores.percentage,
      grade,
      submission: {
        submission_id: submission.id,
        exam_id: submission.exam_id,
        student_id: submission.student_id,
        student_name: null,
        email: null,
        phone: null,
        submitted_at: submission.submitted_at ?? null,
        status: submission.status,
        total_score: scores.total_score,
        max_score: scores.max_score,
        percentage: scores.percentage ?? 0,
        grade,
        is_graded: submission.is_graded,
        grading_status: submission.is_graded
          ? SubmissionGradingStatusEnum.GRADED
          : SubmissionGradingStatusEnum.PENDING,
      },
      questions,
      totals: {
        manual_total_count: manualQuestions.length,
        manual_graded_count: manualGradedCount,
        auto_total_count: autoQuestions.length,
        auto_graded_count: autoQuestions.filter((question) => {
          const answer = answerByQuestionId.get(question.id);
          return answer?.marks_obtained !== undefined && answer?.marks_obtained !== null;
        }).length,
      },
    };
  }

  // ========================
  // TEACHER GRADING
  // ========================

  async getSubmissionForGrading(
    examId: string,
    submissionId: string,
    jwtPayload: JwtPayloadInterface,
  ): Promise<Record<string, unknown>> {
    // The teacher who made it grades; the class teacher of the student's section only reads it.
    const exam = await this.loadExamForGrading(examId);
    const scope = await this.readAccess.scope(exam, jwtPayload);
    const submission = await this.loadGradableSubmission(examId, submissionId);
    if (scope.students && !scope.students.has(submission.student_id)) {
      throw new ForbiddenException('You do not have permission to view this submission');
    }
    const answers = await this.answerRepo.find({
      where: { submission_id: submission.id },
    });
    const answerByQuestionId = new Map(answers.map((answer) => [answer.question_id, answer]));
    const scores = resolveSubmissionScores(exam, answers);
    // Only the teacher who made it grades (owners and admins read, as in the results summary).
    const viewOnly = scope.view_only || (jwtPayload.role === RolesEnum.TEACHER && exam.created_by !== jwtPayload.id);
    if (!viewOnly) {
      persistSubmissionScores(submission, scores);
      submission.updated_at = new Date();
      await this.submissionRepo.save(submission);
    }
    const grade = await this.gradingScales.gradeFor(exam.organization_id ?? null, scores.percentage);

    const questions = buildSubmissionQuestions(exam, answerByQuestionId);
    const manualQuestions = getManualQuestions(exam);
    const autoQuestions = getAutoScoredQuestions(exam);
    const manualGradedCount = manualQuestions.filter((question) => {
      const answer = answerByQuestionId.get(question.id);
      return answer?.marks_obtained !== undefined && answer?.marks_obtained !== null;
    }).length;

    return {
      submission: {
        submission_id: submission.id,
        exam_id: submission.exam_id,
        student_id: submission.student_id,
        student_name: submission.student?.full_name ?? null,
        email: submission.student?.email ?? null,
        phone: submission.student?.phone ?? null,
        submitted_at: submission.submitted_at ?? null,
        status: submission.status,
        total_score: scores.total_score,
        max_score: scores.max_score,
        percentage: scores.percentage,
        grade,
        is_graded: submission.is_graded,
        grading_status: submission.is_graded
          ? SubmissionGradingStatusEnum.GRADED
          : SubmissionGradingStatusEnum.PENDING,
        view_only: viewOnly,
      },
      questions,
      totals: {
        manual_total_count: manualQuestions.length,
        manual_graded_count: manualGradedCount,
        auto_total_count: autoQuestions.length,
        auto_graded_count: autoQuestions.filter((question) => {
          const answer = answerByQuestionId.get(question.id);
          return answer?.marks_obtained !== undefined && answer?.marks_obtained !== null;
        }).length,
      },
    };
  }

  async saveSubmissionGrades(
    examId: string,
    submissionId: string,
    dto: GradeSubmissionDto,
    jwtPayload: JwtPayloadInterface,
  ): Promise<Record<string, unknown>> {
    const exam = await this.assertTeacherOwnsExam(examId, jwtPayload);
    await assertExamSessionOpen(this.sessionRepo, exam.session_id);
    const submission = await this.loadGradableSubmission(examId, submissionId);
    const manualQuestionMap = new Map(
      getManualQuestions(exam).map((question) => [question.id, question]),
    );
    // After results are published, every changed mark is traced (design §8.11).
    const previousTotal = submission.total_score ?? null;
    const changedMarks: Record<string, { before: number | null; after: number }> = {};

    for (const grade of dto.grades) {
      const question = manualQuestionMap.get(grade.question_id);
      if (!question) {
        throw new BadRequestException(`Question ${grade.question_id} is not a manual grading question`);
      }

      const maxPoints = question.points ?? question.marks_per_question ?? 0;
      if (grade.marks_obtained > maxPoints) {
        throw new BadRequestException(
          `Marks for question ${grade.question_id} cannot exceed ${maxPoints}`,
        );
      }

      let answer = await this.answerRepo.findOne({
        where: {
          submission_id: submission.id,
          question_id: grade.question_id,
        },
      });

      const previousMarks = answer?.marks_obtained ?? null;
      if (previousMarks === null || Number(previousMarks) !== Number(grade.marks_obtained)) {
        changedMarks[grade.question_id] = {
          before: previousMarks === null ? null : Number(previousMarks),
          after: Number(grade.marks_obtained),
        };
      }

      if (answer) {
        answer.marks_obtained = grade.marks_obtained;
        if (grade.explanation !== undefined) {
          answer.grader_explanation = grade.explanation.trim() || null;
        }
        answer.updated_at = new Date();
        answer.updated_by = jwtPayload.id;
        await this.answerRepo.save(answer);
      } else {
        answer = this.answerRepo.create({
          submission_id: submission.id,
          question_id: grade.question_id,
          marks_obtained: grade.marks_obtained,
          grader_explanation: grade.explanation?.trim() || null,
          created_by: jwtPayload.id,
          created_at: new Date(),
        });
        await this.answerRepo.save(answer);
      }
    }

    await this.recomputeSubmissionTotalScore(submission.id, exam);

    const answers = await this.answerRepo.find({
      where: { submission_id: submission.id },
    });
    const answerByQuestionId = new Map(answers.map((answer) => [answer.question_id, answer]));
    const allManualGraded = [...manualQuestionMap.values()].every((question) => {
      const answer = answerByQuestionId.get(question.id);
      return answer?.marks_obtained !== undefined && answer?.marks_obtained !== null;
    });

    submission.is_graded = allManualGraded || manualQuestionMap.size === 0;
    submission.graded_at = submission.is_graded ? new Date() : null;
    submission.graded_by = submission.is_graded ? jwtPayload.id : null;
    submission.updated_at = new Date();
    submission.updated_by = jwtPayload.id;
    const scores = resolveSubmissionScores(exam, answers);
    persistSubmissionScores(submission, scores);
    await this.submissionRepo.save(submission);

    const changedQuestionIds = Object.keys(changedMarks);
    if (exam.result_published_at && changedQuestionIds.length > 0) {
      this.audit.record({
        action: AUDIT_ACTIONS.GRADE_UPDATE,
        organizationId: exam.organization_id ?? TenantContext.current()?.organizationId,
        actorId: jwtPayload.id,
        entityType: 'student_exam_submission',
        entityId: submission.id,
        before: {
          total_score: previousTotal === null ? null : Number(previousTotal),
          marks: Object.fromEntries(changedQuestionIds.map((id) => [id, changedMarks[id].before])),
        },
        after: {
          total_score: scores.total_score,
          marks: Object.fromEntries(changedQuestionIds.map((id) => [id, changedMarks[id].after])),
          exam_id: exam.id,
          student_id: submission.student_id,
        },
      });
    }

    const manualGradedCount = [...manualQuestionMap.values()].filter((question) => {
      const answer = answerByQuestionId.get(question.id);
      return answer?.marks_obtained !== undefined && answer?.marks_obtained !== null;
    }).length;

    return {
      submission_id: submission.id,
      total_score: scores.total_score,
      max_score: scores.max_score,
      percentage: scores.percentage,
      grade: await this.gradingScales.gradeFor(exam.organization_id ?? null, scores.percentage),
      is_graded: submission.is_graded,
      grading_status: submission.is_graded
        ? SubmissionGradingStatusEnum.GRADED
        : SubmissionGradingStatusEnum.PENDING,
      manual_graded_count: manualGradedCount,
      manual_total_count: manualQuestionMap.size,
    };
  }

  private applySubmissionGradingState(
    submission: StudentExamSubmissionEntity,
    exam: ExamEntity,
  ): void {
    const hasManualQuestions = examHasManualQuestions(exam);
    submission.is_graded = !hasManualQuestions;
    submission.graded_at = hasManualQuestions ? null : new Date();
    submission.graded_by = null;
  }

  private async assertTeacherOwnsExam(
    examId: string,
    jwtPayload: JwtPayloadInterface,
  ): Promise<ExamEntity> {
    const exam = await this.loadExamForGrading(examId);

    if (
      jwtPayload.role === RolesEnum.TEACHER &&
      exam.created_by !== jwtPayload.id
    ) {
      throw new ForbiddenException('You do not have permission to grade this exam');
    }

    return exam;
  }

  private async loadExamForGrading(examId: string): Promise<ExamEntity> {
    const exam = await this.examRepo.findOne({
      where: { id: examId },
      relations: [
        'questions',
        'questionSections',
        'questionSections.questions',
        'questionSections.subject',
        'primary_subject',
        'class',
      ],
    });

    if (!exam) {
      throw new NotFoundException('Exam not found');
    }

    return exam;
  }

  private async loadGradableSubmission(
    examId: string,
    submissionId: string,
  ): Promise<StudentExamSubmissionEntity> {
    const submission = await this.submissionRepo.findOne({
      where: { id: submissionId, exam_id: examId },
      relations: ['student'],
    });

    if (!submission) {
      throw new NotFoundException('Submission not found');
    }

    const reviewable = [
      ...FINALIZED_SUBMISSION_STATUSES,
      ExamSubmissionStatusEnum.DISQUALIFIED,
    ];
    if (!reviewable.includes(submission.status)) {
      throw new BadRequestException('Only submitted or disqualified exams can be reviewed');
    }

    return submission;
  }

  private async syncSubmissionScoresFromExam(
    submissionId: string,
    exam: ExamEntity,
  ): Promise<void> {
    const answers = await this.answerRepo.find({
      where: { submission_id: submissionId },
    });
    const scores = resolveSubmissionScores(exam, answers);
    await this.submissionRepo.update(
      { id: submissionId },
      {
        total_score: scores.total_score,
        max_score: scores.max_score,
        updated_at: new Date(),
      },
    );
  }

  private async recomputeSubmissionTotalScore(
    submissionId: string,
    exam?: ExamEntity,
  ): Promise<void> {
    if (exam) {
      await this.syncSubmissionScoresFromExam(submissionId, exam);
      return;
    }

    const answers = await this.answerRepo.find({
      where: { submission_id: submissionId },
    });

    const totalScore = answers.reduce((sum, answer) => {
      if (answer.marks_obtained === undefined || answer.marks_obtained === null) {
        return sum;
      }
      return sum + Number(answer.marks_obtained);
    }, 0);

    await this.submissionRepo.update(
      { id: submissionId },
      {
        total_score: Math.max(0, totalScore),
        updated_at: new Date(),
      },
    );
  }

  private extractSampleAnswer(question: ExamQuestionEntity): string | null {
    if (question.sample_answer) {
      return question.sample_answer;
    }

    if (question.answer_json?.type === AnswerValueTypeEnum.TEXT) {
      return question.answer_json.value?.[0] ?? null;
    }

    return null;
  }
}
