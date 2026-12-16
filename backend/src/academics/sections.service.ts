import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, IsNull, Repository } from 'typeorm';
import { tenantScoped } from 'src/common/tenancy/tenant-repository';
import { ClassEntity } from 'src/classes/entities/class.entity';
import { ClassSubjectEntity } from 'src/classes/entities/class-subject.entity';
import { SubjectEntity } from 'src/subjects/entities/subject.entity';
import { UserEntity } from 'src/user/entities/user.entity';
import { OrganizationAccessService } from 'src/organizations/organization-access.service';
import { OrgSettingsService } from 'src/organizations/org-settings.service';
import { AcademicSessionsService } from './academic-sessions.service';
import { AcademicSessionEntity, AcademicSessionStatusEnum } from './entities/academic-session.entity';
import { CourseOfferingEntity, OfferingEnrolmentModeEnum } from './entities/course-offering.entity';
import { EnrolmentEntity, EnrolmentStatusEnum } from './entities/enrolment.entity';
import { OfferingEnrolmentEntity, OfferingEnrolmentStatusEnum } from './entities/offering-enrolment.entity';
import { OfferingTeacherEntity } from './entities/offering-teacher.entity';
import { SectionEntity } from './entities/section.entity';
import { activeEnrolmentCondition, openSessionCondition } from './enrolment-queries';
import { OfferingRosterService, RosterStudent } from './offering-roster.service';
import {
  CreateOfferingDto,
  CreateSectionDto,
  SetOfferingStudentsDto,
  SetOfferingTeachersDto,
  UpdateOfferingDto,
  UpdateSectionDto,
} from './dto/section.dto';

interface Actor {
  id: string;
  full_name?: string | null;
}

type PersonView = { id: string; full_name: string };

/** A section whose class teacher is the caller (`classTeacherSections`). */
export interface ClassTeacherSection {
  id: string;
  class_id: string;
  session_id: string;
  offering_ids: string[];
}

export interface SectionView {
  id: string;
  class_id: string;
  session_id: string;
  name: string;
  shift: SectionEntity['shift'];
  room: string | null;
  class_teacher: PersonView | null;
  student_count: number;
}

export interface OfferingView {
  id: string;
  section_id: string;
  session_id: string;
  term_id: string | null;
  subject: { id: string; name: string; code: string | null };
  enrolment_mode: OfferingEnrolmentModeEnum;
  is_optional: boolean;
  teachers: PersonView[];
}

export interface EnrolmentView {
  id: string;
  student: (PersonView & { email: string | null; phone: string | null }) | null;
  roll_no: string | null;
  status: EnrolmentStatusEnum;
  invited_phone: string | null;
  invited_email: string | null;
  invited_name: string | null;
  joined_at: Date | null;
}

const person = (user?: UserEntity | null): PersonView | null => (user ? { id: user.id, full_name: user.full_name } : null);

/**
 * Sections of a class in a session (FND-02) and their subject classes (FND-19): teachers per
 * section + subject, and the students of optional subjects. Writes only the academics tables.
 */
@Injectable()
export class SectionsService {
  constructor(
    @InjectRepository(SectionEntity)
    private readonly sectionRepo: Repository<SectionEntity>,
    @InjectRepository(CourseOfferingEntity)
    private readonly offeringRepo: Repository<CourseOfferingEntity>,
    @InjectRepository(OfferingTeacherEntity)
    private readonly offeringTeacherRepo: Repository<OfferingTeacherEntity>,
    @InjectRepository(OfferingEnrolmentEntity)
    private readonly offeringEnrolmentRepo: Repository<OfferingEnrolmentEntity>,
    @InjectRepository(EnrolmentEntity)
    private readonly enrolmentRepo: Repository<EnrolmentEntity>,
    @InjectRepository(ClassEntity)
    private readonly classRepo: Repository<ClassEntity>,
    @InjectRepository(ClassSubjectEntity)
    private readonly classSubjectRepo: Repository<ClassSubjectEntity>,
    @InjectRepository(SubjectEntity)
    private readonly subjectRepo: Repository<SubjectEntity>,
    private readonly sessions: AcademicSessionsService,
    private readonly settings: OrgSettingsService,
    private readonly accessService: OrganizationAccessService,
    private readonly roster: OfferingRosterService,
    private readonly dataSource: DataSource,
  ) {}

  // ------------------------------------------------------------------ sections

  async listForClass(classId: string, sessionId?: string): Promise<SectionView[]> {
    const classEntity = await this.findClass(classId);
    const session = await this.resolveSession(classEntity.organization_id as string, sessionId);
    const sections = await tenantScoped(this.sectionRepo).find({
      where: { class_id: classId, session_id: session.id },
      relations: ['class_teacher'],
      order: { name: 'ASC' },
    });
    return this.toSectionViews(sections);
  }

  /** Every section of the organisation in a session (default session if none given), for overview pages. */
  async listForSession(sessionId?: string): Promise<SectionView[]> {
    const organizationId = tenantScoped(this.sectionRepo).currentOrganizationId;
    const session = await this.resolveSession(organizationId, sessionId);
    const sections = await tenantScoped(this.sectionRepo).find({
      where: { session_id: session.id },
      relations: ['class_teacher'],
      order: { name: 'ASC' },
    });
    return this.toSectionViews(sections);
  }

