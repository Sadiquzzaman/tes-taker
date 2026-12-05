import sidebarList from "@/utils/sidebarList";

const orgMemberRoles: OrganizationMemberRole[] = [
  "OWNER",
  "ADMIN",
  "ASSISTANT",
  "TEACHER",
  "STUDENT",
  "BRANCH_MANAGER",
];

const isOrgMemberRole = (value: string | undefined): value is OrganizationMemberRole =>
  Boolean(value && orgMemberRoles.includes(value as OrganizationMemberRole));

/** Who is signed in and where they work: what decides their menu. */
export interface MenuContext {
  role: RoleUserType;
  sessionMode: SessionMode;
  memberRole?: OrganizationMemberRole;
  personalTeacher: boolean;
  workspaceType: WorkspaceType;
}

/** The menu context from the session cookies (`get` reads one cookie's value). */
export const menuContextFrom = (get: (name: string) => string | undefined): MenuContext => {
  const memberRole = get("member_role");
  return {
    role: get("role") as RoleUserType,
    sessionMode: (get("session_mode") || "individual") as SessionMode,
    memberRole: isOrgMemberRole(memberRole) ? memberRole : undefined,
    personalTeacher: get("personal_teacher") === "1",
    // IELTS workspaces (centres P10-01, solo trainers and their students P12-03) see IELTS pages and
    // not the school-only ones; no cookie = academic.
    workspaceType: get("workspace_type") === "IELTS" ? "IELTS" : "ACADEMIC",
  };
};

/** The menu sections the person sees, in order. */
export const visibleCategories = ({ role, sessionMode, memberRole }: MenuContext): SideBarList["category"][] => {
  if (sessionMode === "organization" && memberRole === "STUDENT") return ["Platform", "System"];
  if (sessionMode === "organization") return ["Organization", "System"];
  if (role === "ADMIN" || role === "SUPER_ADMIN") return ["Admin", "System"];
  return ["Platform", "System"];
};

/**
 * The menu items of one section for this person, before the plan's feature switches (those are
 * checked in the browser, see SidebarNav). The sidebar and the Help page use the same rule.
 */
export const visibleMenuItems = (context: MenuContext, category: SideBarList["category"]): SideBarList[] => {
  const { role, sessionMode, memberRole, personalTeacher, workspaceType } = context;
  return sidebarList.filter((element) => {
    if (element.category !== category || !element.role.includes(role)) {
      return false;
    }
    if (element.personalWorkspaceOnly && sessionMode !== "organization" && !personalTeacher) {
      return false;
    }
    if (element.workspaces && !element.workspaces.includes(workspaceType)) {
      return false;
    }
    if (element.memberRoles) {
      return Boolean(memberRole && element.memberRoles.includes(memberRole));
    }
    return true;
  });
};
