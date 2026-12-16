import { PlanLimitReachedException } from 'src/subscriptions/entitlements.service';
import { TenantContext } from 'src/common/tenancy/tenant-context';
import { tenantScoped } from 'src/common/tenancy/tenant-repository';
import { SoloOrganizationService } from 'src/organizations/solo-organization.service';
import { soloOrganizationOf } from 'src/organizations/organization-rules';
import {
  Injectable,
  BadRequestException,
  Logger,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ExamReadAccessService, ExamReadScope } from './exam-read-access.service';
import { DataSource, DeepPartial, EntityManager, Repository, In, WhereExpressionBuilder } from 'typeorm';
import { buildResponseOptionId } from './utils/exam-option-ids.util';
import { ExamEntity, ExamTypeEnum } from './entities/exam.entity';
import { DEFAULT_DISQUALIFY_THRESHOLD, ExamProctoringSettings, proctoringOptions, ProctoringOptions, settingsProblem } from './proctoring-settings';
import {
  ExamQuestionEntity,
  QuestionTypeEnum,
  CorrectAnswerEnum,
  CORRECT_ANSWER_ENUM_BY_OPTION_INDEX,
} from './entities/exam-question.entity';
import { ExamQuestionSectionEntity } from './entities/exam-question-section.entity';
import { CreateObjectiveExamDto, CreateSubjectiveExamDto } from './dto/create-exam.dto';
import {
  CreateExamWizardDto,
  WizardChildQuestionDto,
  WizardGradedQuestionDto,
  WizardPassageQuestionDto,
  WizardUngradedQuestionDto,
  WizardIeltsQuestionDto,
  WizardProctoringDto,
} from './dto/create-exam-wizard.dto';
import { JwtPayloadInterface } from 'src/auth/interfaces/jwt-payload.interface';
import { UserEntity } from 'src/user/entities/user.entity';
import { ClassEntity } from 'src/classes/entities/class.entity';
import { AcademicSessionEntity, AcademicSessionStatusEnum } from 'src/academics/entities/academic-session.entity';
import { CourseOfferingEntity } from 'src/academics/entities/course-offering.entity';
import { EnrolmentEntity } from 'src/academics/entities/enrolment.entity';
import { OfferingTeacherEntity } from 'src/academics/entities/offering-teacher.entity';
import { assertExamSessionOpen } from 'src/academics/session-lock';
import {
  activeEnrolmentCondition,
  countActiveByClass,
  countRosterByOffering,
  examClassAudience,
  inOfferingRosterCondition,
  isActiveInClass,
  isInExamClassAudience,
  promotedFromExamClassCondition,
  wasPromotedOutOfClass,
} from 'src/academics/enrolment-queries';
import { RolesEnum } from 'src/common/enums/roles.enum';
import { ActiveStatusEnum } from 'src/common/enums/active-status.enum';
import { generatePublicId } from 'src/common/utils/public-id.util';
import { NotificationsService } from 'src/notifications/notifications.service';
import { NOTIFICATION_EVENTS } from 'src/notifications/notification.constants';
import { SubjectService } from 'src/subjects/subject.service';
import { EntitlementsService } from 'src/subscriptions/entitlements.service';
import { FeatureKey, LimitKey } from 'src/subscriptions/constants/feature-catalog';
import { ExamLifecycleStatusEnum, ExamKindEnum, TestAudienceEnum } from './enums/exam-wizard.enums';
import { QuestionCategoryEnum, IELTS_MANUAL_SUB_TYPES } from './enums/question.enums';
import { ExamCategoryEnum, getModuleLabel, isValidModuleKeyForCategory } from './enums/exam-category.enum';
import {
  mapAnswerForStorage,
  mapMatchingForStorage,
  mapOptionsForStorage,
  normalizePoints,
  normalizeStoredMediaUrl,
  parseWizardQuestion,
  resolveQuestionId,
  syncLegacyOptionColumns,
  validateSubjectQuestions,
} from './utils/exam-question.util';
import { resolveExamSubjectLabel } from './utils/exam-subject.util';
import {
  ExamSubmissionStatusEnum,
  StudentExamSubmissionEntity,
} from './entities/student-exam-answer.entity';
import {
  computeEffectiveDeadline,
  computeRemainingTimeSeconds,
} from './utils/exam-deadline.util';
import { GradingListQueryDto, GradingSummaryQueryDto } from './dto/grade-submission.dto';
import { GradingStatusEnum, SubmissionGradingStatusEnum } from './enums/grading-status.enum';
import {
  computeExamTotalMarks,
  computeGradingStatus,
  computePercentage,
  examHasManualQuestions,
  FINALIZED_SUBMISSION_STATUSES,
  TEACHER_VISIBLE_SUBMISSION_STATUSES,
} from './utils/exam-grading.util';
import { OrganizationAccessService } from 'src/organizations/organization-access.service';
import { OrgContext } from 'src/organizations/interfaces/org-context.interface';
import { OrganizationMemberRoleEnum } from 'src/organizations/enums/organization-member-role.enum';
import { ClassService } from 'src/classes/class.service';
import { ExamPaperCacheService } from './exam-paper-cache.service';
import { shuffleStudentPaper } from './utils/exam-shuffle.util';
import { AUDIT_ACTIONS } from 'src/audit/audit-actions';
import { AuditService } from 'src/audit/audit.service';
import { GradingScaleService } from 'src/performance/grading-scale.service';
import { gradeForPercentage } from 'src/performance/grading-scale.util';

type ExamListMetrics = {
  participant_count: number;
  submitted_count: number;
};

type StudentAssignedExamListItem = {
  id: string;
  test_name: string | null;
  subject: string | null;
  test_audience: string | null;
  duration_minutes: number | null;
  exam_start_time: Date;
  exam_end_time: Date;
  class_id: string | null;
  class_name: string | null;
  created_user_name: string | null;
  status: ExamLifecycleStatusEnum;
  participant_count: number;
  submitted_count: number;
  exam_category: string | null;
};

type ExamQuestionResponse = Record<string, unknown>;
type ExamSubjectResponse = {
  id: string | null;
  name: string | null;
  code: string | null;
  moduleKey?: string | null;
  questions: ExamQuestionResponse[];
};

@Injectable()
export class ExamService {
  private readonly logger = new Logger(ExamService.name);

  constructor(
    @InjectRepository(ExamEntity)
    private readonly examRepo: Repository<ExamEntity>,

    @InjectRepository(ExamQuestionEntity)
    private readonly questionRepo: Repository<ExamQuestionEntity>,

    @InjectRepository(UserEntity)
    private readonly userRepo: Repository<UserEntity>,

    @InjectRepository(ClassEntity)
    private readonly classRepo: Repository<ClassEntity>,

    @InjectRepository(EnrolmentEntity)
    private readonly enrolmentRepo: Repository<EnrolmentEntity>,

    @InjectRepository(StudentExamSubmissionEntity)
    private readonly submissionRepo: Repository<StudentExamSubmissionEntity>,

    private readonly notifications: NotificationsService,
    private readonly subjectService: SubjectService,
    private readonly entitlementsService: EntitlementsService,
    private readonly dataSource: DataSource,
    private readonly organizationAccessService: OrganizationAccessService,
    private readonly classService: ClassService,
    private readonly examPaperCache: ExamPaperCacheService,
    private readonly soloOrganizations: SoloOrganizationService,
    @InjectRepository(CourseOfferingEntity)
    private readonly offeringRepo: Repository<CourseOfferingEntity>,
    @InjectRepository(AcademicSessionEntity)
    private readonly sessionRepo: Repository<AcademicSessionEntity>,
    private readonly audit: AuditService,
    private readonly gradingScales: GradingScaleService,
    private readonly readAccess: ExamReadAccessService,
  ) {}

  private async assertOrgWizardClassAndSubject(
    jwtPayload: JwtPayloadInterface,
    orgContext: OrgContext,
    publishState: CreateExamWizardDto['publishState'],
    primarySubjectId: string | null,
  ): Promise<void> {
    if (publishState.testAudience !== TestAudienceEnum.SELECTED_CLASS || !publishState.selectedClassId) {
      throw new BadRequestException('Organization tests must be assigned to a selected class');
    }

    const cls = await this.classRepo.findOne({ where: { id: publishState.selectedClassId } });
    if (!cls) {
      throw new BadRequestException('Class not found');
    }
    if (cls.organization_id !== orgContext.organizationId) {
      throw new ForbiddenException('Class does not belong to this organization');
    }

    const canCreateForClass = await this.organizationAccessService.canCreateExam(
      jwtPayload.id,
      orgContext.organizationId,
      cls.id,
    );
    if (!canCreateForClass) {
      throw new ForbiddenException(
        'You can only create exams for organization classes assigned to you',
      );
    }

    if (primarySubjectId) {
      await this.classService.assertTeacherAssignedToClassSubject(
        cls.id,
        jwtPayload.id,
        primarySubjectId,
      );
    }
  }

  /**
   * A subject-class test (FND-19): the subject class must be in the selected class and in an open
   * session, and the creator must teach it unless they own or run the organisation.
   */
  private async resolveExamOffering(
    publishState: CreateExamWizardDto['publishState'],
    jwtPayload: JwtPayloadInterface,
    orgContext?: OrgContext | null,
  ): Promise<CourseOfferingEntity | null> {
    if (!publishState.selectedOfferingId) return null;
    if (publishState.testAudience !== TestAudienceEnum.SELECTED_CLASS || !publishState.selectedClassId) {
      throw new BadRequestException('A subject class needs a class audience');
    }
    const organizationId = orgContext?.organizationId ?? TenantContext.requireOrganizationId();
    const offering = await this.offeringRepo.findOne({
      where: { id: publishState.selectedOfferingId, organization_id: organizationId },
      relations: ['section', 'session'],
    });
    if (!offering || offering.section?.class_id !== publishState.selectedClassId) {
      throw new BadRequestException('This subject class is not part of the selected class');
    }
    if (offering.session?.status === AcademicSessionStatusEnum.CLOSED) {
      throw new BadRequestException('This session is closed; the owner can reopen it');
    }
    const managesOrganization =
      !orgContext?.organizationId ||
      orgContext.memberRole === OrganizationMemberRoleEnum.OWNER ||
      orgContext.memberRole === OrganizationMemberRoleEnum.ADMIN;
    if (!managesOrganization) {
      const teaches = await this.dataSource
        .getRepository(OfferingTeacherEntity)
        .count({ where: { offering_id: offering.id, teacher_id: jwtPayload.id } });
      if (teaches === 0) {
        throw new ForbiddenException('You can only create tests for subject classes you teach');
      }
    }
    return offering;
  }

  /**
   * Unified wizard create (graded / ungraded / passage questions)
   */
  /** What a teacher may choose for proctoring on the workspace's plan (P8-01). */
  async proctoringOptionsFor(organizationId: string): Promise<ProctoringOptions> {
    return proctoringOptions((await this.entitlementsService.getEntitlements(organizationId)).features);
  }

  /**
   * The proctoring columns to save: the form's choice, checked against the plan; left out, the
   * exam keeps what it has (edit) or gets the plan's best level with auto-disqualify off (new).
   */
  private async resolveProctoring(accountId: string, input: WizardProctoringDto | undefined, existing: ExamEntity | null): Promise<ExamProctoringSettings> {
    const features = (await this.entitlementsService.getEntitlements(accountId)).features;
    if (!input) {
      if (existing) {
        return {
          proctoring_level: existing.proctoring_level,
          proctoring_checks_off: existing.proctoring_checks_off ?? [],
          auto_disqualify: existing.auto_disqualify,
          disqualify_threshold: existing.disqualify_threshold,
          disqualify_checks: existing.disqualify_checks ?? null,
          alert_flags: existing.alert_flags ?? null,
        };
      }
      return {
        proctoring_level: proctoringOptions(features).default_level,
        proctoring_checks_off: [],
        auto_disqualify: false,
        disqualify_threshold: DEFAULT_DISQUALIFY_THRESHOLD,
        disqualify_checks: null,
        alert_flags: null,
      };
    }
    const settings: ExamProctoringSettings = {
      proctoring_level: input.level,
      proctoring_checks_off: [...new Set(input.checks_off ?? [])],
      auto_disqualify: input.auto_disqualify ?? false,
      disqualify_threshold: input.disqualify_threshold ?? existing?.disqualify_threshold ?? DEFAULT_DISQUALIFY_THRESHOLD,
      disqualify_checks: input.disqualify_checks?.length ? [...new Set(input.disqualify_checks)] : null,
      alert_flags: input.alert_flags ?? null,
    };
    const problem = settingsProblem(features, settings);
    if (problem === 'CHECKS_INVALID') {
      throw new BadRequestException({ message: 'Choose proctoring checks of this level', code: 'EXAM_PROCTORING_INVALID' });
    }
    if (problem) {
      throw new ForbiddenException({
        message:
          problem === 'LEVEL_NOT_IN_PLAN'
            ? 'This proctoring level is not on your plan. Please upgrade.'
            : problem === 'ALERTS_NOT_IN_PLAN'
              ? 'Live alerts are not on your plan. Please upgrade.'
              : 'Auto-disqualification is not on your plan. Please upgrade.',
        code:
          problem === 'LEVEL_NOT_IN_PLAN'
            ? 'EXAM_PROCTORING_LEVEL_NOT_IN_PLAN'
            : problem === 'ALERTS_NOT_IN_PLAN'
              ? 'EXAM_PROCTORING_ALERTS_NOT_IN_PLAN'
              : 'EXAM_AUTO_DISQUALIFY_NOT_IN_PLAN',
      });
    }
    return settings;
  }