  /**
   * The request organisation's sections of a session (the default session if none is given) with
   * their class, ordered by class and section name, for the attendance setup grid (ATT-16).
   */
  async listWithClasses(sessionId?: string): Promise<{ session: AcademicSessionEntity; sections: SectionEntity[] }> {
    const organizationId = tenantScoped(this.sectionRepo).currentOrganizationId;
    const session = await this.resolveSession(organizationId, sessionId);
    const sections = await tenantScoped(this.sectionRepo)
      .createQueryBuilder('section')
      .innerJoinAndSelect('section.class', 'class')
      .andWhere('section.session_id = :sessionId', { sessionId: session.id })
      .getMany();
    // Natural order: Class 6 before Class 10.
    sections.sort(
      (a, b) =>
        (a.class?.class_name ?? '').localeCompare(b.class?.class_name ?? '', 'en', { numeric: true, sensitivity: 'base' }) ||
        a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' }),
    );
    return { session, sections };
  }

  /** A section of the request organisation with its class and session (404 otherwise). */
  async findSectionWithClass(id: string): Promise<SectionEntity> {
    const section = await tenantScoped(this.sectionRepo).findOne({ where: { id }, relations: ['class', 'session'] });
    if (!section) throw new NotFoundException('Section not found');
    return section;
  }

  /**
   * Sections of a session the teacher looks after (ATT-16): they teach one of its subject classes,
   * or are its class teacher while the organisation uses class teachers.
   */
  async sectionIdsTaughtBy(organizationId: string, sessionId: string, teacherId: string): Promise<Set<string>> {
    const settings = await this.settings.get(organizationId);
    const rows: { id: string }[] = await tenantScoped(this.sectionRepo)
      .forOrganization(organizationId)
      .createQueryBuilder('section')
      .select('section.id', 'id')
      .andWhere('section.session_id = :sessionId', { sessionId })
      .andWhere(
        `(EXISTS (
          SELECT 1 FROM offering_teachers teaching
          JOIN course_offerings teaching_offering ON teaching_offering.id = teaching.offering_id
          WHERE teaching.teacher_id = :teacherId AND teaching_offering.section_id = section.id
        )${settings.class_teacher_enabled ? ' OR section.class_teacher_id = :teacherId' : ''})`,
        { teacherId },
      )
      .getRawMany();
    return new Set(rows.map((row) => row.id));
  }

  /**
   * Sections of open sessions the teacher looks after (see sectionIdsTaughtBy), for class check-in
   * (ATT-11). No access check; the attendance module checks.
   */
  async sectionIdsTaughtInOpenSessions(organizationId: string, teacherId: string): Promise<Set<string>> {
    const settings = await this.settings.get(organizationId);
    const rows: { id: string }[] = await tenantScoped(this.sectionRepo)
      .forOrganization(organizationId)
      .createQueryBuilder('section')
      .select('section.id', 'id')
      .andWhere(openSessionCondition('section'))
      .andWhere(
        `(EXISTS (
          SELECT 1 FROM offering_teachers teaching
          JOIN course_offerings teaching_offering ON teaching_offering.id = teaching.offering_id
          WHERE teaching.teacher_id = :teacherId AND teaching_offering.section_id = section.id
        )${settings.class_teacher_enabled ? ' OR section.class_teacher_id = :teacherId' : ''})`,
        { teacherId },
      )
      .getRawMany();
    return new Set(rows.map((row) => row.id));
  }

  /**
   * The student's ACTIVE enrolments in open sessions of the organisation (the one "in the class"
   * rule, enrolment-queries), with the day the enrolment started, for class check-in (ATT-04, ATT-18).
   */
  async activeSectionsOfStudent(organizationId: string, studentId: string): Promise<{ section_id: string; since: Date }[]> {
    const active = activeEnrolmentCondition('e');
    const rows = await tenantScoped(this.enrolmentRepo)
      .forOrganization(organizationId)
      .createQueryBuilder('e')
      .andWhere('e.student_id = :studentId', { studentId })
      .andWhere(active.sql, active.params)
      .getMany();
    return rows.map((row) => ({ section_id: row.section_id, since: row.joined_at ?? row.created_at }));
  }

  /**
   * The sections of these students' ACTIVE enrolments in open sessions, by student id (leave
   * requests, P3-06: who approves and which class to name). No access check.
   */
  async activeSectionsOfStudents(organizationId: string, studentIds: string[]): Promise<Map<string, string[]>> {
    const result = new Map<string, string[]>(studentIds.map((id) => [id, []]));
    if (studentIds.length === 0) return result;
    const active = activeEnrolmentCondition('e');
    const rows = await tenantScoped(this.enrolmentRepo)
      .forOrganization(organizationId)
      .createQueryBuilder('e')
      .andWhere('e.student_id IN (:...studentIds)', { studentIds })
      .andWhere(active.sql, active.params)
      .getMany();
    for (const row of rows) if (row.student_id) result.get(row.student_id)?.push(row.section_id);
    return result;
  }

