import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "@/i18n/test-utils";
import { HELP_GUIDES, helpAskWho, helpAudience } from "@/utils/helpGuides";
import { menuContextFrom, visibleCategories, visibleMenuItems, type MenuContext } from "@/utils/visibleMenu";
import HelpGuides from "./HelpGuides";

const ALL_FEATURES = ["attendance", "homework", "calendar", "performance", "chat", "resources", "ielts", "integrity"];
let features: Record<string, boolean> = {};
vi.mock("@/hooks/api/subscription/useEntitlements", () => ({ default: () => ({ entitlements: { features }, loading: false }) }));

beforeEach(() => {
  features = Object.fromEntries(ALL_FEATURES.map((key) => [key, true]));
});
afterEach(() => cleanup());

const context = (cookies: Record<string, string>): MenuContext => menuContextFrom((name) => cookies[name]);
const pagesFor = (ctx: MenuContext) =>
  visibleCategories(ctx)
    .flatMap((category) => visibleMenuItems(ctx, category))
    .map(({ route, feature }) => ({ route, feature }));

/** Renders Help as the page does for these session cookies. */
const renderHelp = (cookies: Record<string, string>, locale: "en" | "bn" = "en") => {
  const ctx = context(cookies);
  const audience = helpAudience(ctx);
  renderApp(<HelpGuides audience={audience} askWho={helpAskWho(audience, ctx)} pages={pagesFor(ctx)} />, { locale });
  return { ctx, audience };
};
const hrefs = () => screen.getAllByRole("link").map((link) => link.getAttribute("href"));

const ROLES: Record<string, Record<string, string>> = {
  student: { role: "STUDENT", session_mode: "organization", member_role: "STUDENT" },
  teacher: { role: "TEACHER", session_mode: "organization", member_role: "TEACHER" },
  staff: { role: "TEACHER", session_mode: "organization", member_role: "ASSISTANT" },
  owner: { role: "TEACHER", session_mode: "organization", member_role: "OWNER" },
  admin: { role: "TEACHER", session_mode: "organization", member_role: "ADMIN" },
  branchManager: { role: "TEACHER", session_mode: "organization", member_role: "BRANCH_MANAGER", workspace_type: "IELTS" },
  solo: { role: "TEACHER", personal_teacher: "1" },
  soloIelts: { role: "TEACHER", personal_teacher: "1", workspace_type: "IELTS" },
  ieltsOwner: { role: "TEACHER", session_mode: "organization", member_role: "OWNER", workspace_type: "IELTS" },
  ieltsTeacher: { role: "TEACHER", session_mode: "organization", member_role: "TEACHER", workspace_type: "IELTS" },
  ieltsStudent: { role: "STUDENT", session_mode: "organization", member_role: "STUDENT", workspace_type: "IELTS" },
  platform: { role: "SUPER_ADMIN" },
};

describe("Help page (issue #365)", () => {
  it("gives each role its own guide", () => {
    const audiences = Object.fromEntries(Object.entries(ROLES).map(([name, cookies]) => [name, helpAudience(context(cookies))]));
    expect(audiences).toEqual({
      student: "student",
      teacher: "teacher",
      staff: "school",
      owner: "school",
      admin: "school",
      branchManager: "branchManager",
      solo: "solo",
      soloIelts: "ieltsStaff",
      ieltsOwner: "ieltsStaff",
      ieltsTeacher: "ieltsStaff",
      ieltsStudent: "ieltsStudent",
      platform: "platform",
    });
  });

  it("links only to pages in the person's own menu, for every role", () => {
    for (const [name, cookies] of Object.entries(ROLES)) {
      const { ctx, audience } = renderHelp(cookies);
      const menu = new Set(pagesFor(ctx).map((page) => page.route));
      const links = hrefs();
      expect([name, links.filter((href) => !menu.has(href!))]).toEqual([name, []]);
      // Every role gets at least one step of its guide.
      expect([name, HELP_GUIDES[audience].some((step) => links.includes(step.route))]).toEqual([name, true]);
      cleanup();
    }
  });

  it("walks a student through their school day", () => {
    renderHelp(ROLES.student);
    expect(screen.getByRole("heading", { name: "Getting started as a student" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Take a test" }).getAttribute("href")).toBe("/tests");
    expect(screen.getByRole("link", { name: "Hand in homework" }).getAttribute("href")).toBe("/homework");
    expect(screen.getByRole("link", { name: "Account" }).getAttribute("href")).toBe("/account");
    expect(screen.getByText("Ask your teacher or your school's office.")).toBeTruthy();
    // Teachers' pages are not in a student's guide.
    expect(screen.queryByRole("link", { name: "Take attendance" })).toBeNull();
  });

  it("shows an owner the setup steps, and More features for anything missing", () => {
    renderHelp(ROLES.owner);
    expect(screen.getByRole("heading", { name: "Running your school" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Invite teachers and staff" }).getAttribute("href")).toBe("/organization/teachers");
    expect(screen.getByRole("link", { name: "Set up attendance" }).getAttribute("href")).toBe("/attendance-settings");
    expect(screen.getByRole("link", { name: "More features" }).getAttribute("href")).toBe("/features");
  });

  it("leaves out the steps a staff member's menu doesn't have, and sends them to their owner or admin", () => {
    renderHelp(ROLES.staff);
    // Staff (assistants) don't set up sessions, attendance or the plan.
    expect(screen.queryByRole("link", { name: "Set the school year" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Check your plan" })).toBeNull();
    expect(screen.getByRole("link", { name: "Add students" })).toBeTruthy();
    expect(screen.getByText(/Ask your organisation's owner or admin/)).toBeTruthy();
  });

  it("leaves out a step while the plan's feature is off", () => {
    features = { ...features, homework: false };
    renderHelp(ROLES.student);
    expect(screen.queryByRole("link", { name: "Hand in homework" })).toBeNull();
    expect(screen.getByRole("link", { name: "Take a test" })).toBeTruthy();
  });

  it("shows a branch manager only Today and their branch's courses", () => {
    renderHelp(ROLES.branchManager);
    const guide = screen.getAllByRole("listitem").map((item) => item.querySelector("a")?.getAttribute("href"));
    expect(guide).toEqual(["/today", "/ielts/courses"]);
  });

  it("guides IELTS students and staff through the IELTS pages", () => {
    renderHelp(ROLES.ieltsStudent);
    expect(screen.getByRole("link", { name: "Take your tests" }).getAttribute("href")).toBe("/ielts/my");
    expect(screen.queryByRole("link", { name: "Take a test" })).toBeNull();
    cleanup();
    renderHelp(ROLES.soloIelts);
    expect(screen.getByRole("link", { name: "Build and open tests" }).getAttribute("href")).toBe("/ielts/tests");
  });

  it("is in Bangla, with Bangla step numbers", () => {
    renderHelp(ROLES.student, "bn");
    expect(screen.getByRole("heading", { name: "শিক্ষার্থী হিসেবে শুরু করুন" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "পরীক্ষা দিন" })).toBeTruthy();
    expect(screen.getByText("১")).toBeTruthy();
  });
});