  async createFromWizard(
    dto: CreateExamWizardDto,
    jwtPayload: JwtPayloadInterface,
    orgContext?: OrgContext | null,
  ) {
    const { formState, subjects, publishState } = dto;

    if (orgContext?.organizationId) {
      const membership = await this.organizationAccessService.requireApprovedMember(
        orgContext.organizationId,
        jwtPayload.id,
      );
      if (
        membership.role === OrganizationMemberRoleEnum.ASSISTANT ||
        membership.role === OrganizationMemberRoleEnum.STUDENT
      ) {
        throw new ForbiddenException('Your organization role cannot create exams');
      }
    }

    // The workspace's plan decides (P2-02): the school's, or the teacher's own SOLO organisation's.
    const accountId = orgContext?.organizationId ?? TenantContext.requireOrganizationId();
    const canCreate = await this.entitlementsService.canCreateExam(accountId);
    if (!canCreate.allowed) {
      throw new PlanLimitReachedException(canCreate.limit ?? 'max_exams_per_month', canCreate.reason ?? 'Plan limit reached');
    }

    if (formState.isModelTest) {
      await this.entitlementsService.assertFeature(
        accountId,
        FeatureKey.ALLOW_MODEL_TESTS,
        'Model tests are not available on your plan. Please upgrade to Pro.',
      );
    }

    for (const subj of subjects) {
      for (const raw of subj.questions) {
        const parsed = parseWizardQuestion(raw);
        if (parsed.kind === 'ungraded') {
          await this.entitlementsService.assertFeature(
            accountId,
            FeatureKey.ALLOW_UNGRADED_QUESTIONS,
            'Ungraded questions are not available on your plan. Please upgrade.',
          );
        }
        if (parsed.kind === 'passage') {
          await this.entitlementsService.assertFeature(
            accountId,
            FeatureKey.ALLOW_PASSAGE_QUESTIONS,
            'Passage questions are not available on your plan. Please upgrade.',
          );
        }
        const questionImage = (raw as { image?: unknown }).image;
        if (questionImage) {
          await this.entitlementsService.assertFeature(
            accountId,
            FeatureKey.ALLOW_QUESTION_IMAGES,
            'Question images are not available on your plan. Please upgrade.',
          );
        }
      }
    }

    if (publishState.scheduleAt >= publishState.endingAt) {
      throw new BadRequestException('Start time must be before end time');
    }
    const proctoring = await this.resolveProctoring(accountId, formState.proctoring, null);

    if (formState.allowNegativeMarking) {
      const v = Number(formState.negativeMarking);
      if (
        formState.negativeMarking === undefined ||
        formState.negativeMarking === null ||
        Number.isNaN(v) ||
        v <= 0 ||
        v > 100
      ) {
        throw new BadRequestException(
          'Negative marking must be a percentage between 1 and 100 when enabled',
        );
      }
    }

    const examCategory = formState.examCategory ?? ExamCategoryEnum.ACADEMIC;

    if (examCategory === ExamCategoryEnum.ACADEMIC) {
      const subjectIds = subjects.map((s) => s.id);
      await this.subjectService.assertSubjectsExist(subjectIds);
    } else if (examCategory === ExamCategoryEnum.IELTS) {
      for (const subj of subjects) {
        const moduleKey = subj.moduleKey ?? subj.id;
        if (!isValidModuleKeyForCategory(examCategory, moduleKey)) {
          throw new BadRequestException(`Invalid module key "${moduleKey}" for ${examCategory} exam`);
        }
      }
    }

    for (const subj of subjects) {
      validateSubjectQuestions(subj.questions);
    }

    this.assertWizardSubjectAndPassingRules(formState, subjects);

    const { hasAutoScored, hasManual } = this.countQuestionCategories(subjects);
    if (!hasAutoScored && !hasManual) {
      throw new BadRequestException('Exam must include at least one question');
    }

    const isModelTest =
      examCategory === ExamCategoryEnum.IELTS ? false : Boolean(formState.isModelTest);
    const primarySubjectId = examCategory === ExamCategoryEnum.IELTS ? null : (isModelTest ? null : subjects[0].id);

    if (orgContext?.organizationId) {
      await this.assertOrgWizardClassAndSubject(
        jwtPayload,
        orgContext,
        publishState,
        primarySubjectId,
      );
    } else if (publishState.testAudience === TestAudienceEnum.SELECTED_CLASS) {
      if (!publishState.selectedClassId) {
        throw new BadRequestException('selectedClassId is required when test audience is selected_class');
      }
      const cls = await this.classRepo.findOne({ where: { id: publishState.selectedClassId } });
      if (!cls) throw new BadRequestException('Class not found');
      if (
        jwtPayload.role === RolesEnum.TEACHER &&
        cls.teacher_id !== jwtPayload.id
      ) {
        throw new ForbiddenException('You do not own this class');
      }
    }

    const offering = await this.resolveExamOffering(publishState, jwtPayload, orgContext);

    let targetStudents: UserEntity[] = [];
    if (publishState.testAudience === TestAudienceEnum.SPECIFIC_STUDENTS) {
      const ids = publishState.specificStudents || [];
      if (ids.length === 0) {
        throw new BadRequestException('specificStudents must contain at least one student id');
      }
      targetStudents = await this.userRepo.find({
        where: { id: In(ids), role: RolesEnum.STUDENT },
      });
      if (targetStudents.length !== ids.length) {
        throw new BadRequestException('One or more student ids are invalid');
      }
    }

    let excludedStudents: UserEntity[] = [];
    const excludedIds = publishState.excluded_students ?? [];
    if (excludedIds.length > 0) {
      excludedStudents = await this.userRepo.find({
        where: { id: In(excludedIds), role: RolesEnum.STUDENT },
      });
      if (excludedStudents.length !== excludedIds.length) {
        throw new BadRequestException('One or more excluded student ids are invalid');
      }
    }

    let studentCount = 0;
    if (publishState.testAudience === TestAudienceEnum.SPECIFIC_STUDENTS) {
      studentCount = targetStudents.length;
    } else if (publishState.testAudience === TestAudienceEnum.SELECTED_CLASS && publishState.selectedClassId) {
      // A subject-class test counts that subject class's students; otherwise the class's.
      const approvedCount = publishState.selectedOfferingId
        ? (await countRosterByOffering(this.enrolmentRepo, [publishState.selectedOfferingId])).get(publishState.selectedOfferingId) ?? 0
        : (await countActiveByClass(this.enrolmentRepo, [publishState.selectedClassId])).get(publishState.selectedClassId) ?? 0;
      studentCount = Math.max(0, approvedCount - excludedStudents.length);
    }

    if (studentCount > 0) {
      const entitlements = await this.entitlementsService.getEntitlements(accountId);
      const maxStudents = entitlements.limits[LimitKey.MAX_STUDENTS_PER_EXAM] ?? 0;
      if (maxStudents > 0 && studentCount > maxStudents) {
        throw new PlanLimitReachedException(
          LimitKey.MAX_STUDENTS_PER_EXAM,
          `This exam targets ${studentCount} students, which exceeds your plan limit of ${maxStudents}. Please upgrade.`,
        );
      }
    }

    const examType =
      hasAutoScored && !hasManual
        ? ExamTypeEnum.OBJECTIVE
        : hasManual && !hasAutoScored
          ? ExamTypeEnum.SUBJECTIVE
          : ExamTypeEnum.OBJECTIVE;

    const negativeVal = formState.allowNegativeMarking
      ? Number(formState.negativeMarking)
      : undefined;

    let examSubjectLabel = formState.testName.trim();
    if (examCategory === ExamCategoryEnum.IELTS) {
      examSubjectLabel = formState.testName.trim() || 'IELTS';
    } else if (primarySubjectId) {
      try {
        const sub = await this.subjectService.findOne(primarySubjectId);
        examSubjectLabel = sub.name;
      } catch {
        // Subject missing despite assertSubjectsExist — keep test title
      }
    }

    return this.dataSource.transaction(async (manager) => {
      const examRepo = manager.getRepository(ExamEntity);

      const examPayload: DeepPartial<ExamEntity> = {
        exam_type: examType,
        exam_kind: isModelTest ? ExamKindEnum.MODEL : ExamKindEnum.HYBRID,
        is_model_test: isModelTest,
        test_name: formState.testName.trim(),
        primary_subject_id: primarySubjectId,
        duration_minutes: formState.duration,
        passing_score: formState.passingScore ?? null,
        publish_timing: publishState.publishTiming,
        test_audience: publishState.testAudience,
        exam_start_time: publishState.scheduleAt,
        exam_end_time: publishState.endingAt,
        is_negative_marking: formState.allowNegativeMarking,
        negative_mark_value: negativeVal ?? null,
        ...proctoring,
        subject: examSubjectLabel,
        exam_category: examCategory,
        class_id:
          publishState.testAudience === TestAudienceEnum.SELECTED_CLASS
            ? publishState.selectedClassId!
            : null,
        offering_id: offering?.id ?? null,
        ...(offering ? { session_id: offering.session_id } : {}),
        // Personal exams live in the teacher's SOLO organisation (P2-01).
        organization_id: orgContext?.organizationId ?? TenantContext.requireOrganizationId(),
        public_id: generatePublicId('EXM'),
        excluded_students: excludedStudents,
        created_by: jwtPayload.id,
        created_user_name: jwtPayload.full_name,
        created_at: new Date(),
      };

      const newExam = examRepo.create(examPayload);
      let savedExam: ExamEntity = await examRepo.save(newExam);
      if (targetStudents.length > 0) {
        savedExam.target_students = targetStudents;
        savedExam = await examRepo.save(savedExam);
      }

      await this.persistWizardSubjects(
        manager,
        savedExam.id,
        subjects,
        jwtPayload,
        dto.questionOrder,
      );

      const reloaded = await examRepo.findOne({
        where: { id: savedExam.id },
        relations: [
          'questions',
          'questionSections',
          'questionSections.questions',
          'questionSections.subject',
          'class',
          'excluded_students',
          'target_students',
          'primary_subject',
        ],
      });
      if (!reloaded) throw new NotFoundException('Exam not found after create');

      if (
        publishState.testAudience === TestAudienceEnum.SELECTED_CLASS &&
        publishState.selectedClassId
      ) {
        // The notices are queued in the same transaction as the test (design §8.6).
        await this.sendExamNotifications(reloaded.id, manager);
      }
      if (publishState.testAudience === TestAudienceEnum.SPECIFIC_STUDENTS) {
        await this.sendExamNotificationsToTargets(reloaded.id, manager);
      }

      await this.examPaperCache.invalidate(reloaded.id);

      return this.formatExamResponse(reloaded, { includeCorrectAnswers: true });
    });
  }

  private countQuestionCategories(subjects: CreateExamWizardDto['subjects']): {
    hasAutoScored: boolean;
    hasManual: boolean;
  } {
    let hasAutoScored = false;
    let hasManual = false;

    for (const subj of subjects) {
      for (const raw of subj.questions) {
        const parsed = parseWizardQuestion(raw);
        if (parsed.kind === 'graded') {
          hasAutoScored = true;
        } else if (parsed.kind === 'ungraded') {
          hasManual = true;
        } else if (parsed.kind === 'passage') {
          for (const child of parsed.data.childQuestions) {
            if (child.subType === 'essay') {
              hasManual = true;
            } else {
              hasAutoScored = true;
            }
          }
        } else if (parsed.kind === 'ielts') {
          const subType = parsed.data.subType;
          if (subType.startsWith('writing-task-') || subType.startsWith('speaking-part-')) {
            hasManual = true;
          } else {
            hasAutoScored = true;
          }
        }
      }
    }

    return { hasAutoScored, hasManual };
  }

  private assertWizardSubjectAndPassingRules(
    formState: CreateExamWizardDto['formState'],
    subjects: CreateExamWizardDto['subjects'],
  ): void {
    const isModelTest = Boolean(formState.isModelTest);
    const examCategory = formState.examCategory ?? ExamCategoryEnum.ACADEMIC;

    if (examCategory === ExamCategoryEnum.IELTS) {
      if (subjects.length < 1) {
        throw new BadRequestException('IELTS exams must include at least one module');
      }
    } else {
      if (!isModelTest && subjects.length !== 1) {
        throw new BadRequestException('Non-model tests must include exactly one subject');
      }

      if (isModelTest && subjects.length < 1) {
        throw new BadRequestException('Model tests must include at least one subject');
      }
    }

    const totalMarks = subjects.reduce((sum, subject) => {
      return (
        sum +
        subject.questions.reduce((questionSum, raw) => {
          const parsed = parseWizardQuestion(raw);
          if (parsed.kind === 'passage') {
            return (
              questionSum +
              parsed.data.childQuestions.reduce((childSum, child) => childSum + Number(child.points ?? 0), 0)
            );
          }
          return questionSum + Number(parsed.data.points ?? 0);
        }, 0)
      );
    }, 0);

    const passingScore =
      formState.passingScore === undefined || formState.passingScore === null
        ? null
        : Number(formState.passingScore);

    if (passingScore !== null && !Number.isNaN(passingScore) && totalMarks < passingScore) {
      throw new BadRequestException(
        `Total marks (${totalMarks}) cannot be less than the passing score (${passingScore}). Add more questions or reduce the passing score.`,
      );
    }
  }

  private async persistPassageQuestion(
    questionRepo: Repository<ExamQuestionEntity>,
    examId: string,
    sectionId: string,
    subjectId: string | null,
    moduleKey: string | null,
    passage: WizardPassageQuestionDto,
    sortOrder: number,
    jwtPayload: JwtPayloadInterface,
  ): Promise<number> {
    const instructionLanguage = passage.instructionLanguage === 'en' ? 'en' : 'bn';
    const instruction =
      instructionLanguage === 'en'
        ? 'Read the passage / CQ below and answer the following questions'
        : 'নিচের অনুচ্ছেদ / সৃজনশীল প্রশ্নটি পড়ো এবং নিম্নলিখিত প্রশ্নগুলোর উত্তর দাও';

    const parentPayload: DeepPartial<ExamQuestionEntity> = {
      id: resolveQuestionId(passage.id),
      section_id: sectionId,
      subject_id: subjectId,
      module_key: moduleKey,
      exam: { id: examId } as ExamEntity,
      sort_order: sortOrder,
      question_type: QuestionTypeEnum.SUBJECTIVE,
      category: QuestionCategoryEnum.PASSAGE,
      sub_type: null,
      parent_id: null,
      passage_text: passage.passageText.trim(),
      question: passage.passageText.trim().slice(0, 500),
      image_url: passage.imageUrl?.trim() || null,
      audio_url: passage.audioUrl?.trim() || null,
      points: null,
      instruction: instruction || passage.instruction?.trim() || passage.title?.trim() || null,
      media_meta_json: passage.title ? { title: passage.title } : null,
      created_by: jwtPayload.id,
      created_user_name: jwtPayload.full_name,
      created_at: new Date(),
    };
    const parentRow = questionRepo.create(parentPayload);
    const savedParent = await questionRepo.save(parentRow);

    let childOrder = 0;
    for (const child of passage.childQuestions) {
      if (child.subType === 'essay') {
        await this.persistPassageEssayChild(
          questionRepo,
          examId,
          sectionId,
          subjectId,
          moduleKey,
          child,
          childOrder++,
          jwtPayload,
          savedParent.id,
        );
      } else {
        await this.persistAutoScoredQuestion(
          questionRepo,
          examId,
          sectionId,
          subjectId,
          moduleKey,
          child,
          childOrder++,
          jwtPayload,
          QuestionCategoryEnum.PASSAGE,
          savedParent.id,
        );
      }
    }

    return sortOrder + 1;
  }