  /**
   * ACTIVE students in open sessions whose name matches `search`, with one of their sections, in
   * `sectionIds` (or every section when null), at most `limit` (leave for a student, P3-06). No access check.
   */
  async searchActiveStudents(
    organizationId: string,
    sectionIds: string[] | null,
    search: string,
    limit: number,
  ): Promise<{ student_id: string; full_name: string; section_id: string }[]> {
    if (sectionIds && sectionIds.length === 0) return [];
    const active = activeEnrolmentCondition('e');
    const query = tenantScoped(this.enrolmentRepo)
      .forOrganization(organizationId)
      .createQueryBuilder('e')
      .innerJoinAndSelect('e.student', 'student')
      .andWhere(active.sql, active.params)
      .orderBy('lower(student.full_name)', 'ASC')
      .addOrderBy('e.id', 'ASC')
      // limit, not take: take pages by entity and cannot order by an expression. Many-to-one joins only.
      .limit(limit * 3);
    if (sectionIds) query.andWhere('e.section_id IN (:...sectionIds)', { sectionIds });
    const term = search.trim().toLowerCase();
    if (term) query.andWhere('lower(student.full_name) LIKE :term', { term: `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%` });
    const result: { student_id: string; full_name: string; section_id: string }[] = [];
    const seen = new Set<string>();
    for (const row of await query.getMany()) {
      if (!row.student || seen.has(row.student.id)) continue;
      seen.add(row.student.id);
      result.push({ student_id: row.student.id, full_name: row.student.full_name, section_id: row.section_id });
      if (result.length >= limit) break;
    }
    return result;
  }

  /**
   * ACTIVE students of these sections with their name, roll number and the day they joined, by
   * section id, ordered by roll number then name (the attendance roster, ATT-07).
   */
  async activeStudentsOfSections(
    organizationId: string,
    sectionIds: string[],
  ): Promise<Map<string, { student_id: string; full_name: string; roll_no: string | null; since: Date }[]>> {
    const result = new Map<string, { student_id: string; full_name: string; roll_no: string | null; since: Date }[]>(sectionIds.map((id) => [id, []]));
    if (sectionIds.length === 0) return result;
    const rows = await tenantScoped(this.enrolmentRepo)
      .forOrganization(organizationId)
      .createQueryBuilder('e')
      .innerJoinAndSelect('e.student', 'student')
      .andWhere('e.section_id IN (:...sectionIds)', { sectionIds })
      .andWhere('e.status = :active', { active: EnrolmentStatusEnum.ACTIVE })
      .orderBy('e.roll_no', 'ASC', 'NULLS LAST')
      .addOrderBy('lower(student.full_name)', 'ASC')
      .getMany();
    for (const row of rows) {
      if (!row.student) continue;
      result.get(row.section_id)?.push({ student_id: row.student.id, full_name: row.student.full_name, roll_no: row.roll_no, since: row.joined_at ?? row.created_at });
    }
    return result;
  }

  /**
   * Who follows up on a section's students (ATT-14), by section id: its class teacher while the
   * organisation uses class teachers, otherwise the teachers of its subject classes. Empty when
   * neither is set. No access check; the attendance module calls it from its jobs.
   */
  async followUpTeachers(organizationId: string, sectionIds: string[]): Promise<Map<string, string[]>> {
    const result = new Map<string, string[]>(sectionIds.map((id) => [id, []]));
    if (sectionIds.length === 0) return result;
    const settings = await this.settings.get(organizationId);
    const sections = await tenantScoped(this.sectionRepo).forOrganization(organizationId).find({ where: { id: In(sectionIds) } });
    const needTeachers: string[] = [];
    for (const section of sections) {
      if (settings.class_teacher_enabled && section.class_teacher_id) result.set(section.id, [section.class_teacher_id]);
      else needTeachers.push(section.id);
    }
    if (needTeachers.length === 0) return result;
    const rows: { section_id: string; teacher_id: string }[] = await this.offeringTeacherRepo.manager.query(
      `SELECT DISTINCT o.section_id, t.teacher_id
         FROM offering_teachers t JOIN course_offerings o ON o.id = t.offering_id
        WHERE o.organization_id = $1 AND o.section_id = ANY($2)`,
      [organizationId, needTeachers],
    );
    for (const row of rows) result.get(row.section_id)?.push(row.teacher_id);
    return result;
  }

  /** Sections of the organisation with their class and session, by id (unknown ids are left out). */
  /** Sections of the organisation's open (ACTIVE) sessions, with class and session, by class then name (fees, 5 Dec 2026). */
  async openSectionsWithClasses(organizationId: string): Promise<SectionEntity[]> {
    return tenantScoped(this.sectionRepo)
      .forOrganization(organizationId)
      .createQueryBuilder('section')
      .innerJoinAndSelect('section.class', 'class')
      .innerJoinAndSelect('section.session', 'session')
      .andWhere('session.status = :active', { active: AcademicSessionStatusEnum.ACTIVE })
      .orderBy('class.class_name', 'ASC')
      .addOrderBy('section.name', 'ASC')
      .getMany();
  }

  async findSectionsWithClasses(organizationId: string, ids: string[]): Promise<SectionEntity[]> {
    if (ids.length === 0) return [];
    return tenantScoped(this.sectionRepo)
      .forOrganization(organizationId)
      .find({ where: { id: In(ids) }, relations: ['class', 'session'] });
  }

