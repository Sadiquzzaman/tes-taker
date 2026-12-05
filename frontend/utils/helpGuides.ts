import type { MenuContext } from "@/utils/visibleMenu";

/** Who a Help guide is written for (issue #365). */
export type HelpAudience =
  | "student"
  | "teacher"
  | "school"
  | "branchManager"
  | "solo"
  | "ieltsStaff"
  | "ieltsStudent"
  | "platform";

/** One step: its text is `help.steps.<key>` (title and body); it links to `route`. */
export interface HelpStep {
  key: keyof (typeof import("@/messages/en.json"))["help"]["steps"];
  route: string;
}

/**
 * The guide for each audience, in the order a newcomer needs it. A step is shown only when its
 * page is in the person's own menu (role, workspace and plan), so Help never links to a page they
 * can't open.
 */
export const HELP_GUIDES: Record<HelpAudience, HelpStep[]> = {
  student: [
    { key: "today", route: "/today" },
    { key: "checkIn", route: "/my-attendance" },
    { key: "takeTest", route: "/tests" },
    { key: "handInHomework", route: "/homework" },
    { key: "results", route: "/performance" },
    { key: "askLeave", route: "/leave" },
    { key: "timetable", route: "/routine" },
    { key: "chat", route: "/chat" },
  ],
  teacher: [
    { key: "today", route: "/today" },
    { key: "takeAttendance", route: "/attendance" },
    { key: "createTest", route: "/tests" },
    { key: "setHomework", route: "/homework" },
    { key: "enterMarks", route: "/marks" },
    { key: "reportCards", route: "/report-cards" },
    { key: "approveLeave", route: "/leave" },
    { key: "resources", route: "/resources" },
  ],
  school: [
    { key: "overview", route: "/organization" },
    { key: "inviteStaff", route: "/organization/teachers" },
    { key: "addStudents", route: "/organization/students" },
    { key: "setUpClasses", route: "/organization/classes" },
    { key: "whoTeachesWhat", route: "/organization/assignments" },
    { key: "sessions", route: "/sessions" },
    { key: "attendanceSettings", route: "/attendance-settings" },
    { key: "fees", route: "/fees" },
    { key: "plan", route: "/billing" },
  ],
  branchManager: [
    { key: "today", route: "/today" },
    { key: "branchCourses", route: "/ielts/courses" },
  ],
  solo: [
    { key: "createClass", route: "/classes" },
    { key: "createTest", route: "/tests" },
    { key: "markAnswers", route: "/grading" },
    { key: "takeAttendance", route: "/attendance" },
    { key: "setHomework", route: "/homework" },
    { key: "fees", route: "/fees" },
    { key: "plan", route: "/billing" },
  ],
  ieltsStaff: [
    { key: "ieltsOverview", route: "/ielts/overview" },
    { key: "ieltsCourses", route: "/ielts/courses" },
    { key: "ieltsStudents", route: "/ielts/students" },
    { key: "ieltsTests", route: "/ielts/tests" },
    { key: "ieltsMarking", route: "/ielts/marking" },
    { key: "ieltsBandTables", route: "/ielts/band-tables" },
  ],
  ieltsStudent: [
    { key: "ieltsMyCourses", route: "/ielts/my-courses" },
    { key: "ieltsMyTests", route: "/ielts/my" },
    { key: "ieltsProgress", route: "/ielts/overview" },
    { key: "ieltsProfile", route: "/ielts/me" },
  ],
  platform: [
    { key: "approveOrganizations", route: "/admin/organizations" },
    { key: "teacherRequests", route: "/admin/teacher-requests" },
    { key: "plans", route: "/admin/plans" },
    { key: "users", route: "/admin/users" },
  ],
};

/**
 * Where to turn when something is missing: students ask their teacher or school, staff their owner
 * or admin, owners and solo teachers ask for it on More features; platform admins have no one above
 * them until support contact details exist.
 */
export type HelpAskWho = "school" | "admin" | "features" | "none";

/** The guide a person sees, from the same session details as their menu. */
export const helpAudience = ({ role, sessionMode, memberRole, personalTeacher, workspaceType }: MenuContext): HelpAudience => {
  const ielts = workspaceType === "IELTS";
  if (role === "ADMIN" || role === "SUPER_ADMIN") return "platform";
  if (role === "STUDENT" || memberRole === "STUDENT") return ielts ? "ieltsStudent" : "student";
  if (sessionMode === "organization") {
    if (memberRole === "BRANCH_MANAGER") return "branchManager";
    if (ielts) return "ieltsStaff";
    return memberRole === "OWNER" || memberRole === "ADMIN" || memberRole === "ASSISTANT" ? "school" : "teacher";
  }
  // A teacher in their own workspace: a solo trainer's IELTS pages, or their academic classes.
  if (personalTeacher) return ielts ? "ieltsStaff" : "solo";
  return "teacher";
};

/** Who to ask when something is missing. */
export const helpAskWho = (audience: HelpAudience, context: MenuContext): HelpAskWho => {
  if (audience === "student" || audience === "ieltsStudent") return "school";
  if (audience === "platform") return "none";
  if (context.sessionMode === "organization") return context.memberRole === "OWNER" || context.memberRole === "ADMIN" ? "features" : "admin";
  return context.personalTeacher ? "features" : "admin";
};