  private async persistPassageEssayChild(
    questionRepo: Repository<ExamQuestionEntity>,
    examId: string,
    sectionId: string,
    subjectId: string | null,
    moduleKey: string | null,
    q: WizardChildQuestionDto,
    sortOrder: number,
    jwtPayload: JwtPayloadInterface,
    parentId: string,
  ): Promise<void> {
    const points = normalizePoints(q.points);
    const answerJson = mapAnswerForStorage(q.answer);
    const wordLimit = q.mediaMeta?.wordLimit ?? null;

    const payload: DeepPartial<ExamQuestionEntity> = {
      id: resolveQuestionId(q.id),
      section_id: sectionId,
      subject_id: subjectId,
      module_key: moduleKey,
      exam: { id: examId } as ExamEntity,
      sort_order: sortOrder,
      question_type: QuestionTypeEnum.SUBJECTIVE,
      category: QuestionCategoryEnum.PASSAGE,
      sub_type: q.subType,
      parent_id: parentId,
      passage_text: null,
      question: q.text.trim(),
      image_url: normalizeStoredMediaUrl(q.image),
      audio_url: q.audioUrl?.trim() || null,
      time_limit_seconds: q.timeLimitSeconds ?? null,
      media_meta_json: q.mediaMeta ?? (wordLimit ? { wordLimit } : null),
      points,
      marks_per_question: points,
      instruction: q.instruction?.trim() ? q.instruction.trim() : null,
      answer_json: answerJson,
      sample_answer: answerJson?.value?.join('\n') ?? undefined,
      created_by: jwtPayload.id,
      created_user_name: jwtPayload.full_name,
      created_at: new Date(),
    };

    const row = questionRepo.create(payload);
    await questionRepo.save(row);
  }

  private async persistAutoScoredQuestion(
    questionRepo: Repository<ExamQuestionEntity>,
    examId: string,
    sectionId: string,
    subjectId: string | null,
    moduleKey: string | null,
    q: WizardGradedQuestionDto | WizardChildQuestionDto | WizardIeltsQuestionDto,
    sortOrder: number,
    jwtPayload: JwtPayloadInterface,
    category: QuestionCategoryEnum.GRADED | QuestionCategoryEnum.PASSAGE | QuestionCategoryEnum.IELTS,
    parentId: string | null,
  ): Promise<void> {
    const points = normalizePoints(q.points);
    const options = mapOptionsForStorage(q.options);
    const matchingOptions = mapMatchingForStorage(q.matchingOptions);
    const answerJson = mapAnswerForStorage(q.answer);
    const legacyOpts = syncLegacyOptionColumns(options, q.answer?.value ?? []);

    const payload: DeepPartial<ExamQuestionEntity> = {
      id: resolveQuestionId(q.id),
      section_id: sectionId,
      subject_id: subjectId,
      module_key: moduleKey,
      exam: { id: examId } as ExamEntity,
      sort_order: sortOrder,
      question_type: QuestionTypeEnum.OBJECTIVE,
      category,
      sub_type: q.subType,
      parent_id: parentId,
      passage_text: null,
      question: q.text.trim(),
      image_url: normalizeStoredMediaUrl(q.image),
      audio_url: q.audioUrl?.trim() || null,
      time_limit_seconds: q.timeLimitSeconds ?? null,
      media_meta_json: q.mediaMeta ?? null,
      points,
      instruction: q.instruction?.trim() ? q.instruction.trim() : null,
      options_json: options.length ? options : null,
      matching_options_json: matchingOptions,
      answer_json: answerJson,
      option1: legacyOpts.option1,
      option2: legacyOpts.option2,
      option3: legacyOpts.option3,
      option4: legacyOpts.option4,
      option5: legacyOpts.option5 ?? null,
      correct_option_index: legacyOpts.correct_option_index,
      correct_answer:
        legacyOpts.correct_option_index !== null && legacyOpts.correct_option_index >= 0
          ? CORRECT_ANSWER_ENUM_BY_OPTION_INDEX[legacyOpts.correct_option_index]
          : undefined,
      created_by: jwtPayload.id,
      created_user_name: jwtPayload.full_name,
      created_at: new Date(),
    };

    const row = questionRepo.create(payload);
    await questionRepo.save(row);
  }

  private async persistUngradedQuestion(
    questionRepo: Repository<ExamQuestionEntity>,
    examId: string,
    sectionId: string,
    subjectId: string | null,
    moduleKey: string | null,
    q: WizardUngradedQuestionDto | WizardIeltsQuestionDto,
    sortOrder: number,
    jwtPayload: JwtPayloadInterface,
    category?: QuestionCategoryEnum.UNGRADED | QuestionCategoryEnum.IELTS,
  ): Promise<void> {
    const points = normalizePoints(q.points);
    const answerJson = mapAnswerForStorage(q.answer);
    const wordLimit = (q as WizardUngradedQuestionDto).wordLimit ?? q.mediaMeta?.wordLimit ?? null;

    const payload: DeepPartial<ExamQuestionEntity> = {
      id: resolveQuestionId(q.id),
      section_id: sectionId,
      subject_id: subjectId,
      module_key: moduleKey,
      exam: { id: examId } as ExamEntity,
      sort_order: sortOrder,
      question_type: QuestionTypeEnum.SUBJECTIVE,
      category: category ?? QuestionCategoryEnum.UNGRADED,
      sub_type: q.subType,
      parent_id: null,
      passage_text: null,
      question: q.text.trim(),
      image_url: normalizeStoredMediaUrl(q.image),
      audio_url: q.audioUrl?.trim() || null,
      time_limit_seconds: q.timeLimitSeconds ?? null,
      media_meta_json: q.mediaMeta ?? (wordLimit ? { wordLimit } : null),
      points,
      marks_per_question: points,
      instruction: q.instruction?.trim() ? q.instruction.trim() : null,
      answer_json: answerJson,
      sample_answer: answerJson?.value?.join('\n'),
      created_by: jwtPayload.id,
      created_user_name: jwtPayload.full_name,
      created_at: new Date(),
    };

    const row = questionRepo.create(payload);
    await questionRepo.save(row);
  }

  /**
   * Create an objective exam (legacy)
   */
  async createObjectiveExam(
    dto: CreateObjectiveExamDto,
    jwtPayload: JwtPayloadInterface,
  ) {
    if (dto.is_negative_marking && (!dto.negative_mark_value || dto.negative_mark_value <= 0)) {
      throw new BadRequestException(
        'Negative mark value is required if negative marking is enabled and must be greater than 0',
      );
    }

    if (dto.exam_start_time >= dto.exam_end_time) {
      throw new BadRequestException('Exam start time must be before end time');
    }

    if (dto.class_id) {
      const classEntity = await this.classRepo.findOne({ where: { id: dto.class_id } });
      if (!classEntity) {
        throw new BadRequestException('Class not found');
      }
    }

    let excludedStudents: UserEntity[] = [];
    if (dto.excluded_student_ids && dto.excluded_student_ids.length > 0) {
      excludedStudents = await this.userRepo.find({
        where: { id: In(dto.excluded_student_ids), role: RolesEnum.STUDENT },
      });
    }

    const exam = this.examRepo.create({
      exam_type: ExamTypeEnum.OBJECTIVE,
      public_id: generatePublicId('EXM'),
      // Deprecated endpoint, but its exams still belong to the request's organisation (P2-01).
      organization_id: TenantContext.current()?.organizationId ?? null,
      exam_start_time: dto.exam_start_time,
      exam_end_time: dto.exam_end_time,
      is_negative_marking: dto.is_negative_marking,
      negative_mark_value: dto.negative_mark_value,
      subject: dto.subject,
      class_id: dto.class_id,
      excluded_students: excludedStudents,
      created_by: jwtPayload.id,
      created_user_name: jwtPayload.full_name,
      created_at: new Date(),
    });

    const savedExam = await this.examRepo.save(exam);

    const questions = dto.questions.map((q, i) =>
      this.questionRepo.create({
        question_type: QuestionTypeEnum.OBJECTIVE,
        question: q.question,
        sort_order: i,
        points: 1,
        option1: q.option1,
        option2: q.option2,
        option3: q.option3,
        option4: q.option4,
        correct_answer: q.correct_answer,
        explanation: q.explanation,
        exam: savedExam,
        created_by: jwtPayload.id,
        created_user_name: jwtPayload.full_name,
        created_at: new Date(),
      }),
    );

    await this.questionRepo.save(questions);

    if (dto.class_id) {
      // Queuing is one insert (the worker sends); a failure is logged, never fails the save.
      await this.sendExamNotifications(savedExam.id).catch((err) => {
        this.logger.error(`Failed to queue exam notifications: ${err instanceof Error ? err.message : String(err)}`);
      });
    }

    await this.examPaperCache.invalidate(savedExam.id);

    return this.findOne(savedExam.id, jwtPayload);
  }

  /**
   * Create a subjective exam (legacy)
   */
  async createSubjectiveExam(
    dto: CreateSubjectiveExamDto,
    jwtPayload: JwtPayloadInterface,
  ) {
    if (dto.exam_start_time >= dto.exam_end_time) {
      throw new BadRequestException('Exam start time must be before end time');
    }

    if (dto.class_id) {
      const classEntity = await this.classRepo.findOne({ where: { id: dto.class_id } });
      if (!classEntity) {
        throw new BadRequestException('Class not found');
      }
    }

    let excludedStudents: UserEntity[] = [];
    if (dto.excluded_student_ids && dto.excluded_student_ids.length > 0) {
      excludedStudents = await this.userRepo.find({
        where: { id: In(dto.excluded_student_ids), role: RolesEnum.STUDENT },
      });
    }

    const exam = this.examRepo.create({
      exam_type: ExamTypeEnum.SUBJECTIVE,
      public_id: generatePublicId('EXM'),
      // Deprecated endpoint, but its exams still belong to the request's organisation (P2-01).
      organization_id: TenantContext.current()?.organizationId ?? null,
      exam_start_time: dto.exam_start_time,
      exam_end_time: dto.exam_end_time,
      is_negative_marking: false,
      subject: dto.subject,
      class_id: dto.class_id,
      excluded_students: excludedStudents,
      created_by: jwtPayload.id,
      created_user_name: jwtPayload.full_name,
      created_at: new Date(),
    });

    const savedExam = await this.examRepo.save(exam);

    const questions = dto.questions.map((q, i) =>
      this.questionRepo.create({
        question_type: QuestionTypeEnum.SUBJECTIVE,
        question: q.question,
        sort_order: i,
        points: q.marks_per_question,
        expected_word_limit: q.expected_word_limit,
        marks_per_question: q.marks_per_question,
        sample_answer: q.sample_answer,
        exam: savedExam,
        created_by: jwtPayload.id,
        created_user_name: jwtPayload.full_name,
        created_at: new Date(),
      }),
    );

    await this.questionRepo.save(questions);

    if (dto.class_id) {
      // Queuing is one insert (the worker sends); a failure is logged, never fails the save.
      await this.sendExamNotifications(savedExam.id).catch((err) => {
        this.logger.error(`Failed to queue exam notifications: ${err instanceof Error ? err.message : String(err)}`);
      });
    }

    await this.examPaperCache.invalidate(savedExam.id);

    return this.findOne(savedExam.id, jwtPayload);
  }

  private async sendExamNotifications(examId: string, manager?: EntityManager): Promise<{ queued: number }> {
    const exam = await (manager?.getRepository(ExamEntity) ?? this.examRepo).findOne({
      where: { id: examId },
      relations: ['class', 'excluded_students'],
    });

    if (!exam || !exam.class) {
      return { queued: 0 };
    }

    // The exam's class audience: its subject class's students, or the class's in the exam's session.
    const classStudents = (await examClassAudience(manager?.getRepository(EnrolmentEntity) ?? this.enrolmentRepo, exam))
      .map((row) => row.student)
      .filter((s): s is UserEntity => s !== null);

    const excludedIds = (exam.excluded_students || []).map((s) => s.id);

    const assignedStudents = classStudents.filter((s) => !excludedIds.includes(s.id));

    return this.sendSmsToStudents(assignedStudents, exam, manager);
  }

  private async sendExamNotificationsToTargets(examId: string, manager?: EntityManager): Promise<{ queued: number }> {
    const exam = await (manager?.getRepository(ExamEntity) ?? this.examRepo).findOne({
      where: { id: examId },
      relations: ['target_students'],
    });
    if (!exam?.target_students?.length) return { queued: 0 };
    return this.sendSmsToStudents(exam.target_students, exam, manager);
  }

  /**
   * Queues the "test scheduled" notice for each student (design §8.6) on their channels: the worker
   * sends them, charges the organisation's SMS credits and logs each one. Rescheduling the test sends a new notice;
   * saving it again with the same start time does not.
   */
  private async sendSmsToStudents(
    students: UserEntity[],
    exam: ExamEntity,
    manager?: EntityManager,
  ): Promise<{ queued: number }> {
    if (students.length === 0) {
      return { queued: 0 };
    }

    const startAt = new Date(exam.exam_start_time).toISOString();
    // In-app always, plus SMS (default) or email as each student chose (FND-12).
    const ids = await this.notifications.notifyUsers(
      {
        eventType: NOTIFICATION_EVENTS.EXAM_SCHEDULED,
        organizationId: exam.organization_id ?? null,
        userIds: students.map((student) => student.id),
        variables: { exam_title: exam.test_name || exam.subject || '', exam_start_at: startAt, path: '/tests' },
        dedupeKey: `exam.scheduled:${exam.id}:${startAt}`,
        createdBy: exam.created_by ?? null,
      },
      manager,
    );
    return { queued: ids.length };
  }

  /**
   * Exams of the organisation that start after `from` and by `to`, with their students, for
   * calendar reminders (CAL-05): a class exam's active students (not excluded), or the chosen
   * students. Exams open to anyone with the link have no students to remind.
   */
  async reminderExams(organizationId: string, from: Date, to: Date): Promise<{ id: string; title: string; starts_at: Date; student_ids: string[] }[]> {
    const exams = await this.examRepo
      .createQueryBuilder('exam')
      .leftJoinAndSelect('exam.excluded_students', 'excluded')
      .leftJoinAndSelect('exam.target_students', 'target')
      .where('exam.organization_id = :organizationId', { organizationId })
      .andWhere('exam.exam_start_time > :from AND exam.exam_start_time <= :to', { from, to })
      .andWhere('(exam.test_audience IS NULL OR exam.test_audience <> :anyone)', { anyone: TestAudienceEnum.ANYONE })
      .getMany();
    const result: { id: string; title: string; starts_at: Date; student_ids: string[] }[] = [];
    for (const exam of exams) {
      let studentIds: string[];
      if (exam.test_audience === TestAudienceEnum.SPECIFIC_STUDENTS) {
        studentIds = (exam.target_students ?? []).map((student) => student.id);
      } else if (exam.class_id) {
        const active = activeEnrolmentCondition('enrolment');
        const rows: { student_id: string }[] = await this.examRepo.manager
          .getRepository(EnrolmentEntity)
          .createQueryBuilder('enrolment')
          .select('enrolment.student_id', 'student_id')
          .where('enrolment.class_id = :classId', { classId: exam.class_id })
          .andWhere(active.sql, active.params)
          .getRawMany();
        const excluded = new Set((exam.excluded_students ?? []).map((student) => student.id));
        studentIds = rows.map((row) => row.student_id).filter((id) => !excluded.has(id));
      } else {
        studentIds = [];
      }
      result.push({ id: exam.id, title: exam.test_name ?? '', starts_at: exam.exam_start_time, student_ids: [...new Set(studentIds)] });
    }
    return result;
  }