  /** Moves a section to a branch (ATT-15); null = the main branch. The attendance module checks the branch. */
  async setBranch(section: SectionEntity, branchId: string | null, actorId: string, manager?: EntityManager): Promise<void> {
    await (manager ?? this.sectionRepo.manager).getRepository(SectionEntity).update(
      { id: section.id, organization_id: section.organization_id },
      { branch_id: branchId, updated_by: actorId, updated_at: new Date() },
    );
    section.branch_id = branchId;
  }

  /**
   * How many sections of open sessions meet at each branch (ATT-15), keyed by branch id; sections
   * without a branch (the default branch) are counted under `null`. No access check; callers check.
   */
  async countOpenSectionsByBranch(organizationId: string): Promise<Map<string | null, number>> {
    const rows: { branch_id: string | null; count: number }[] = await tenantScoped(this.sectionRepo)
      .forOrganization(organizationId)
      .createQueryBuilder('section')
      .andWhere(openSessionCondition('section'))
      .select('section.branch_id', 'branch_id')
      .addSelect('count(*)::int', 'count')
      .groupBy('section.branch_id')
      .getRawMany();
    return new Map(rows.map((row) => [row.branch_id, row.count]));
  }

  async findSection(id: string): Promise<SectionEntity> {
    const section = await tenantScoped(this.sectionRepo).findOne({ where: { id }, relations: ['class_teacher'] });
    if (!section) throw new NotFoundException('Section not found');
    return section;
  }

  async getSection(id: string): Promise<SectionView> {
    const [view] = await this.toSectionViews([await this.findSection(id)]);
    return view;
  }

  /** A new section gets a subject class for each of the class's subjects. */
  /**
   * Gives a new class's empty section to an IELTS course (P12-04): moves it into the course's own
   * session, at the course's branch, with its seat limit. Only while nobody is enrolled.
   */
  async prepareCourseSection(
    sectionId: string,
    course: { session_id: string; branch_id: string | null; seat_limit: number | null; name: string },
    actor: Actor,
    manager?: EntityManager,
  ): Promise<void> {
    const em = manager ?? this.dataSource.manager;
    const enrolled = await em.getRepository(EnrolmentEntity).count({ where: { section_id: sectionId } });
    if (enrolled > 0) throw new ConflictException('Students are already in this section');
    await em.getRepository(SectionEntity).update(
      { id: sectionId },
      { session_id: course.session_id, branch_id: course.branch_id, seat_limit: course.seat_limit, name: course.name.slice(0, 60), updated_by: actor.id, updated_at: new Date() },
    );
  }

  /** Moves an IELTS course's section to another branch (P12-04). */
  async prepareCourseBranch(sectionId: string, branchId: string, actor: Actor): Promise<void> {
    await this.sectionRepo.update({ id: sectionId }, { branch_id: branchId, updated_by: actor.id, updated_at: new Date() });
  }

  /** A section's seat limit (P12-04); null = no limit. Seats already taken stay. */
  async setSeatLimit(sectionId: string, seatLimit: number | null, actor: Actor): Promise<void> {
    await this.sectionRepo.update({ id: sectionId }, { seat_limit: seatLimit, updated_by: actor.id, updated_at: new Date() });
  }

  async createSection(classId: string, dto: CreateSectionDto, actor: Actor): Promise<SectionView> {
    const classEntity = await this.findClass(classId);
    const organizationId = classEntity.organization_id as string;
    const session = await this.resolveSession(organizationId, dto.session_id);
    this.sessions.assertSessionOpen(session);
    if (dto.class_teacher_id) await this.assertClassTeacher(organizationId, dto.class_teacher_id);
    await this.assertNameFree(classId, session.id, dto.name);

    const sectionId = await this.dataSource.transaction(async (manager) => {
      const section = await manager.getRepository(SectionEntity).save(
        manager.getRepository(SectionEntity).create({
          organization_id: organizationId,
          class_id: classId,
          session_id: session.id,
          name: dto.name.trim(),
          shift: dto.shift ?? null,
          room: dto.room?.trim() || null,
          class_teacher_id: dto.class_teacher_id ?? null,
          created_by: actor.id,
          created_user_name: actor.full_name ?? undefined,
          created_at: new Date(),
        }),
      );
      const subjects = await manager.getRepository(ClassSubjectEntity).find({ where: { class_id: classId } });
      if (subjects.length > 0) {
        await manager.getRepository(CourseOfferingEntity).save(
          subjects.map((cs) =>
            manager.getRepository(CourseOfferingEntity).create({
              organization_id: organizationId,
              session_id: session.id,
              section_id: section.id,
              subject_id: cs.subject_id,
              created_by: actor.id,
              created_user_name: actor.full_name ?? undefined,
              created_at: new Date(),
            }),
          ),
        );
      }
      return section.id;
    });
    return this.getSection(sectionId);
  }

  async updateSection(id: string, dto: UpdateSectionDto, actor: Actor): Promise<SectionView> {
    const section = await this.findSection(id);
    this.sessions.assertSessionOpen(await this.sessions.findOne(section.session_id));
    const patch: Partial<SectionEntity> = { updated_by: actor.id, updated_at: new Date() };
    if (actor.full_name) patch.updated_user_name = actor.full_name;
    if (dto.name !== undefined && dto.name.trim() !== section.name) {
      await this.assertNameFree(section.class_id, section.session_id, dto.name);
      patch.name = dto.name.trim();
    }
    if (dto.shift !== undefined) patch.shift = dto.shift;
    if (dto.room !== undefined) patch.room = dto.room?.trim() || null;
    if (dto.class_teacher_id !== undefined) {
      if (dto.class_teacher_id) await this.assertClassTeacher(section.organization_id, dto.class_teacher_id);
      patch.class_teacher_id = dto.class_teacher_id;
    }
    await this.sectionRepo.update({ id }, patch);
    return this.getSection(id);
  }

