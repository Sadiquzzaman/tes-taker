import { ForbiddenException, Injectable } from '@nestjs/common';
import { ClassTeacherSection, SectionsService } from 'src/academics/sections.service';
import { JwtPayloadInterface } from 'src/auth/interfaces/jwt-payload.interface';
import { RolesEnum } from 'src/common/enums/roles.enum';
import { OrganizationMemberRoleEnum } from 'src/organizations/enums/organization-member-role.enum';
import { ExamEntity } from './entities/exam.entity';

type ExamReach = Pick<ExamEntity, 'id' | 'organization_id' | 'created_by' | 'class_id' | 'session_id' | 'offering_id'>;

/**
 * What a caller may see of an online test (class-teacher visibility, owner decision 17 Dec 2026):
 * the teacher who made it, and an organisation's owners and admins, everything; the class teacher
 * of a section the test reaches, the test and the results of that section's students only, read-only
 * (grading, publishing, editing and live monitoring stay with the teacher who made it).
 */
export interface ExamReadScope {
  view_only: boolean;
  /** The students whose results the caller sees; null = every student. */
  students: Set<string> | null;
}

@Injectable()
export class ExamReadAccessService {
  constructor(private readonly sections: SectionsService) {}

  /** The sections of the caller's organisation workspace where they are class teacher. */
  async classTeacherSections(jwtPayload: JwtPayloadInterface): Promise<ClassTeacherSection[]> {
    if (jwtPayload.session_mode !== 'organization' || !jwtPayload.organization_id) return [];
    return this.sections.classTeacherSections(jwtPayload.organization_id, jwtPayload.id);
  }

  /** The class-teacher sections a test reaches: its subject class's section, or its class's sections in its session. */
  sectionsReached(exam: Omit<ExamReach, 'id' | 'created_by'>, sections: ClassTeacherSection[]): string[] {
    return sections
      .filter((section) =>
        exam.offering_id
          ? section.offering_ids.includes(exam.offering_id)
          : exam.class_id === section.class_id && (!exam.session_id || exam.session_id === section.session_id),
      )
      .map((section) => section.id);
  }

  /** The teacher who made it, an admin account, or the organisation's owner or admin. */
  canManage(exam: Pick<ExamEntity, 'organization_id' | 'created_by'>, jwtPayload: JwtPayloadInterface): boolean {
    if (jwtPayload.role !== RolesEnum.TEACHER) return true;
    if (exam.created_by === jwtPayload.id) return true;
    return (
      jwtPayload.session_mode === 'organization' &&
      Boolean(exam.organization_id) &&
      jwtPayload.organization_id === exam.organization_id &&
      (jwtPayload.member_role === OrganizationMemberRoleEnum.OWNER || jwtPayload.member_role === OrganizationMemberRoleEnum.ADMIN)
    );
  }

  /** The caller's view of a test, or 403 when they may not see it. */
  async scope(exam: ExamReach, jwtPayload: JwtPayloadInterface): Promise<ExamReadScope> {
    if (this.canManage(exam, jwtPayload)) return { view_only: false, students: null };
    return this.classTeacherScope(exam, jwtPayload);
  }

  /** A class teacher's read-only view of a test that reaches their sections, or 403. */
  async classTeacherScope(exam: Omit<ExamReach, 'id' | 'created_by'>, jwtPayload: JwtPayloadInterface): Promise<ExamReadScope> {
    if (exam.organization_id && exam.organization_id === jwtPayload.organization_id) {
      const reached = this.sectionsReached(exam, await this.classTeacherSections(jwtPayload));
      if (reached.length) return { view_only: true, students: await this.studentsOfSections(exam, reached) };
    }
    throw new ForbiddenException('You do not have permission to view this exam');
  }

  /** The students of these sections, for a test's organisation. */
  studentsOfSections(exam: Pick<ExamEntity, 'organization_id'>, sectionIds: string[]): Promise<Set<string>> {
    return exam.organization_id ? this.sections.studentIdsOfSections(exam.organization_id, sectionIds) : Promise.resolve(new Set());
  }
}