  /**
   * Exams of the organisation that overlap `from`–`to`, for a staff member's calendar (CAL-07):
   * every exam for owners, admins and assistants (`all`), else the ones the teacher made. Students'
   * exams come from StudentExamService.getUpcomingExams.
   */
  async calendarExams(
    organizationId: string,
    userId: string,
    all: boolean,
    from: Date,
    to: Date,
  ): Promise<{ id: string; test_name: string | null; exam_start_time: Date; exam_end_time: Date; class_name: string | null }[]> {
    const query = this.examRepo
      .createQueryBuilder('exam')
      .leftJoinAndSelect('exam.class', 'class')
      .where('exam.organization_id = :organizationId', { organizationId })
      .andWhere('exam.exam_start_time < :to AND exam.exam_end_time > :from', { from, to })
      .orderBy('exam.exam_start_time', 'ASC');
    if (!all) query.andWhere('exam.created_by = :userId', { userId });
    const exams = await query.getMany();
    return exams.map((exam) => ({
      id: exam.id,
      test_name: exam.test_name,
      exam_start_time: exam.exam_start_time,
      exam_end_time: exam.exam_end_time,
      class_name: exam.class?.class_name ?? null,
    }));
  }

  async findAll(
    jwtPayload: JwtPayloadInterface,
    orgContext?: OrgContext | null,
  ) {
    let exams: ExamEntity[];

    if (orgContext?.organizationId) {
      await this.organizationAccessService.requireApprovedMember(
        orgContext.organizationId,
        jwtPayload.id,
      );

      const isOwnerOrAdmin =
        orgContext.memberRole === OrganizationMemberRoleEnum.OWNER ||
        orgContext.memberRole === OrganizationMemberRoleEnum.ADMIN;

      // A class teacher also sees, read-only, the tests that reach their sections (17 Dec 2026).
      const classTeacherExamIds = isOwnerOrAdmin ? [] : await this.classTeacherExamIds(orgContext.organizationId, jwtPayload);
      exams = await this.examRepo.find({
        where: isOwnerOrAdmin
          ? { organization_id: orgContext.organizationId }
          : [
              { organization_id: orgContext.organizationId, created_by: jwtPayload.id },
              ...(classTeacherExamIds.length ? [{ organization_id: orgContext.organizationId, id: In(classTeacherExamIds) }] : []),
            ],
        relations: [
          'questions',
          'questionSections',
          'questionSections.questions',
          'questionSections.subject',
          'class',
          'excluded_students',
          'target_students',
          'primary_subject',
        ],
        order: { created_at: 'DESC' },
      });
    } else {
      // Personal workspace = the teacher's SOLO organisation.
      exams = await tenantScoped(this.examRepo).find({
        where: { created_by: jwtPayload.id },
        relations: [
          'questions',
          'questionSections',
          'questionSections.questions',
          'questionSections.subject',
          'class',
          'excluded_students',
          'target_students',
          'primary_subject',
        ],
        order: { created_at: 'DESC' },
      });
    }

    return this.withReadScopes(exams, jwtPayload);
  }

  /**
   * Tests of the caller's organisation that reach a section they are class teacher of (and that
   * someone else made): they read these, and their section's results, without changing them.
   */
  private async classTeacherExamIds(organizationId: string, jwtPayload: JwtPayloadInterface): Promise<string[]> {
    const sections = await this.readAccess.classTeacherSections(jwtPayload);
    if (sections.length === 0) return [];
    const candidates = await this.examRepo.find({
      where: { organization_id: organizationId, class_id: In([...new Set(sections.map((section) => section.class_id))]) },
      select: ['id', 'class_id', 'session_id', 'offering_id', 'organization_id', 'created_by'],
    });
    return candidates.filter((exam) => exam.created_by !== jwtPayload.id && this.readAccess.sectionsReached(exam, sections).length > 0).map((exam) => exam.id);
  }

  /** List items with `view_only`, and a class teacher's counts limited to their section's students. */
  private async withReadScopes(exams: ExamEntity[], jwtPayload: JwtPayloadInterface) {
    const metrics = await this.loadExamListMetrics(exams);
    const scopes = await this.readScopes(exams, jwtPayload);
    return Promise.all(
      exams.map(async (exam) => {
        const scope = scopes.get(exam.id)!;
        return {
          ...this.formatExamResponse(exam, { includeCorrectAnswers: true }),
          ...(scope.students ? await this.sectionMetrics(exam, scope.students) : metrics.get(exam.id)!),
          view_only: scope.view_only,
        };
      }),
    );
  }

  /** Each test's read scope for a list (exams the caller may not see are not expected here). */
  private async readScopes(exams: ExamEntity[], jwtPayload: JwtPayloadInterface): Promise<Map<string, ExamReadScope>> {
    const out = new Map<string, ExamReadScope>();
    const others = exams.filter((exam) => !this.readAccess.canManage(exam, jwtPayload));
    const sections = others.length ? await this.readAccess.classTeacherSections(jwtPayload) : [];
    for (const exam of exams) {
      if (!others.includes(exam)) {
        out.set(exam.id, { view_only: false, students: null });
        continue;
      }
      const reached = this.readAccess.sectionsReached(exam, sections);
      out.set(exam.id, { view_only: true, students: await this.readAccess.studentsOfSections(exam, reached) });
    }
    return out;
  }

  /** A test's participants and hand-ins among some students (a class teacher's section). */
  private async sectionMetrics(exam: ExamEntity, students: Set<string>): Promise<ExamListMetrics> {
    const excluded = new Set((exam.excluded_students ?? []).map((student) => student.id));
    const audience = (await examClassAudience(this.enrolmentRepo, exam)).filter((row) => row.student_id && students.has(row.student_id) && !excluded.has(row.student_id));
    const submitted = students.size
      ? await this.submissionRepo.count({
          where: { exam_id: exam.id, student_id: In([...students]), status: In([ExamSubmissionStatusEnum.SUBMITTED, ExamSubmissionStatusEnum.AUTO_SUBMITTED]) },
        })
      : 0;
    return { participant_count: new Set(audience.map((row) => row.student_id)).size, submitted_count: submitted };
  }

  async findAllAdmin() {
    const exams = await this.examRepo.find({
      relations: [
        'questions',
        'questionSections',
        'questionSections.questions',
        'questionSections.subject',
        'class',
        'excluded_students',
        'target_students',
        'primary_subject',
      ],
      order: { created_at: 'DESC' },
    });
    return exams.map((exam) => this.formatExamResponse(exam, { includeCorrectAnswers: true }));
  }

  /**
   * Exams of a class, with answers, limited to the exams the caller may open one by one
   * (same rule as findOne). Admins see all of them.
   */
  async findByClass(
    classId: string,
    jwtPayload: JwtPayloadInterface,
    orgContext?: OrgContext | null,
  ) {
    const classExams = await this.examRepo.find({
      where: { class_id: classId },
      relations: [
        'questions',
        'questionSections',
        'questionSections.questions',
        'questionSections.subject',
        'excluded_students',
        'target_students',
        'primary_subject',
      ],
      order: { created_at: 'DESC' },
    });
    const isAdmin = jwtPayload.role === RolesEnum.ADMIN || jwtPayload.role === RolesEnum.SUPER_ADMIN;
    const sections = isAdmin ? [] : await this.readAccess.classTeacherSections(jwtPayload);
    const visible = isAdmin
      ? classExams
      : await Promise.all(
          classExams.map(
            async (exam) =>
              (await this.organizationAccessService.canMonitorExam(exam, jwtPayload.id, orgContext)) ||
              (exam.organization_id === orgContext?.organizationId && this.readAccess.sectionsReached(exam, sections).length > 0),
          ),
        ).then((allowed) => classExams.filter((_, index) => allowed[index]));
    return this.withReadScopes(visible, jwtPayload);
  }

  async findOne(
    id: string,
    jwtPayload: JwtPayloadInterface,
    orgContext?: OrgContext | null,
  ) {
    const exam = await this.findOneEntity(id);

    let viewOnly = false;
    if (
      jwtPayload.role !== RolesEnum.ADMIN &&
      jwtPayload.role !== RolesEnum.SUPER_ADMIN
    ) {
      try {
        await this.organizationAccessService.assertCanMonitorExam(exam, jwtPayload.id, orgContext);
      } catch (error) {
        // Otherwise only the class teacher of a section it reaches, read-only.
        if (!(error instanceof ForbiddenException) || (orgContext?.organizationId && orgContext.organizationId !== exam.organization_id)) throw error;
        viewOnly = (await this.readAccess.classTeacherScope(exam, jwtPayload)).view_only;
      }
    }

    return {
      ...(await this.formatAuthorizedExamResponse(exam, {
        audience: 'teacher',
        includeCorrectAnswers: true,
        includeQuestions: true,
      })),
      view_only: viewOnly,
    };
  }

  /**
   * Full exam for a student (no correct answers), when audience rules allow.
   * Questions are included only after exam_start_time.
   */
  async findOneForStudent(id: string, jwtPayload: JwtPayloadInterface) {
    if (jwtPayload.role !== RolesEnum.STUDENT) {
      throw new ForbiddenException('Only students can use this access path');
    }

    const exam = await this.findOneEntity(id);
    const studentId = jwtPayload.id;
    await this.assertStudentCanViewExam(exam, studentId, jwtPayload);

    const examStarted = Date.now() >= new Date(exam.exam_start_time).getTime();

    const submission = await this.submissionRepo.findOne({
      where: { exam_id: id, student_id: studentId },
    });

    const response = this.formatAuthorizedExamResponse(exam, {
      audience: 'student',
      includeCorrectAnswers: false,
      includeQuestions: examStarted,
    });

    // Per-student order (design §6.2): seeded by the submission id so a reload shows the same order.
    const shuffleSeed = submission?.id ?? `${id}:${studentId}`;
    response.subjects = shuffleStudentPaper(response.subjects as ExamSubjectResponse[], shuffleSeed);

    const effectiveDeadline = computeEffectiveDeadline(exam, submission);

    return {
      ...response,
      remaining_time_seconds: computeRemainingTimeSeconds(exam, submission),
      effective_deadline: effectiveDeadline.toISOString(),
      submission_status: submission?.status ?? null,
    };
  }

  private async assertStudentCanViewExam(
    exam: ExamEntity,
    studentId: string,
    jwtPayload: JwtPayloadInterface,
  ): Promise<void> {
    if (exam.is_active !== ActiveStatusEnum.ACTIVE) {
      throw new ForbiddenException('This exam is not available');
    }

    const excluded = exam.excluded_students?.some((s) => s.id === studentId);
    if (excluded) {
      throw new ForbiddenException('You have been excluded from this exam');
    }

    if (exam.test_audience === TestAudienceEnum.ANYONE) {
      return;
    }

    if (exam.test_audience === TestAudienceEnum.SPECIFIC_STUDENTS) {
      const allowed = exam.target_students?.some((s) => s.id === studentId);
      if (!allowed) {
        throw new ForbiddenException('You are not on the list for this exam');
      }
      return;
    }

    if (exam.test_audience === TestAudienceEnum.SELECTED_CLASS) {
      const ok = await this.isStudentInClassForExam(exam, jwtPayload);
      if (!ok) {
        throw new ForbiddenException('You are not enrolled in this class for this exam');
      }
      return;
    }

    throw new ForbiddenException('You do not have access to this exam');
  }

  async assertExamExists(examId: string): Promise<void> {
    const exam = await this.examRepo.findOne({ where: { id: examId }, select: ['id'] });
    if (!exam) {
      throw new NotFoundException('Exam not found');
    }
  }

  async assertTeacherCanMonitorExam(
    examId: string,
    jwtPayload: JwtPayloadInterface,
  ): Promise<void> {
    const exam = await this.examRepo.findOne({
      where: { id: examId },
      select: ['id', 'created_by', 'organization_id'],
    });
    if (!exam) {
      throw new NotFoundException('Exam not found');
    }
    // The teacher who made it; an organisation's owners and admins any exam of it (P8-03, PRO-03).
    const orgManager =
      jwtPayload.session_mode === 'organization' &&
      Boolean(exam.organization_id) &&
      jwtPayload.organization_id === exam.organization_id &&
      (jwtPayload.member_role === OrganizationMemberRoleEnum.OWNER || jwtPayload.member_role === OrganizationMemberRoleEnum.ADMIN);
    if (jwtPayload.role === RolesEnum.TEACHER && exam.created_by !== jwtPayload.id && !orgManager) {
      throw new ForbiddenException('You do not have permission to monitor this exam');
    }
  }

  async assertStudentCanTakeExam(
    examId: string,
    jwtPayload: JwtPayloadInterface,
  ): Promise<void> {
    const exam = await this.findOneEntity(examId);
    await this.assertStudentCanViewExam(exam, jwtPayload.id, jwtPayload);
  }

  /**
   * Tests assigned to the student (class membership, specific_students list; not open "anyone" exams).
   */
  async findAllAssignedForStudent(
    studentId: string,
    jwtPayload?: JwtPayloadInterface,
  ): Promise<StudentAssignedExamListItem[]> {
    const exams = await this.loadAssignedExamsForStudent(studentId, undefined, jwtPayload);
    return await this.mapStudentAssignedExamList(exams);
  }

  /**
   * Tests assigned to the student for a specific class (joined, not excluded).
   */
  async findAssignedForStudentByClass(
    studentId: string,
    classId: string,
    jwtPayload?: JwtPayloadInterface,
  ): Promise<StudentAssignedExamListItem[]> {
    await this.assertStudentJoinedClass(studentId, classId, jwtPayload);
    const exams = await this.loadAssignedExamsForStudent(studentId, classId, jwtPayload);
    return await this.mapStudentAssignedExamList(exams);
  }

  private async assertStudentJoinedClass(
    studentId: string,
    classId: string,
    jwtPayload?: JwtPayloadInterface,
  ): Promise<void> {
    const classEntity = await this.classRepo.findOne({ where: { id: classId } });
    if (!classEntity) {
      throw new NotFoundException('Class not found');
    }

    await this.assertExamMatchesStudentWorkspace(
      {
        organization_id: classEntity.organization_id ?? null,
        class: classEntity,
        created_by: classEntity.teacher_id,
      } as ExamEntity,
      jwtPayload,
    );

    // Students of the class, and students promoted out of it (FND-05), see its tests.
    if (!(await isActiveInClass(this.enrolmentRepo, classId, studentId)) && !(await wasPromotedOutOfClass(this.enrolmentRepo, classId, studentId))) {
      throw new ForbiddenException('You are not enrolled in this class');
    }
  }