  /** A class keeps at least one section per session, and a section with students stays. */
  async removeSection(id: string): Promise<void> {
    const section = await this.findSection(id);
    this.sessions.assertSessionOpen(await this.sessions.findOne(section.session_id));
    const siblings = await tenantScoped(this.sectionRepo).count({ where: { class_id: section.class_id, session_id: section.session_id } });
    if (siblings <= 1) throw new BadRequestException('A class must have at least one section');
    const students = await tenantScoped(this.enrolmentRepo).count({ where: { section_id: id } });
    if (students > 0) throw new BadRequestException('Move or remove the students of this section first');
    await this.sectionRepo.delete({ id });
  }

  async listEnrolments(sectionId: string): Promise<EnrolmentView[]> {
    await this.findSection(sectionId);
    const rows = await tenantScoped(this.enrolmentRepo).find({
      where: { section_id: sectionId },
      relations: ['student'],
      order: { roll_no: 'ASC', created_at: 'ASC' },
    });
    return rows.map((row) => ({
      id: row.id,
      student: row.student
        ? { id: row.student.id, full_name: row.student.full_name, email: row.student.email ?? null, phone: row.student.phone ?? null }
        : null,
      roll_no: row.roll_no,
      status: row.status,
      invited_phone: row.invited_phone,
      invited_email: row.invited_email,
      invited_name: row.invited_name,
      joined_at: row.joined_at,
    }));
  }

  // ----------------------------------------------------------- subject classes

  async listOfferings(sectionId: string): Promise<OfferingView[]> {
    await this.findSection(sectionId);
    const offerings = await tenantScoped(this.offeringRepo).find({ where: { section_id: sectionId }, relations: ['subject'] });
    return this.toOfferingViews(offerings);
  }

  /** Every subject class of the organisation in a session (default session if none given), with teachers. */
  async listOfferingsForSession(sessionId?: string): Promise<OfferingView[]> {
    const organizationId = tenantScoped(this.offeringRepo).currentOrganizationId;
    const session = await this.resolveSession(organizationId, sessionId);
    const offerings = await tenantScoped(this.offeringRepo).find({ where: { session_id: session.id }, relations: ['subject'] });
    return this.toOfferingViews(offerings);
  }

  async findOffering(id: string): Promise<CourseOfferingEntity> {
    const offering = await tenantScoped(this.offeringRepo).findOne({ where: { id }, relations: ['subject'] });
    if (!offering) throw new NotFoundException('Subject class not found');
    return offering;
  }

  /**
   * Subject classes of an organisation by id, with their section (and class), session and subject,
   * and each one's teachers; for other modules and jobs, which pass the organisation (homework,
   * HW-01). Unknown ids are left out. No access check: the caller checks.
   */
  async offeringsWithTeachers(
    organizationId: string,
    ids: string[],
  ): Promise<{ offering: CourseOfferingEntity; teacherIds: string[] }[]> {
    if (ids.length === 0) return [];
    const offerings = await tenantScoped(this.offeringRepo)
      .forOrganization(organizationId)
      .find({ where: { id: In([...new Set(ids)]) }, relations: ['subject', 'section', 'section.class', 'session'] });
    const teachers = offerings.length
      ? await this.offeringTeacherRepo.find({ where: { organization_id: organizationId, offering_id: In(offerings.map((o) => o.id)) } })
      : [];
    return offerings.map((offering) => ({
      offering,
      teacherIds: teachers.filter((t) => t.offering_id === offering.id).map((t) => t.teacher_id),
    }));
  }

  /**
   * Everyone who is or was in a section for its session (ACTIVE, or PROMOTED at its end), in roll
   * order then name: a section's results, P7-03, including earlier sessions. No access check.
   */
  async sectionResultsRoster(organizationId: string, sectionId: string): Promise<{ student_id: string; full_name: string; roll_no: string | null }[]> {
    const rows = await tenantScoped(this.enrolmentRepo)
      .forOrganization(organizationId)
      .createQueryBuilder('e')
      .innerJoinAndSelect('e.student', 'student')
      .andWhere('e.section_id = :sectionId', { sectionId })
      .andWhere('e.status IN (:...statuses)', { statuses: [EnrolmentStatusEnum.ACTIVE, EnrolmentStatusEnum.PROMOTED] })
      .orderBy('e.roll_no', 'ASC', 'NULLS LAST')
      .addOrderBy('lower(student.full_name)', 'ASC')
      .getMany();
    return rows.filter((row) => row.student).map((row) => ({ student_id: row.student!.id, full_name: row.student!.full_name, roll_no: row.roll_no }));
  }