  private async loadAssignedExamsForStudent(
    studentId: string,
    classId?: string,
    jwtPayload?: JwtPayloadInterface,
  ): Promise<ExamEntity[]> {
    const byId = new Map<string, ExamEntity>();

    const active = activeEnrolmentCondition('classStudent');
    const classQuery = this.classRepo
      .createQueryBuilder('class')
      .innerJoin(
        EnrolmentEntity,
        'classStudent',
        `classStudent.class_id = class.id AND classStudent.student_id = :studentId AND ${active.sql}`,
        { studentId, ...active.params },
      )
      .select(['class.id']);

    this.applyStudentWorkspaceScopeToClassQuery(classQuery, jwtPayload);

    if (classId) {
      classQuery.andWhere('class.id = :classId', { classId });
    }

    const classes = await classQuery.getMany();
    const classIds = classes.map((c) => c.id);

    // Tests of the student's classes, and of a class and session they were promoted out of (FND-05).
    const classExamQuery = this.examRepo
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
      .andWhere(`("exam"."offering_id" IS NULL OR ${inOfferingRosterCondition('"exam"."offering_id"')})`)
      .orderBy('exam.exam_start_time', 'DESC');
    this.applyStudentWorkspaceScopeToExamQuery(classExamQuery, jwtPayload);
    if (classId) {
      classExamQuery.andWhere('exam.class_id = :classId', { classId });
    }
    const classExams = await classExamQuery.getMany();
    classExams.forEach((e) => byId.set(e.id, e));

    if (!classId) {
      const targetQuery = this.examRepo
        .createQueryBuilder('exam')
        .innerJoin('exam.target_students', 'st', 'st.id = :studentId', { studentId })
        .leftJoinAndSelect('exam.class', 'class')
        .leftJoinAndSelect('exam.primary_subject', 'primary_subject')
        .leftJoinAndSelect('exam.questionSections', 'questionSections')
        .leftJoinAndSelect('questionSections.subject', 'sectionSubject')
        .where('exam.is_active = :active', { active: ActiveStatusEnum.ACTIVE })
        .orderBy('exam.exam_start_time', 'DESC');
      this.applyStudentWorkspaceScopeToExamQuery(targetQuery, jwtPayload);
      const targetExams = await targetQuery.getMany();
      targetExams.forEach((e) => byId.set(e.id, e));
    }

    return Array.from(byId.values()).sort(
      (a, b) =>
        new Date(b.exam_start_time).getTime() - new Date(a.exam_start_time).getTime(),
    );
  }

  private applyStudentWorkspaceScopeToClassQuery(
    qb: WhereExpressionBuilder,
    jwtPayload?: JwtPayloadInterface,
  ): void {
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

  private applyStudentWorkspaceScopeToExamQuery(
    qb: WhereExpressionBuilder,
    jwtPayload?: JwtPayloadInterface,
  ): void {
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

  private async assertExamMatchesStudentWorkspace(
    exam: Pick<ExamEntity, 'organization_id' | 'created_by'> & { class?: Pick<ClassEntity, 'teacher_id'> | null },
    jwtPayload?: JwtPayloadInterface,
  ): Promise<void> {
    if (!jwtPayload) {
      return;
    }

    if (jwtPayload.session_mode === 'organization' && jwtPayload.organization_id) {
      if (exam.organization_id !== jwtPayload.organization_id) {
        throw new ForbiddenException('This exam is outside your selected workspace');
      }
      return;
    }

    if (jwtPayload.context_type === 'individual_teacher' && jwtPayload.teacher_id) {
      // It must be in that teacher's SOLO organisation (P2-01).
      const soloOrganizationId = await this.soloOrganizations.findIdForOwner(jwtPayload.teacher_id);
      if (!soloOrganizationId || exam.organization_id !== soloOrganizationId) {
        throw new ForbiddenException('This exam is outside your selected workspace');
      }
    }
  }

  private async mapStudentAssignedExamList(
    exams: ExamEntity[],
  ): Promise<StudentAssignedExamListItem[]> {
    const metrics = await this.loadExamListMetrics(exams);

    return exams.map((exam) => ({
      id: exam.id,
      test_name: exam.test_name,
      subject: resolveExamSubjectLabel(exam),
      test_audience: exam.test_audience,
      duration_minutes: exam.duration_minutes,
      exam_start_time: exam.exam_start_time,
      exam_end_time: exam.exam_end_time,
      class_id: exam.class_id,
      class_name: exam.class?.class_name ?? null,
      created_user_name: exam.created_user_name ?? null,
      status: this.computeExamLifecycleStatus(exam.exam_start_time, exam.exam_end_time),
      participant_count: metrics.get(exam.id)!.participant_count,
      submitted_count: metrics.get(exam.id)!.submitted_count,
      exam_category: exam.exam_category ?? ExamCategoryEnum.ACADEMIC,
    }));
  }

  /** Resolve module key from wizard subject block (explicit field or namespaced id). */
  private resolveWizardModuleKey(subj: CreateExamWizardDto['subjects'][number]): string | null {
    if (subj.moduleKey) {
      return subj.moduleKey;
    }
    if (typeof subj.id === 'string' && subj.id.startsWith('ielts.')) {
      return subj.id;
    }
    return null;
  }

  /**
   * Batch participant/submission counts for exam list endpoints (avoids N+1).
   * - anyone: participant_count = 0
   * - selected_class: joined students in class minus excluded for that exam
   * - specific_students: count of target_students rows
   */
  private async loadExamListMetrics(exams: ExamEntity[]): Promise<Map<string, ExamListMetrics>> {
    const out = new Map<string, ExamListMetrics>();
    if (exams.length === 0) {
      return out;
    }

    const examIds = exams.map((e) => e.id);

    const submittedRows = await this.dataSource
      .createQueryBuilder()
      .select('submission.exam_id', 'exam_id')
      .addSelect('COUNT(DISTINCT submission.student_id)', 'cnt')
      .from('student_exam_submissions', 'submission')
      .where('submission.exam_id IN (:...examIds)', { examIds })
      .andWhere('submission.status IN (:...statuses)', {
        statuses: [ExamSubmissionStatusEnum.SUBMITTED, ExamSubmissionStatusEnum.AUTO_SUBMITTED],
      })
      .groupBy('submission.exam_id')
      .getRawMany<{ exam_id: string; cnt: string }>();

    const submittedByExam = new Map(
      submittedRows.map((r) => [r.exam_id, Number(r.cnt) || 0]),
    );

    const classIds = [
      ...new Set(
        exams
          .filter(
            (e) =>
              e.test_audience === TestAudienceEnum.SELECTED_CLASS && e.class_id != null,
          )
          .map((e) => e.class_id as string),
      ),
    ];

    const joinedByClass = await countActiveByClass(this.enrolmentRepo, classIds);
    const rosterByOffering = await countRosterByOffering(
      this.enrolmentRepo,
      exams.map((e) => e.offering_id).filter((id): id is string => Boolean(id)),
    );

    const excludedRows = await this.dataSource
      .createQueryBuilder()
      .select('ees.exam_id', 'exam_id')
      .addSelect('COUNT(*)', 'cnt')
      .from('exam_excluded_students', 'ees')
      .where('ees.exam_id IN (:...examIds)', { examIds })
      .groupBy('ees.exam_id')
      .getRawMany<{ exam_id: string; cnt: string }>();

    const excludedByExam = new Map(
      excludedRows.map((r) => [r.exam_id, Number(r.cnt) || 0]),
    );

    const specificExamIds = exams
      .filter((e) => e.test_audience === TestAudienceEnum.SPECIFIC_STUDENTS)
      .map((e) => e.id);

    const targetByExam = new Map<string, number>();
    if (specificExamIds.length > 0) {
      const targetRows = await this.dataSource
        .createQueryBuilder()
        .select('ets.exam_id', 'exam_id')
        .addSelect('COUNT(*)', 'cnt')
        .from('exam_target_students', 'ets')
        .where('ets.exam_id IN (:...examIds)', { examIds: specificExamIds })
        .groupBy('ets.exam_id')
        .getRawMany<{ exam_id: string; cnt: string }>();
      targetRows.forEach((r) => targetByExam.set(r.exam_id, Number(r.cnt) || 0));
    }

    for (const exam of exams) {
      const submitted_count = submittedByExam.get(exam.id) ?? 0;
      let participant_count = 0;

      if (exam.test_audience === TestAudienceEnum.ANYONE) {
        participant_count = 0;
      } else if (
        exam.test_audience === TestAudienceEnum.SELECTED_CLASS &&
        exam.class_id
      ) {
        const joined = exam.offering_id ? rosterByOffering.get(exam.offering_id) ?? 0 : joinedByClass.get(exam.class_id) ?? 0;
        const excluded = excludedByExam.get(exam.id) ?? 0;
        participant_count = Math.max(0, joined - excluded);
      } else if (exam.test_audience === TestAudienceEnum.SPECIFIC_STUDENTS) {
        participant_count =
          targetByExam.get(exam.id) ?? exam.target_students?.length ?? 0;
      }

      out.set(exam.id, { participant_count, submitted_count });
    }

    return out;
  }

  private async isStudentInClassForExam(
    exam: ExamEntity,
    jwtPayload: JwtPayloadInterface,
  ): Promise<boolean> {
    if (!exam.class_id) {
      return false;
    }

    // An active student of the class in the exam's session (joined invitations carry the account).
    return isInExamClassAudience(this.enrolmentRepo, exam, jwtPayload.id);
  }

  /**
   * Minimal public card for unauthenticated GET /v1/exams/:id.
   * Does not expose schedule, questions, class, or student lists.
   */
  async findOnePublicSummary(
    id: string,
  ): Promise<{
    id: string;
    test_name: string | null;
    created_user_name: string | null;
    duration_minutes: number | null;
    test_audience: string | null;
    status: ExamLifecycleStatusEnum;
  }> {
    const exam = await this.examRepo.findOne({
      where: { id },
      select: [
        'id',
        'test_name',
        'created_user_name',
        'test_audience',
        'duration_minutes',
        'exam_start_time',
        'exam_end_time',
      ],
    });
    if (!exam) {
      throw new NotFoundException('Exam not found');
    }
    return {
      id: exam.id,
      test_name: exam.test_name,
      duration_minutes: exam.duration_minutes,
      test_audience: exam.test_audience,
      created_user_name: exam.created_user_name ?? null,
      status: this.computeExamLifecycleStatus(exam.exam_start_time, exam.exam_end_time),
    };
  }

  private computeExamLifecycleStatus(start: Date, end: Date): ExamLifecycleStatusEnum {
    const now = Date.now();
    const t0 = new Date(start).getTime();
    const t1 = new Date(end).getTime();
    if (now < t0) {
      return ExamLifecycleStatusEnum.PENDING;
    }
    if (now > t1) {
      return ExamLifecycleStatusEnum.COMPLETED;
    }
    return ExamLifecycleStatusEnum.ONGOING;
  }

  private async findOneEntity(id: string): Promise<ExamEntity> {
    const exam = await this.examRepo.findOne({
      where: { id },
      relations: [
        'questions',
        'questionSections',
        'questionSections.questions',
        'questionSections.subject',
        'class',
        'excluded_students',
        'target_students',
        'primary_subject',
      ],
    });

    if (!exam) {
      throw new NotFoundException('Exam not found');
    }

    return exam;
  }

  /**
   * Wizard-shaped response for authenticated teacher/student callers.
   */
  private formatAuthorizedExamResponse(
    exam: ExamEntity,
    opts: {
      audience: 'teacher' | 'student';
      includeCorrectAnswers: boolean;
      includeQuestions?: boolean;
    },
  ): Record<string, unknown> {
    const includeQuestions = opts.includeQuestions !== false;
    const subjects = includeQuestions
      ? this.buildSubjectResponses(exam, opts.includeCorrectAnswers)
      : [];

    const response: Record<string, unknown> = {
      id: exam.id,
      test_name: exam.test_name,
      status: this.computeExamLifecycleStatus(exam.exam_start_time, exam.exam_end_time),
      is_active: exam.is_active,
      exam_category: exam.exam_category,
      formState: {
        testName: exam.test_name ?? '',
        duration: exam.duration_minutes ?? 0,
        passingScore: exam.passing_score ?? '',
        allowNegativeMarking: exam.is_negative_marking,
        negativeMarking: exam.negative_mark_value ?? '',
        isModelTest: Boolean(exam.is_model_test),
        allowScreenShare: exam.allow_screen_share ?? false,
        screenShareDisqualifySeconds: exam.screen_share_disqualify_seconds ?? 15,
        examCategory: exam.exam_category ?? ExamCategoryEnum.ACADEMIC,
        proctoring: {
          level: exam.proctoring_level,
          checks_off: exam.proctoring_checks_off ?? [],
          auto_disqualify: exam.auto_disqualify,
          disqualify_threshold: exam.disqualify_threshold,
          disqualify_checks: exam.disqualify_checks ?? null,
          alert_flags: exam.alert_flags ?? null,
        },
      },
      publishState: {
        publishTiming: exam.publish_timing,
        scheduleAt: exam.exam_start_time,
        endingAt: exam.exam_end_time,
        testAudience: exam.test_audience,
        selectedClassId: exam.class_id ?? '',
        selectedOfferingId: exam.offering_id ?? '',
        ...(opts.audience === 'teacher'
          ? {
              excluded_students: (exam.excluded_students ?? []).map((s) => s.id),
              specificStudents: (exam.target_students ?? []).map((s) => s.id),
            }
          : {}),
      },
      subjects,
      class_id: exam.class_id,
      class_name: exam.class?.class_name ?? null,
    };

    if (opts.audience === 'teacher') {
      response.created_by = exam.created_by;
      response.created_user_name = exam.created_user_name;
      response.created_at = exam.created_at;
      response.updated_at = exam.updated_at;
      // The session decides whether the test can still be changed (closed = read-only, FND-01).
      response.session_id = exam.session_id;
    }

    return response;
  }

  /** Used by list endpoints and create responses (teacher view). */
  private formatExamResponse(
    exam: ExamEntity,
    opts: { includeCorrectAnswers: boolean; includeQuestions?: boolean } = {
      includeCorrectAnswers: true,
      includeQuestions: true,
    },
  ) {
    return this.formatAuthorizedExamResponse(exam, {
      audience: 'teacher',
      includeCorrectAnswers: opts.includeCorrectAnswers,
      includeQuestions: opts.includeQuestions,
    });
  }

  private buildSubjectResponses(exam: ExamEntity, includeCorrectAnswers: boolean): ExamSubjectResponse[] {
    const sections = [...(exam.questionSections || [])].sort((a, b) => a.sort_order - b.sort_order);

    if (sections.length === 0) {
      const legacyQuestions = [...(exam.questions || [])]
        .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
        .map((q) => this.formatQuestionResponse(q, includeCorrectAnswers));

      if (legacyQuestions.length === 0) {
        return [];
      }

      return [
        {
          id: exam.primary_subject?.id ?? null,
          name: exam.primary_subject?.name ?? exam.subject ?? null,
          code: exam.primary_subject?.code ?? null,
          questions: legacyQuestions,
        },
      ];
    }

    const allRootQuestions: ExamQuestionEntity[] = [];
    const childrenByParent = new Map<string, ExamQuestionEntity[]>();
    const subjectMetaById = new Map<string, { id: string | null; name: string | null; code: string | null; moduleKey?: string | null }>();

    for (const section of sections) {
      if (section.module_key) {
        if (!subjectMetaById.has(section.module_key)) {
          subjectMetaById.set(section.module_key, {
            id: section.module_key,
            name: section.header_text || getModuleLabel(section.module_key),
            code: section.module_key,
            moduleKey: section.module_key,
          });
        }
      } else {
        const sectionSubject = section.subject ?? null;
        if (sectionSubject?.id && !subjectMetaById.has(sectionSubject.id)) {
          subjectMetaById.set(sectionSubject.id, {
            id: sectionSubject.id,
            name: sectionSubject.name ?? null,
            code: sectionSubject.code ?? null,
          });
        }
      }

      for (const q of section.questions || []) {
        if (q.module_key) {
          if (!subjectMetaById.has(q.module_key)) {
            subjectMetaById.set(q.module_key, {
              id: q.module_key,
              name: getModuleLabel(q.module_key),
              code: q.module_key,
              moduleKey: q.module_key,
            });
          }
        } else if (q.subject_id && q.subject && !subjectMetaById.has(q.subject_id)) {
          subjectMetaById.set(q.subject_id, {
            id: q.subject.id,
            name: q.subject.name ?? null,
            code: q.subject.code ?? null,
          });
        }
        if (q.parent_id) {
          const list = childrenByParent.get(q.parent_id) ?? [];
          list.push(q);
          childrenByParent.set(q.parent_id, list);
        } else {
          allRootQuestions.push(q);
        }
      }
    }

    allRootQuestions.sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));

    const grouped = new Map<string, ExamSubjectResponse>();
    for (const q of allRootQuestions) {
      const groupKey = q.module_key ?? q.subject_id ?? q.section?.module_key ?? q.section?.subject_id ?? exam.primary_subject?.id ?? `legacy:${exam.id}`;
      const meta =
        subjectMetaById.get(groupKey) ??
        (q.section?.module_key
          ? {
              id: q.section.module_key,
              name: getModuleLabel(q.section.module_key),
              code: q.section.module_key,
              moduleKey: q.section.module_key,
            }
          : q.section?.subject
            ? {
                id: q.section.subject.id,
                name: q.section.subject.name ?? null,
                code: q.section.subject.code ?? null,
              }
            : {
                id: exam.primary_subject?.id ?? null,
                name: exam.primary_subject?.name ?? exam.subject ?? null,
                code: exam.primary_subject?.code ?? null,
              });

      if (!grouped.has(groupKey)) {
        grouped.set(groupKey, {
          id: meta.id,
          name: meta.name,
          code: meta.code,
          moduleKey: meta.moduleKey,
          questions: [],
        });
      }

      grouped.get(groupKey)!.questions.push(
        this.formatQuestionResponse(q, includeCorrectAnswers, childrenByParent),
      );
    }

    // Preserve exam-wide order: subjects ordered by first question's sort_order
    return Array.from(grouped.values());
  }