  /**
   * A student's sections in every session (ACTIVE, or PROMOTED at the session's end), newest
   * session first: the history on their performance page (PRF-05). No access check.
   */
  async sectionsOfStudent(organizationId: string, studentId: string): Promise<SectionEntity[]> {
    const rows = await tenantScoped(this.enrolmentRepo)
      .forOrganization(organizationId)
      .createQueryBuilder('e')
      .innerJoinAndSelect('e.section', 'section')
      .innerJoinAndSelect('section.class', 'class')
      .innerJoinAndSelect('section.session', 'session')
      .andWhere('e.student_id = :studentId', { studentId })
      .andWhere('e.status IN (:...statuses)', { statuses: [EnrolmentStatusEnum.ACTIVE, EnrolmentStatusEnum.PROMOTED] })
      .orderBy('session.start_date', 'DESC')
      .getMany();
    return rows.map((row) => row.section!).filter(Boolean);
  }

  /**
   * A section's subject classes with their subject, by subject name (the scores, P7-02). No access
   * check: the caller checks.
   */
  async offeringsOfSection(organizationId: string, sectionId: string): Promise<{ id: string; subject: { id: string; name: string } }[]> {
    const offerings = await tenantScoped(this.offeringRepo)
      .forOrganization(organizationId)
      .find({ where: { section_id: sectionId }, relations: ['subject'] });
    return offerings
      .map((offering) => ({ id: offering.id, subject: { id: offering.subject_id, name: offering.subject?.name ?? '' } }))
      .sort((a, b) => a.subject.name.localeCompare(b.subject.name, 'en', { numeric: true, sensitivity: 'base' }));
  }

  /** Every subject class of the organisation in sessions that are not closed. */
  async openOfferingIds(organizationId: string): Promise<string[]> {
    const rows: { id: string }[] = await this.offeringRepo.manager.query(
      `SELECT o.id FROM course_offerings o
         JOIN academic_sessions s ON s.id = o.session_id AND s.status = $2
        WHERE o.organization_id = $1`,
      [organizationId, AcademicSessionStatusEnum.ACTIVE],
    );
    return rows.map((row) => row.id);
  }

  /** The subject classes a teacher teaches (offering_teachers), in sessions that are not closed. */
  async offeringIdsTaughtBy(organizationId: string, teacherId: string): Promise<string[]> {
    const rows: { id: string }[] = await this.offeringTeacherRepo.manager.query(
      `SELECT o.id FROM offering_teachers t
         JOIN course_offerings o ON o.id = t.offering_id
         JOIN academic_sessions s ON s.id = o.session_id AND s.status = $3
        WHERE t.organization_id = $1 AND t.teacher_id = $2`,
      [organizationId, teacherId, AcademicSessionStatusEnum.ACTIVE],
    );
    return rows.map((row) => row.id);
  }

  /**
   * Sections of open sessions where the teacher is the class teacher, while the organisation uses
   * class teachers. A class teacher sees every subject of these sections, read-only; changes stay
   * with each subject's teachers.
   */
  async classTeacherSectionIds(organizationId: string, teacherId: string): Promise<string[]> {
    const settings = await this.settings.get(organizationId);
    if (!settings.class_teacher_enabled) return [];
    const rows: { id: string }[] = await this.offeringTeacherRepo.manager.query(
      `SELECT sec.id FROM sections sec
         JOIN academic_sessions s ON s.id = sec.session_id AND s.status = $3
        WHERE sec.organization_id = $1 AND sec.class_teacher_id = $2`,
      [organizationId, teacherId, AcademicSessionStatusEnum.ACTIVE],
    );
    return rows.map((row) => row.id);
  }

  /**
   * The sections a teacher is class teacher of, in sessions that are not closed, with their class,
   * session and subject classes: which online tests they may read (class-teacher visibility).
   * Empty when the organisation does not use class teachers.
   */
  async classTeacherSections(organizationId: string, teacherId: string): Promise<ClassTeacherSection[]> {
    const settings = await this.settings.get(organizationId);
    if (!settings.class_teacher_enabled) return [];
    const rows: ClassTeacherSection[] = await this.offeringTeacherRepo.manager.query(
      `SELECT sec.id, sec.class_id, sec.session_id,
              COALESCE(array_agg(o.id) FILTER (WHERE o.id IS NOT NULL), '{}') AS offering_ids
         FROM sections sec
         JOIN academic_sessions s ON s.id = sec.session_id AND s.status = $3
         LEFT JOIN course_offerings o ON o.section_id = sec.id
        WHERE sec.organization_id = $1 AND sec.class_teacher_id = $2
        GROUP BY sec.id`,
      [organizationId, teacherId, AcademicSessionStatusEnum.ACTIVE],
    );
    return rows;
  }

  /** Students in these sections, now or promoted out of them (as for a test's audience). */
  async studentIdsOfSections(organizationId: string, sectionIds: string[]): Promise<Set<string>> {
    if (sectionIds.length === 0) return new Set();
    const rows: { student_id: string }[] = await this.offeringTeacherRepo.manager.query(
      `SELECT DISTINCT e.student_id FROM enrolments e
        WHERE e.organization_id = $1 AND e.section_id = ANY($2) AND e.student_id IS NOT NULL AND e.status = ANY($3)`,
      [organizationId, sectionIds, [EnrolmentStatusEnum.ACTIVE, EnrolmentStatusEnum.PROMOTED]],
    );
    return new Set(rows.map((row) => row.student_id));
  }