  private formatQuestionResponse(
    question: ExamQuestionEntity,
    includeCorrectAnswers: boolean,
    childrenByParent?: Map<string, ExamQuestionEntity[]>,
  ): ExamQuestionResponse {
    const withMeta = (response: ExamQuestionResponse): ExamQuestionResponse => ({
      ...response,
      subjectId: question.subject_id ?? null,
      moduleKey: question.module_key ?? null,
      sortOrder: question.sort_order ?? 0,
      audioUrl: question.audio_url ?? undefined,
      timeLimitSeconds: question.time_limit_seconds ?? undefined,
      mediaMeta: question.media_meta_json ?? undefined,
    });

    if (question.category === QuestionCategoryEnum.PASSAGE && !question.parent_id) {
      const children = (childrenByParent?.get(question.id) ?? [])
        .sort((a, b) => a.sort_order - b.sort_order)
        .map((child) => this.formatPassageChildResponse(child, includeCorrectAnswers));

      const title = question.media_meta_json?.title ?? question.instruction ?? null;
      return withMeta({
        id: question.id,
        type: QuestionCategoryEnum.PASSAGE,
        passageText: question.passage_text ?? question.question,
        title,
        instruction: question.instruction ?? null,
        instructionLanguage:
          question.instruction ===
          'Read the passage / CQ below and answer the following questions'
            ? 'en'
            : question.instruction ===
                'নিচের অনুচ্ছেদ / সৃজনশীল প্রশ্নটি পড়ো এবং নিম্নলিখিত প্রশ্নগুলোর উত্তর দাও'
              ? 'bn'
              : null,
        imageUrl: question.image_url ?? undefined,
        childQuestions: children,
        showValidation: false,
      });
    }

    if (question.category === QuestionCategoryEnum.UNGRADED) {
      const base: ExamQuestionResponse = {
        id: question.id,
        type: QuestionCategoryEnum.UNGRADED,
        subType: question.sub_type,
        text: question.question,
        instruction: question.instruction ?? null,
        image: question.image_url ?? null,
        points: question.points ?? question.marks_per_question ?? null,
        wordLimit: question.media_meta_json?.wordLimit ?? undefined,
        showValidation: false,
      };
      if (includeCorrectAnswers && question.answer_json) {
        base.answer = question.answer_json;
      }
      return withMeta(base);
    }

    if (question.category === QuestionCategoryEnum.IELTS) {
      const base: ExamQuestionResponse = {
        id: question.id,
        type: QuestionCategoryEnum.IELTS,
        subType: question.sub_type,
        text: question.question,
        instruction: question.instruction ?? null,
        image: null,
        points: question.points ?? question.marks_per_question ?? null,
        wordLimit: question.media_meta_json?.wordLimit ?? undefined,
        showValidation: false,
      };
      if (question.question_type === QuestionTypeEnum.OBJECTIVE && question.options_json?.length) {
        base.options = question.options_json.map((o) => ({ id: o.id, text: o.text, image: null }));
      }
      if (question.matching_options_json) {
        base.matchingOptions = {
          left: question.matching_options_json.left.map((o) => ({ ...o, image: null })),
          right: question.matching_options_json.right.map((o) => ({ ...o, image: null })),
        };
      }
      if (includeCorrectAnswers && question.answer_json) {
        base.answer = question.answer_json;
      }
      return withMeta(base);
    }

    if (
      question.category === QuestionCategoryEnum.GRADED ||
      (question.category === QuestionCategoryEnum.PASSAGE && question.parent_id)
    ) {
      return withMeta(this.formatAutoScoredQuestionResponse(question, includeCorrectAnswers));
    }

    return withMeta(this.formatLegacyQuestionResponse(question, includeCorrectAnswers));
  }

  private formatPassageChildResponse(
    question: ExamQuestionEntity,
    includeCorrectAnswers: boolean,
  ): ExamQuestionResponse {
    if (question.sub_type === 'essay' || question.question_type === QuestionTypeEnum.SUBJECTIVE) {
      const base: ExamQuestionResponse = {
        id: question.id,
        type: QuestionCategoryEnum.PASSAGE,
        subType: question.sub_type,
        text: question.question,
        instruction: question.instruction ?? null,
        image: question.image_url ?? null,
        audioUrl: question.audio_url ?? undefined,
        timeLimitSeconds: question.time_limit_seconds ?? undefined,
        mediaMeta: question.media_meta_json ?? undefined,
        wordLimit: question.media_meta_json?.wordLimit ?? undefined,
        points: question.points ?? question.marks_per_question ?? null,
        showValidation: false,
      };
      if (includeCorrectAnswers && question.answer_json) {
        base.answer = question.answer_json;
      }
      return base;
    }

    const base = this.formatAutoScoredQuestionResponse(question, includeCorrectAnswers);
    return {
      ...base,
      type: QuestionCategoryEnum.PASSAGE,
      audioUrl: question.audio_url ?? undefined,
      timeLimitSeconds: question.time_limit_seconds ?? undefined,
      mediaMeta: question.media_meta_json ?? undefined,
    };
  }

  private formatAutoScoredQuestionResponse(
    question: ExamQuestionEntity,
    includeCorrectAnswers: boolean,
  ): ExamQuestionResponse {
    const options = (question.options_json ?? []).map((o) => ({
      id: o.id,
      text: o.text,
      image: o.image ?? null,
    }));

    const base: ExamQuestionResponse = {
      id: question.id,
      type: question.category === QuestionCategoryEnum.PASSAGE
        ? QuestionCategoryEnum.PASSAGE
        : QuestionCategoryEnum.GRADED,
      subType: question.sub_type,
      text: question.question,
      instruction: question.instruction ?? null,
      image: question.image_url ?? null,
      points: question.points ?? null,
      showValidation: false,
    };

    if (question.sub_type === 'matching-ordering' && question.matching_options_json) {
      base.matchingOptions = {
        left: question.matching_options_json.left.map((o) => ({
          id: o.id,
          text: o.text,
          image: o.image ?? null,
        })),
        right: question.matching_options_json.right.map((o) => ({
          id: o.id,
          text: o.text,
          image: o.image ?? null,
        })),
      };
    } else if (options.length) {
      base.options = options;
    }

    if (includeCorrectAnswers && question.answer_json) {
      base.answer = question.answer_json;
    }

    return base;
  }

  private formatLegacyQuestionResponse(
    question: ExamQuestionEntity,
    includeCorrectAnswers: boolean,
  ): ExamQuestionResponse {
    if (question.question_type === QuestionTypeEnum.OBJECTIVE) {
      const rawTexts = [
        question.option1,
        question.option2,
        question.option3,
        question.option4,
        question.option5,
      ] as (string | null | undefined)[];

      let lastFilled = -1;
      for (let i = 0; i < rawTexts.length; i++) {
        if (rawTexts[i]?.trim()) {
          lastFilled = i;
        }
      }

      const correctIndex =
        question.correct_option_index ?? this.getCorrectOptionIndexFromAnswer(question.correct_answer);
      const optionCount = Math.max(
        lastFilled + 1,
        correctIndex !== null && correctIndex >= 0 ? correctIndex + 1 : 0,
      );

      const options = rawTexts.slice(0, optionCount).map((text, index) => ({
        id: buildResponseOptionId(question.id, index),
        text: (text ?? '').trim(),
        image: null,
      }));

      const base: ExamQuestionResponse = {
        id: question.id,
        text: question.question,
        image: question.image_url ?? null,
        options,
        points: question.points ?? 1,
        instruction: question.instruction ?? null,
        showValidation: false,
      };

      if (!includeCorrectAnswers) {
        return base;
      }

      return {
        ...base,
        correctOptionId:
          correctIndex !== null && correctIndex >= 0 && correctIndex < options.length
            ? options[correctIndex].id
            : null,
      };
    }

    return {
      id: question.id,
      text: question.question,
      image: question.image_url ?? null,
      points: question.points ?? question.marks_per_question ?? null,
      instruction: question.instruction ?? null,
      showValidation: false,
    };
  }

  private getCorrectOptionIndexFromAnswer(
    answer?: CorrectAnswerEnum,
  ): number | null {
    if (!answer) {
      return null;
    }

    return CORRECT_ANSWER_ENUM_BY_OPTION_INDEX.indexOf(answer);
  }

  /**
   * Editing/disabling is only allowed while the exam has not started yet.
   */
  private assertExamEditableBeforeStart(exam: ExamEntity): void {
    if (Date.now() >= new Date(exam.exam_start_time).getTime()) {
      throw new ForbiddenException(
        'This exam has already started; it can no longer be edited or disabled.',
      );
    }
  }

  /**
   * Enable/disable an exam. Disabled exams are hidden from students and cannot be taken.
   * Owner (or admin) only, and only before the exam start time.
   */
  async setExamActive(
    id: string,
    active: boolean,
    jwtPayload: JwtPayloadInterface,
  ) {
    const exam = await this.findOneEntity(id);

    if (
      jwtPayload.role === RolesEnum.TEACHER &&
      exam.created_by !== jwtPayload.id
    ) {
      throw new ForbiddenException('You do not have permission to update this exam');
    }
    await assertExamSessionOpen(this.sessionRepo, exam.session_id);

    this.assertExamEditableBeforeStart(exam);

    exam.is_active = active ? ActiveStatusEnum.ACTIVE : ActiveStatusEnum.INACTIVE;
    exam.updated_by = jwtPayload.id;
    exam.updated_user_name = jwtPayload.full_name;
    exam.updated_at = new Date();
    await this.examRepo.save(exam);
    await this.examPaperCache.invalidate(exam.id);

    return this.formatExamResponse(exam, { includeCorrectAnswers: true });
  }