  /**
   * The subject classes a teacher may see, in sessions that are not closed: those they teach, and
   * every subject class of the sections where they are the class teacher. Changes still need
   * offeringIdsTaughtBy.
   */
  async offeringIdsVisibleTo(organizationId: string, teacherId: string): Promise<string[]> {
    const [taught, classTeacherOf] = await Promise.all([
      this.offeringIdsTaughtBy(organizationId, teacherId),
      this.classTeacherSectionIds(organizationId, teacherId),
    ]);
    if (classTeacherOf.length === 0) return taught;
    const rows: { id: string }[] = await this.offeringTeacherRepo.manager.query(
      `SELECT o.id FROM course_offerings o WHERE o.organization_id = $1 AND o.section_id = ANY($2)`,
      [organizationId, classTeacherOf],
    );
    return [...new Set([...taught, ...rows.map((row) => row.id)])];
  }

  /** The subjects a teacher teaches in one section (offering_teachers), whatever the session. */
  async subjectIdsTaughtInSection(organizationId: string, sectionId: string, teacherId: string): Promise<Set<string>> {
    const rows: { subject_id: string }[] = await this.offeringTeacherRepo.manager.query(
      `SELECT o.subject_id FROM offering_teachers t
         JOIN course_offerings o ON o.id = t.offering_id
        WHERE t.organization_id = $1 AND o.section_id = $2 AND t.teacher_id = $3`,
      [organizationId, sectionId, teacherId],
    );
    return new Set(rows.map((row) => row.subject_id));
  }

  async getOffering(id: string): Promise<OfferingView> {
    const [view] = await this.toOfferingViews([await this.findOffering(id)]);
    return view;
  }

  async createOffering(sectionId: string, dto: CreateOfferingDto, actor: Actor): Promise<OfferingView> {
    const section = await this.findSection(sectionId);
    this.sessions.assertSessionOpen(await this.sessions.findOne(section.session_id));
    const subject = await this.subjectRepo.findOne({ where: { id: dto.subject_id } });
    if (!subject || (subject.organization_id && subject.organization_id !== section.organization_id)) {
      throw new NotFoundException('Subject not found');
    }
    const exists = await tenantScoped(this.offeringRepo).count({ where: { section_id: sectionId, subject_id: dto.subject_id, term_id: IsNull() } });
    if (exists > 0) throw new ConflictException('This subject is already taught in this section');
    const saved = await this.offeringRepo.save(
      this.offeringRepo.create({
        organization_id: section.organization_id,
        session_id: section.session_id,
        section_id: sectionId,
        subject_id: dto.subject_id,
        enrolment_mode: dto.enrolment_mode ?? OfferingEnrolmentModeEnum.WHOLE_SECTION,
        is_optional: dto.is_optional ?? dto.enrolment_mode === OfferingEnrolmentModeEnum.SELECTED,
        created_by: actor.id,
        created_user_name: actor.full_name ?? undefined,
        created_at: new Date(),
      }),
    );
    return this.getOffering(saved.id);
  }

  async updateOffering(id: string, dto: UpdateOfferingDto, actor: Actor): Promise<OfferingView> {
    const offering = await this.findOffering(id);
    this.sessions.assertSessionOpen(await this.sessions.findOne(offering.session_id));
    await this.offeringRepo.update(
      { id },
      {
        enrolment_mode: dto.enrolment_mode ?? offering.enrolment_mode,
        is_optional: dto.is_optional ?? offering.is_optional,
        updated_by: actor.id,
        updated_at: new Date(),
      },
    );
    return this.getOffering(id);
  }

  async removeOffering(id: string): Promise<void> {
    const offering = await this.findOffering(id);
    this.sessions.assertSessionOpen(await this.sessions.findOne(offering.session_id));
    await this.offeringRepo.delete({ id });
  }

  /** Replaces the teachers of a subject class. All of them are equal teachers of that subject. */
  async setTeachers(id: string, dto: SetOfferingTeachersDto, actor: Actor): Promise<OfferingView> {
    const offering = await this.findOffering(id);
    this.sessions.assertSessionOpen(await this.sessions.findOne(offering.session_id));
    const teacherIds = [...new Set(dto.teacher_ids)];
    for (const teacherId of teacherIds) {
      await this.assertTeachingMember(offering.organization_id, teacherId);
    }
    await this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(OfferingTeacherEntity);
      const current = await repo.find({ where: { offering_id: id } });
      const removed = current.filter((row) => !teacherIds.includes(row.teacher_id));
      if (removed.length > 0) await repo.delete({ id: In(removed.map((row) => row.id)) });
      const added = teacherIds.filter((teacherId) => !current.some((row) => row.teacher_id === teacherId));
      if (added.length > 0) {
        await repo.save(
          added.map((teacher_id) =>
            repo.create({
              organization_id: offering.organization_id,
              offering_id: id,
              teacher_id,
              created_by: actor.id,
              created_user_name: actor.full_name ?? undefined,
              created_at: new Date(),
            }),
          ),
        );
      }
    });
    return this.getOffering(id);
  }

  /** Picks the students of an optional subject (SELECTED); they must be active in the section. */
  async setStudents(id: string, dto: SetOfferingStudentsDto, actor: Actor): Promise<RosterStudent[]> {
    const offering = await this.findOffering(id);
    this.sessions.assertSessionOpen(await this.sessions.findOne(offering.session_id));
    if (offering.enrolment_mode !== OfferingEnrolmentModeEnum.SELECTED) {
      throw new BadRequestException('Switch this subject class to selected students first');
    }
    const studentIds = [...new Set(dto.student_ids)];
    if (studentIds.length > 0) {
      const active = await tenantScoped(this.enrolmentRepo).count({
        where: { section_id: offering.section_id, status: EnrolmentStatusEnum.ACTIVE, student_id: In(studentIds) },
      });
      if (active !== studentIds.length) {
        throw new BadRequestException('Every selected student must be an active student of this section');
      }
    }
    await this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(OfferingEnrolmentEntity);
      const current = await repo.find({ where: { offering_id: id } });
      const removed = current.filter((row) => !studentIds.includes(row.student_id));
      if (removed.length > 0) await repo.delete({ id: In(removed.map((row) => row.id)) });
      const reactivated = current.filter((row) => studentIds.includes(row.student_id) && row.status !== OfferingEnrolmentStatusEnum.ACTIVE);
      if (reactivated.length > 0) {
        await repo.update({ id: In(reactivated.map((row) => row.id)) }, { status: OfferingEnrolmentStatusEnum.ACTIVE });
      }
      const added = studentIds.filter((studentId) => !current.some((row) => row.student_id === studentId));
      if (added.length > 0) {
        await repo.save(
          added.map((student_id) =>
            repo.create({
              organization_id: offering.organization_id,
              offering_id: id,
              student_id,
              status: OfferingEnrolmentStatusEnum.ACTIVE,
              created_by: actor.id,
              created_user_name: actor.full_name ?? undefined,
              created_at: new Date(),
            }),
          ),
        );
      }
    });
    return this.roster.students(offering);
  }

  async rosterOf(id: string): Promise<RosterStudent[]> {
    return this.roster.students(await this.findOffering(id));
  }

  // ------------------------------------------------------------------ helpers

  private async findClass(classId: string): Promise<ClassEntity> {
    const classEntity = await tenantScoped(this.classRepo).findOne({ where: { id: classId } });
    if (!classEntity) throw new NotFoundException('Class not found');
    return classEntity;
  }

  private async resolveSession(organizationId: string, sessionId?: string): Promise<AcademicSessionEntity> {
    return sessionId ? this.sessions.findOne(sessionId) : this.sessions.ensureDefault(organizationId);
  }

  private async assertNameFree(classId: string, sessionId: string, name: string): Promise<void> {
    const taken = await tenantScoped(this.sectionRepo).count({ where: { class_id: classId, session_id: sessionId, name: name.trim() } });
    if (taken > 0) throw new ConflictException('This class already has a section with that name in this session');
  }

  /** The class teacher: used only when the organisation has class teachers switched on. */
  private async assertClassTeacher(organizationId: string, teacherId: string): Promise<void> {
    const settings = await this.settings.get(organizationId);
    if (!settings.class_teacher_enabled) {
      throw new BadRequestException('Class teachers are switched off for this organisation');
    }
    await this.assertTeachingMember(organizationId, teacherId);
  }

  private async assertTeachingMember(organizationId: string, teacherId: string): Promise<void> {
    const membership = await this.accessService.getMembership(organizationId, teacherId);
    if (!this.accessService.isAssignableTeachingRole(membership?.role)) {
      throw new BadRequestException('The teacher must be a teaching member of this organisation');
    }
  }

  private async toSectionViews(sections: SectionEntity[]): Promise<SectionView[]> {
    if (sections.length === 0) return [];
    const counts: Array<{ section_id: string; count: string }> = await this.enrolmentRepo
      .createQueryBuilder('e')
      .select('e.section_id', 'section_id')
      .addSelect('COUNT(*)', 'count')
      .where('e.section_id IN (:...ids) AND e.status = :active', { ids: sections.map((s) => s.id), active: EnrolmentStatusEnum.ACTIVE })
      .groupBy('e.section_id')
      .getRawMany();
    return sections.map((section) => ({
      id: section.id,
      class_id: section.class_id,
      session_id: section.session_id,
      name: section.name,
      shift: section.shift,
      room: section.room,
      class_teacher: person(section.class_teacher),
      student_count: Number(counts.find((c) => c.section_id === section.id)?.count ?? 0),
    }));
  }

  private async toOfferingViews(offerings: CourseOfferingEntity[]): Promise<OfferingView[]> {
    if (offerings.length === 0) return [];
    const teachers = await this.offeringTeacherRepo.find({
      where: { offering_id: In(offerings.map((o) => o.id)) },
      relations: ['teacher'],
      order: { created_at: 'ASC' },
    });
    return offerings
      .map((offering) => ({
        id: offering.id,
        section_id: offering.section_id,
        session_id: offering.session_id,
        term_id: offering.term_id,
        subject: { id: offering.subject.id, name: offering.subject.name, code: offering.subject.code },
        enrolment_mode: offering.enrolment_mode,
        is_optional: offering.is_optional,
        teachers: teachers
          .filter((row) => row.offering_id === offering.id)
          .map((row) => person(row.teacher))
          .filter((p): p is PersonView => p !== null),
      }))
      .sort((a, b) => a.subject.name.localeCompare(b.subject.name));
  }
}