  /**
   * Replace an exam's details and questions via the wizard payload.
   * Owner (or admin) only, and only before the exam start time.
   */
  async updateFromWizard(
    id: string,
    dto: CreateExamWizardDto,
    jwtPayload: JwtPayloadInterface,
    orgContext?: OrgContext | null,
  ) {
    const { formState, subjects, publishState } = dto;

    const existing = await this.findOneEntity(id);

    if (
      jwtPayload.role !== RolesEnum.ADMIN &&
      jwtPayload.role !== RolesEnum.SUPER_ADMIN
    ) {
      await this.organizationAccessService.assertCanEditExam(existing, jwtPayload.id);
    }

    if (orgContext?.organizationId) {
      if (existing.organization_id !== orgContext.organizationId) {
        throw new ForbiddenException('Exam does not belong to the current organization context');
      }
    } else if (existing.organization_id && existing.organization_id !== TenantContext.current()?.organizationId) {
      // A personal session edits exams in the teacher's own SOLO organisation only (P2-01).
      throw new ForbiddenException(
        'This exam belongs to an organization. Provide X-Organization-Id.',
      );
    }
    await assertExamSessionOpen(this.sessionRepo, existing.session_id);

    this.assertExamEditableBeforeStart(existing);

    // Features and limits come from the exam's organisation (P2-02).
    const accountId = existing.organization_id ?? TenantContext.requireOrganizationId();

    if (formState.isModelTest) {
      await this.entitlementsService.assertFeature(
        accountId,
        FeatureKey.ALLOW_MODEL_TESTS,
        'Model tests are not available on your plan. Please upgrade to Pro.',
      );
    }

    for (const subj of subjects) {
      for (const raw of subj.questions) {
        const parsed = parseWizardQuestion(raw);
        if (parsed.kind === 'ungraded') {
          await this.entitlementsService.assertFeature(
            accountId,
            FeatureKey.ALLOW_UNGRADED_QUESTIONS,
            'Ungraded questions are not available on your plan. Please upgrade.',
          );
        }
        if (parsed.kind === 'passage') {
          await this.entitlementsService.assertFeature(
            accountId,
            FeatureKey.ALLOW_PASSAGE_QUESTIONS,
            'Passage questions are not available on your plan. Please upgrade.',
          );
        }
        const questionImage = (raw as { image?: unknown }).image;
        if (questionImage) {
          await this.entitlementsService.assertFeature(
            accountId,
            FeatureKey.ALLOW_QUESTION_IMAGES,
            'Question images are not available on your plan. Please upgrade.',
          );
        }
      }
    }

    if (publishState.scheduleAt >= publishState.endingAt) {
      throw new BadRequestException('Start time must be before end time');
    }
    const proctoring = await this.resolveProctoring(accountId, formState.proctoring, existing);

    if (formState.allowNegativeMarking) {
      const v = Number(formState.negativeMarking);
      if (
        formState.negativeMarking === undefined ||
        formState.negativeMarking === null ||
        Number.isNaN(v) ||
        v <= 0 ||
        v > 100
      ) {
        throw new BadRequestException(
          'Negative marking must be a percentage between 1 and 100 when enabled',
        );
      }
    }

    const examCategory = formState.examCategory ?? ExamCategoryEnum.ACADEMIC;

    if (examCategory === ExamCategoryEnum.ACADEMIC) {
      const subjectIds = subjects.map((s) => s.id);
      await this.subjectService.assertSubjectsExist(subjectIds);
    } else if (examCategory === ExamCategoryEnum.IELTS) {
      for (const subj of subjects) {
        const moduleKey = subj.moduleKey ?? subj.id;
        if (!isValidModuleKeyForCategory(examCategory, moduleKey)) {
          throw new BadRequestException(`Invalid module key "${moduleKey}" for ${examCategory} exam`);
        }
      }
    }

    for (const subj of subjects) {
      validateSubjectQuestions(subj.questions);
    }

    this.assertWizardSubjectAndPassingRules(formState, subjects);

    const { hasAutoScored, hasManual } = this.countQuestionCategories(subjects);
    if (!hasAutoScored && !hasManual) {
      throw new BadRequestException('Exam must include at least one question');
    }

    const isModelTest =
      examCategory === ExamCategoryEnum.IELTS ? false : Boolean(formState.isModelTest);
    const primarySubjectId = examCategory === ExamCategoryEnum.IELTS ? null : (isModelTest ? null : subjects[0].id);

    if (orgContext?.organizationId) {
      await this.assertOrgWizardClassAndSubject(
        jwtPayload,
        orgContext,
        publishState,
        primarySubjectId,
      );
    } else if (publishState.testAudience === TestAudienceEnum.SELECTED_CLASS) {
      if (!publishState.selectedClassId) {
        throw new BadRequestException('selectedClassId is required when test audience is selected_class');
      }
      const cls = await this.classRepo.findOne({ where: { id: publishState.selectedClassId } });
      if (!cls) throw new BadRequestException('Class not found');
      if (
        jwtPayload.role === RolesEnum.TEACHER &&
        cls.teacher_id !== jwtPayload.id
      ) {
        throw new ForbiddenException('You do not own this class');
      }
    }

    const offering = await this.resolveExamOffering(publishState, jwtPayload, orgContext);

    let targetStudents: UserEntity[] = [];
    if (publishState.testAudience === TestAudienceEnum.SPECIFIC_STUDENTS) {
      const ids = publishState.specificStudents || [];
      if (ids.length === 0) {
        throw new BadRequestException('specificStudents must contain at least one student id');
      }
      targetStudents = await this.userRepo.find({
        where: { id: In(ids), role: RolesEnum.STUDENT },
      });
      if (targetStudents.length !== ids.length) {
        throw new BadRequestException('One or more student ids are invalid');
      }
    }

    let excludedStudents: UserEntity[] = [];
    const excludedIds = publishState.excluded_students ?? [];
    if (excludedIds.length > 0) {
      excludedStudents = await this.userRepo.find({
        where: { id: In(excludedIds), role: RolesEnum.STUDENT },
      });
      if (excludedStudents.length !== excludedIds.length) {
        throw new BadRequestException('One or more excluded student ids are invalid');
      }
    }

    let studentCount = 0;
    if (publishState.testAudience === TestAudienceEnum.SPECIFIC_STUDENTS) {
      studentCount = targetStudents.length;
    } else if (publishState.testAudience === TestAudienceEnum.SELECTED_CLASS && publishState.selectedClassId) {
      // A subject-class test counts that subject class's students; otherwise the class's.
      const approvedCount = publishState.selectedOfferingId
        ? (await countRosterByOffering(this.enrolmentRepo, [publishState.selectedOfferingId])).get(publishState.selectedOfferingId) ?? 0
        : (await countActiveByClass(this.enrolmentRepo, [publishState.selectedClassId])).get(publishState.selectedClassId) ?? 0;
      studentCount = Math.max(0, approvedCount - excludedStudents.length);
    }

    if (studentCount > 0) {
      const entitlements = await this.entitlementsService.getEntitlements(accountId);
      const maxStudents = entitlements.limits[LimitKey.MAX_STUDENTS_PER_EXAM] ?? 0;
      if (maxStudents > 0 && studentCount > maxStudents) {
        throw new PlanLimitReachedException(
          LimitKey.MAX_STUDENTS_PER_EXAM,
          `This exam targets ${studentCount} students, which exceeds your plan limit of ${maxStudents}. Please upgrade.`,
        );
      }
    }

    const examType =
      hasAutoScored && !hasManual
        ? ExamTypeEnum.OBJECTIVE
        : hasManual && !hasAutoScored
          ? ExamTypeEnum.SUBJECTIVE
          : ExamTypeEnum.OBJECTIVE;

    const negativeVal = formState.allowNegativeMarking
      ? Number(formState.negativeMarking)
      : undefined;

    let examSubjectLabel = formState.testName.trim();
    if (examCategory === ExamCategoryEnum.IELTS) {
      examSubjectLabel = formState.testName.trim() || 'IELTS';
    } else if (primarySubjectId) {
      try {
        const sub = await this.subjectService.findOne(primarySubjectId);
        examSubjectLabel = sub.name;
      } catch {
        // Subject missing despite assertSubjectsExist — keep test title
      }
    }

    return this.dataSource.transaction(async (manager) => {
      const examRepo = manager.getRepository(ExamEntity);
      const questionRepo = manager.getRepository(ExamQuestionEntity);
      const sectionRepo = manager.getRepository(ExamQuestionSectionEntity);

      // No submissions exist before the start time, so replacing questions is safe.
      await questionRepo.createQueryBuilder().delete().where('exam_id = :id', { id }).execute();
      await sectionRepo.createQueryBuilder().delete().where('exam_id = :id', { id }).execute();

      const examRow = await examRepo.findOne({
        where: { id },
        relations: ['excluded_students', 'target_students'],
      });
      if (!examRow) throw new NotFoundException('Exam not found');

      examRow.exam_type = examType;
      examRow.exam_kind = isModelTest ? ExamKindEnum.MODEL : ExamKindEnum.HYBRID;
      examRow.is_model_test = isModelTest;
      examRow.test_name = formState.testName.trim();
      examRow.primary_subject_id = primarySubjectId;
      examRow.duration_minutes = formState.duration;
      examRow.passing_score = formState.passingScore ?? null;
      examRow.publish_timing = publishState.publishTiming;
      examRow.test_audience = publishState.testAudience;
      examRow.exam_start_time = publishState.scheduleAt;
      examRow.exam_end_time = publishState.endingAt;
      examRow.is_negative_marking = formState.allowNegativeMarking;
      Object.assign(examRow, proctoring);
      examRow.negative_mark_value = negativeVal ?? null;
      examRow.subject = examSubjectLabel;
      examRow.exam_category = examCategory;
      examRow.class_id =
        publishState.testAudience === TestAudienceEnum.SELECTED_CLASS
          ? publishState.selectedClassId!
          : null;
      examRow.offering_id = offering?.id ?? null;
      if (offering) examRow.session_id = offering.session_id;
      examRow.excluded_students = excludedStudents;
      examRow.target_students = targetStudents;
      examRow.updated_by = jwtPayload.id;
      examRow.updated_user_name = jwtPayload.full_name;
      examRow.updated_at = new Date();
      await examRepo.save(examRow);

      await this.persistWizardSubjects(manager, id, subjects, jwtPayload, dto.questionOrder);

      const reloaded = await examRepo.findOne({
        where: { id },
        relations: [
          'questions',
          'questionSections',
          'questionSections.questions',
          'questionSections.subject',
          'class',
          'excluded_students',
          'target_students',
          'primary_subject',
        ],
      });
      if (!reloaded) throw new NotFoundException('Exam not found after update');

      await this.examPaperCache.invalidate(id);

      return this.formatExamResponse(reloaded, { includeCorrectAnswers: true });
    });
  }

  /**
   * Create sections + questions for an exam from the wizard subjects payload.
   * Uses exam-wide contiguous sort_order (respecting optional questionOrder).
   */
  private async persistWizardSubjects(
    manager: EntityManager,
    examId: string,
    subjects: CreateExamWizardDto['subjects'],
    jwtPayload: JwtPayloadInterface,
    questionOrder?: string[],
  ): Promise<void> {
    const sectionRepo = manager.getRepository(ExamQuestionSectionEntity);
    const questionRepo = manager.getRepository(ExamQuestionEntity);

    const sectionByKey = new Map<string, ExamQuestionSectionEntity>();
    let sectionOrder = 0;
    for (const subj of subjects) {
      const moduleKey = this.resolveWizardModuleKey(subj);
      const isModule = Boolean(moduleKey);
      const flatKey = moduleKey || subj.id;

      const sectionPayload: DeepPartial<ExamQuestionSectionEntity> = {
        exam_id: examId,
        subject_id: isModule ? null : subj.id,
        module_key: moduleKey,
        section_type: 'mixed',
        header_text: isModule ? (subj.name || getModuleLabel(moduleKey!)) : null,
        instruction: null,
        sort_order: sectionOrder++,
        created_by: jwtPayload.id,
        created_user_name: jwtPayload.full_name,
        created_at: new Date(),
      };
      const section = sectionRepo.create(sectionPayload);
      const savedSec = await sectionRepo.save(section);
      sectionByKey.set(flatKey, savedSec);
    }

    type FlatWizardQuestion = {
      flatKey: string;
      subjectId: string | null;
      moduleKey: string | null;
      questionId: string;
      raw: CreateExamWizardDto['subjects'][number]['questions'][number];
    };

    const flat: FlatWizardQuestion[] = [];
    for (const subj of subjects) {
      const moduleKey = this.resolveWizardModuleKey(subj);
      const flatKey = moduleKey || subj.id;
      const subjectId = moduleKey ? null : subj.id;

      for (const raw of subj.questions) {
        const questionId =
          typeof (raw as { id?: unknown }).id === 'string' ? (raw as { id: string }).id : '';
        flat.push({ flatKey, subjectId, moduleKey, questionId, raw });
      }
    }

    if (questionOrder?.length) {
      const orderMap = new Map(questionOrder.map((id, index) => [id, index]));
      flat.sort((a, b) => {
        const aOrder = orderMap.has(a.questionId) ? orderMap.get(a.questionId)! : Number.MAX_SAFE_INTEGER;
        const bOrder = orderMap.has(b.questionId) ? orderMap.get(b.questionId)! : Number.MAX_SAFE_INTEGER;
        return aOrder - bOrder;
      });
    }

    let globalOrder = 0;
    for (const item of flat) {
      const savedSec = sectionByKey.get(item.flatKey);
      if (!savedSec) {
        continue;
      }

      const parsed = parseWizardQuestion(item.raw);
      if (parsed.kind === 'passage') {
        globalOrder = await this.persistPassageQuestion(
          questionRepo,
          examId,
          savedSec.id,
          item.subjectId,
          item.moduleKey,
          parsed.data,
          globalOrder,
          jwtPayload,
        );
      } else if (parsed.kind === 'graded') {
        await this.persistAutoScoredQuestion(
          questionRepo,
          examId,
          savedSec.id,
          item.subjectId,
          item.moduleKey,
          parsed.data,
          globalOrder++,
          jwtPayload,
          QuestionCategoryEnum.GRADED,
          null,
        );
      } else if (parsed.kind === 'ielts') {
        const isManual = (IELTS_MANUAL_SUB_TYPES as readonly string[]).includes(parsed.data.subType);
        if (isManual) {
          await this.persistUngradedQuestion(
            questionRepo,
            examId,
            savedSec.id,
            item.subjectId,
            item.moduleKey,
            parsed.data,
            globalOrder++,
            jwtPayload,
            QuestionCategoryEnum.IELTS,
          );
        } else {
          await this.persistAutoScoredQuestion(
            questionRepo,
            examId,
            savedSec.id,
            item.subjectId,
            item.moduleKey,
            parsed.data,
            globalOrder++,
            jwtPayload,
            QuestionCategoryEnum.IELTS,
            null,
          );
        }
      } else {
        await this.persistUngradedQuestion(
          questionRepo,
          examId,
          savedSec.id,
          item.subjectId,
          item.moduleKey,
          parsed.data,
          globalOrder++,
          jwtPayload,
        );
      }
    }
  }

  async updateExcludedStudents(
    examId: string,
    studentIds: string[],
    jwtPayload: JwtPayloadInterface,
    orgContext?: OrgContext | null,
  ) {
    const exam = await this.findOneEntity(examId);

    if (
      jwtPayload.role !== RolesEnum.ADMIN &&
      jwtPayload.role !== RolesEnum.SUPER_ADMIN
    ) {
      await this.organizationAccessService.assertCanEditExam(exam, jwtPayload.id);
    }
    await assertExamSessionOpen(this.sessionRepo, exam.session_id);

    const students = await this.userRepo.find({
      where: { id: In(studentIds), role: RolesEnum.STUDENT },
    });

    exam.excluded_students = students;
    await this.examRepo.save(exam);
    await this.examPaperCache.invalidate(examId);

    return this.findOne(examId, jwtPayload, orgContext);
  }

  async delete(
    id: string,
    jwtPayload: JwtPayloadInterface,
    _orgContext?: OrgContext | null,
  ): Promise<void> {
    const exam = await this.findOneEntity(id);

    if (
      jwtPayload.role !== RolesEnum.ADMIN &&
      jwtPayload.role !== RolesEnum.SUPER_ADMIN
    ) {
      await this.organizationAccessService.assertCanEditExam(exam, jwtPayload.id);
    }
    await assertExamSessionOpen(this.sessionRepo, exam.session_id);

    await this.examRepo.remove(exam);
    await this.examPaperCache.invalidate(id);
  }

  // ========================
  // TEACHER GRADING
  // ========================

  async getGradingList(
    jwtPayload: JwtPayloadInterface,
    query: GradingListQueryDto,
    orgContext?: OrgContext | null,
  ): Promise<{ items: Record<string, unknown>[]; meta: Record<string, number> }> {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(50, Math.max(1, query.limit ?? 10));
    const now = new Date();

    const qb = this.examRepo
      .createQueryBuilder('exam')
      .leftJoinAndSelect('exam.class', 'class')
      .leftJoinAndSelect('exam.primary_subject', 'primary_subject')
      .leftJoinAndSelect('exam.questionSections', 'questionSections')
      .leftJoinAndSelect('questionSections.questions', 'sectionQuestions')
      .leftJoinAndSelect('exam.questions', 'questions')
      .leftJoinAndSelect('exam.excluded_students', 'excluded_students')
      .andWhere('exam.exam_end_time < :now', { now });

    if (orgContext?.organizationId) {
      await this.organizationAccessService.requireApprovedMember(
        orgContext.organizationId,
        jwtPayload.id,
      );
      // Only creator can grade — list only own exams even for OWNER/ADMIN; a class teacher also
      // sees, read-only, the tests that reach their sections (17 Dec 2026).
      qb.andWhere('exam.organization_id = :orgId', { orgId: orgContext.organizationId });
      const classTeacherExamIds = await this.classTeacherExamIds(orgContext.organizationId, jwtPayload);
      if (classTeacherExamIds.length) {
        qb.andWhere('(exam.created_by = :teacherId OR exam.id IN (:...classTeacherExamIds))', { teacherId: jwtPayload.id, classTeacherExamIds });
      } else {
        qb.andWhere('exam.created_by = :teacherId', { teacherId: jwtPayload.id });
      }
    } else {
      qb.andWhere('exam.created_by = :teacherId', { teacherId: jwtPayload.id });
      qb.andWhere('exam.organization_id = :soloOrgId', { soloOrgId: TenantContext.requireOrganizationId() });
    }

    if (query.search?.trim()) {
      const term = `%${query.search.trim()}%`;
      qb.andWhere(
        '(exam.test_name ILIKE :term OR exam.subject ILIKE :term OR class.class_name ILIKE :term)',
        { term },
      );
    }

    qb.orderBy('exam.exam_end_time', 'DESC');

    const exams = await qb.getMany();
    const scopes = await this.readScopes(exams, jwtPayload);
    const metrics = await this.loadExamListMetrics(exams);
    const gradingStats = await this.loadExamGradingStats(exams, scopes);
    const sectionMetrics = new Map<string, ExamListMetrics>();
    for (const exam of exams) {
      const students = scopes.get(exam.id)?.students;
      if (students) sectionMetrics.set(exam.id, await this.sectionMetrics(exam, students));
    }

    let items = exams.map((exam) => {
      const hasManualQuestions = examHasManualQuestions(exam);
      const stat = gradingStats.get(exam.id)!;
      const examMetrics = sectionMetrics.get(exam.id) ?? metrics.get(exam.id)!;

      return {
        id: exam.id,
        test_name: exam.test_name,
        subject: resolveExamSubjectLabel(exam),
        class_name: exam.class?.class_name ?? null,
        exam_end_time: exam.exam_end_time,
        lifecycle_status: this.computeExamLifecycleStatus(
          exam.exam_start_time,
          exam.exam_end_time,
        ),
        total_participants: examMetrics.participant_count,
        submitted_count: stat.submitted_count,
        graded_count: stat.graded_count,
        pending_count: stat.pending_count,
        average_percentage: stat.average_percentage,
        has_manual_questions: hasManualQuestions,
        is_result_published: Boolean(exam.result_published_at),
        result_published_at: exam.result_published_at ?? null,
        grading_status: computeGradingStatus(exam, hasManualQuestions, stat.submitted_submissions),
        view_only: scopes.get(exam.id)?.view_only ?? false,
      };
    });

    if (query.status) {
      items = items.filter((item) => item.grading_status === query.status);
    }

    const total = items.length;
    const paginatedItems = items.slice((page - 1) * limit, page * limit);

    return {
      items: paginatedItems,
      meta: {
        page,
        limit,
        total,
        total_pages: Math.ceil(total / limit) || 1,
      },
    };
  }

  async getGradingSummary(
    examId: string,
    jwtPayload: JwtPayloadInterface,
    query: GradingSummaryQueryDto,
  ): Promise<Record<string, unknown>> {
    const exam = await this.findOneEntity(examId);
    // The teacher who made it and managers see every student; a class teacher their section's.
    const scope = await this.readAccess.scope(exam, jwtPayload);
    const hasManualQuestions = examHasManualQuestions(exam);
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(50, Math.max(1, query.limit ?? 10));

    const metrics = await this.loadExamListMetrics([exam]);
    const gradingStats = await this.loadExamGradingStats([exam], new Map([[exam.id, scope]]));
    const stat = gradingStats.get(exam.id)!;
    const examMetrics = scope.students ? await this.sectionMetrics(exam, scope.students) : metrics.get(exam.id)!;

    const totalStudents =
      examMetrics.participant_count > 0
        ? examMetrics.participant_count
        : stat.submitted_count;

    const submissionsQb = this.submissionRepo
      .createQueryBuilder('submission')
      .leftJoinAndSelect('submission.student', 'student')
      .where('submission.exam_id = :examId', { examId })
      .andWhere('submission.status IN (:...statuses)', {
        statuses: TEACHER_VISIBLE_SUBMISSION_STATUSES,
      })
      .orderBy('submission.submitted_at', 'DESC');
    if (scope.students) {
      if (scope.students.size === 0) submissionsQb.andWhere('1 = 0');
      else submissionsQb.andWhere('submission.student_id IN (:...scopeStudents)', { scopeStudents: [...scope.students] });
    }

    if (query.search?.trim()) {
      const term = `%${query.search.trim()}%`;
      submissionsQb.andWhere(
        '(student.full_name ILIKE :term OR student.email ILIKE :term OR student.phone ILIKE :term)',
        { term },
      );
    }

    const [submissions, submissionTotal] = await submissionsQb
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    const gradingStatus = computeGradingStatus(exam, hasManualQuestions, stat.submitted_submissions);
    const scale = await this.gradingScales.getScale(exam.organization_id ?? null);
    const { parseProctoringEvents, summarizeProctoringEvents } = await import(
      './utils/proctoring-events.util'
    );

    return {
      exam: {
        id: exam.id,
        test_name: exam.test_name,
        subject: resolveExamSubjectLabel(exam),
        class_name: exam.class?.class_name ?? null,
        total_marks: computeExamTotalMarks(exam),
        has_manual_questions: hasManualQuestions,
        grading_status: gradingStatus,
        is_result_published: Boolean(exam.result_published_at),
        result_published_at: exam.result_published_at ?? null,
        passing_score: exam.passing_score,
        exam_end_time: exam.exam_end_time,
        view_only: scope.view_only,
      },
      stats: {
        total_students: totalStudents,
        submissions: stat.submitted_count,
        not_submitted: Math.max(0, totalStudents - stat.submitted_count),
        graded: stat.graded_count,
        pending: stat.pending_count,
        average_percentage: stat.average_percentage,
      },
      submissions: submissions.map((submission) => {
        const events = parseProctoringEvents(submission.proctoring_events_json);
        const summary = summarizeProctoringEvents(events);
        const percentage = computePercentage(submission.total_score, submission.max_score);
        return {
          submission_id: submission.id,
          student_id: submission.student_id,
          student_name: submission.student?.full_name ?? null,
          email: submission.student?.email ?? null,
          phone: submission.student?.phone ?? null,
          submitted_at: submission.submitted_at ?? null,
          started_at: submission.started_at ?? null,
          status: submission.status,
          total_score: submission.total_score ?? null,
          max_score: submission.max_score ?? null,
          percentage,
          grade: gradeForPercentage(scale.bands, percentage),
          is_graded: submission.is_graded,
          grading_status: submission.is_graded
            ? SubmissionGradingStatusEnum.GRADED
            : SubmissionGradingStatusEnum.PENDING,
          browser_switch_count: submission.browser_switch_count ?? 0,
          tab_switch_count: submission.tab_switch_count ?? 0,
          disqualification_reason: submission.disqualification_reason ?? null,
          proctoring_summary: summary,
          proctoring_events: events,
        };
      }),
      meta: {
        page,
        limit,
        total: submissionTotal,
        total_pages: Math.ceil(submissionTotal / limit) || 1,
      },
    };
  }

  async publishResult(
    examId: string,
    jwtPayload: JwtPayloadInterface,
  ): Promise<Record<string, unknown>> {
    await this.assertTeacherCanMonitorExam(examId, jwtPayload);

    const exam = await this.findOneEntity(examId);
    await assertExamSessionOpen(this.sessionRepo, exam.session_id);

    if (exam.result_published_at) {
      return {
        is_result_published: true,
        result_published_at: exam.result_published_at,
        grading_status: GradingStatusEnum.PUBLISHED,
      };
    }

    const submittedSubmissions = await this.submissionRepo.find({
      where: {
        exam_id: examId,
        status: In(FINALIZED_SUBMISSION_STATUSES),
      },
    });

    const ungraded = submittedSubmissions.filter((submission) => !submission.is_graded);
    if (ungraded.length > 0) {
      throw new BadRequestException('Grade all submissions before publishing.');
    }

    exam.result_published_at = new Date();
    exam.updated_at = new Date();
    exam.updated_by = jwtPayload.id;
    await this.examRepo.save(exam);
    this.audit.record({
      action: AUDIT_ACTIONS.EXAM_RESULTS_PUBLISH,
      organizationId: exam.organization_id ?? TenantContext.current()?.organizationId,
      actorId: jwtPayload.id,
      entityType: 'exam',
      entityId: exam.id,
      after: { test_name: exam.test_name, published_at: exam.result_published_at, submissions: submittedSubmissions.length },
    });

    return {
      is_result_published: true,
      result_published_at: exam.result_published_at,
      grading_status: GradingStatusEnum.PUBLISHED,
    };
  }

  private async loadExamGradingStats(exams: ExamEntity[], scopes?: Map<string, ExamReadScope>): Promise<
    Map<
      string,
      {
        submitted_count: number;
        graded_count: number;
        pending_count: number;
        average_percentage: number | null;
        submitted_submissions: Pick<StudentExamSubmissionEntity, 'is_graded'>[];
      }
    >
  > {
    const out = new Map<
      string,
      {
        submitted_count: number;
        graded_count: number;
        pending_count: number;
        average_percentage: number | null;
        submitted_submissions: Pick<StudentExamSubmissionEntity, 'is_graded'>[];
      }
    >();

    if (exams.length === 0) {
      return out;
    }

    const examIds = exams.map((exam) => exam.id);
    const submissions = await this.submissionRepo.find({
      where: {
        exam_id: In(examIds),
        status: In(FINALIZED_SUBMISSION_STATUSES),
      },
      select: ['id', 'exam_id', 'student_id', 'is_graded', 'total_score', 'max_score'],
    });

    const submissionsByExam = new Map<string, StudentExamSubmissionEntity[]>();
    for (const submission of submissions) {
      const students = scopes?.get(submission.exam_id)?.students;
      if (students && !students.has(submission.student_id)) continue;
      const existing = submissionsByExam.get(submission.exam_id) ?? [];
      existing.push(submission);
      submissionsByExam.set(submission.exam_id, existing);
    }

    for (const exam of exams) {
      const examSubmissions = submissionsByExam.get(exam.id) ?? [];
      const gradedSubmissions = examSubmissions.filter((submission) => submission.is_graded);
      const gradedWithScores = gradedSubmissions.filter((submission) => Number(submission.max_score) > 0);

      let averagePercentage: number | null = null;
      if (gradedWithScores.length > 0) {
        const totalPercentage = gradedWithScores.reduce((sum, submission) => {
          return sum + (Number(submission.total_score) || 0) / Number(submission.max_score) * 100;
        }, 0);
        averagePercentage = Math.round((totalPercentage / gradedWithScores.length) * 100) / 100;
      }

      out.set(exam.id, {
        submitted_count: examSubmissions.length,
        graded_count: gradedSubmissions.length,
        pending_count: examSubmissions.length - gradedSubmissions.length,
        average_percentage: averagePercentage,
        submitted_submissions: examSubmissions,
      });
    }

    return out;
  }

  /**
   * Full class roster for an exam: every assigned student with status + proctoring summary.
   */
  async getExamClassRoster(
    examId: string,
    jwtPayload: JwtPayloadInterface,
  ): Promise<Record<string, unknown>> {
    const exam = await this.examRepo.findOne({
      where: { id: examId },
      relations: ['class', 'excluded_students'],
    });
    if (!exam) {
      throw new NotFoundException('Exam not found');
    }
    const scope = await this.readAccess.scope(exam, jwtPayload);

    const excludedIds = new Set((exam.excluded_students || []).map((student) => student.id));
    const roster = await examClassAudience(this.enrolmentRepo, exam);
    const classStudents = roster
      .map((row) => row.student)
      .filter((student): student is UserEntity => {
        if (!student) {
          return false;
        }
        return !excludedIds.has(student.id) && (!scope.students || scope.students.has(student.id));
      });

    const submissions = await this.submissionRepo.find({
      where: { exam_id: examId },
    });
    const byStudent = new Map(submissions.map((submission) => [submission.student_id, submission]));
    const scale = await this.gradingScales.getScale(exam.organization_id ?? null);
    const { parseProctoringEvents, summarizeProctoringEvents } = await import(
      './utils/proctoring-events.util'
    );

    const counts = {
      not_started: 0,
      in_progress: 0,
      submitted: 0,
      auto_submitted: 0,
      disqualified: 0,
    };

    const students = classStudents.map((student) => {
      const submission = byStudent.get(student.id);
      const status = submission?.status ?? ExamSubmissionStatusEnum.NOT_STARTED;
      if (status === ExamSubmissionStatusEnum.NOT_STARTED) counts.not_started += 1;
      else if (status === ExamSubmissionStatusEnum.IN_PROGRESS) counts.in_progress += 1;
      else if (status === ExamSubmissionStatusEnum.SUBMITTED) counts.submitted += 1;
      else if (status === ExamSubmissionStatusEnum.AUTO_SUBMITTED) counts.auto_submitted += 1;
      else if (status === ExamSubmissionStatusEnum.DISQUALIFIED) counts.disqualified += 1;

      const events = parseProctoringEvents(submission?.proctoring_events_json);
      const summary = summarizeProctoringEvents(events);
      const durationSeconds =
        submission?.started_at && submission?.submitted_at
          ? Math.max(
              0,
              Math.round(
                (new Date(submission.submitted_at).getTime() - new Date(submission.started_at).getTime()) /
                  1000,
              ),
            )
          : null;

      return {
        student_id: student.id,
        student_name: student.full_name ?? null,
        email: student.email ?? null,
        phone: student.phone ?? null,
        status,
        started_at: submission?.started_at ?? null,
        submitted_at: submission?.submitted_at ?? null,
        duration_seconds: durationSeconds,
        total_score: submission?.total_score ?? null,
        max_score: submission?.max_score ?? null,
        grade: submission ? gradeForPercentage(scale.bands, computePercentage(submission.total_score, submission.max_score)) : null,
        is_graded: submission?.is_graded ?? false,
        browser_switch_count: submission?.browser_switch_count ?? 0,
        tab_switch_count: submission?.tab_switch_count ?? 0,
        disqualification_reason: submission?.disqualification_reason ?? null,
        proctoring_summary: summary,
        proctoring_events: events,
        submission_id: submission?.id ?? null,
      };
    });

    return {
      exam: {
        id: exam.id,
        test_name: exam.test_name,
        class_id: exam.class?.id ?? null,
        class_name: exam.class?.class_name ?? null,
        view_only: scope.view_only,
      },
      counts,
      students,
    };
  }
}
