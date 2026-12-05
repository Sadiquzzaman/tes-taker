import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "@/i18n/test-utils";
import { todayStatus } from "@/utils/attendance/status";
import RollCallPanel from "./RollCallPanel";

const post = vi.fn();
vi.mock("@/lib/axios", () => ({ default: { post: (...args: unknown[]) => post(...args) } }));

beforeEach(() => {
  vi.clearAllMocks();
  post.mockImplementation((_url: string, body: unknown) => Promise.resolve({ data: { payload: { ...DETAIL, roll_call_taken: true, body } } }));
});
afterEach(() => cleanup());

const student = (id: string, name: string, roll: string, status: CalendarStatus = "NOT_RECORDED"): ClassRosterRow => ({
  person: { id, full_name: name, roll_no: roll },
  role: "STUDENT",
  status,
  record: null,
  corrections: [],
  can_correct: true,
});

const DETAIL: ClassSessionDetail = {
  slot_id: "slot-8",
  date: "2026-11-07",
  section: { id: "s8", name: "A", class_name: "Class 8" },
  start_time: "16:00",
  end_time: "17:30",
  class_type: "IN_PERSON",
  mode: "ROLL_CALL",
  starts_at: "2026-11-07T10:00:00.000Z",
  late_after: "2026-11-07T10:10:00.000Z",
  ends_at: "2026-11-07T11:30:00.000Z",
  state: "OPEN",
  closed: null,
  teacher: { id: "t1", full_name: "Rina Akter" },
  counts: { students: 3, present: 0, late: 0, absent: 0, leave: 1, waiting: 2, flagged: 0 },
  cancelled: null,
  change: null,
  can_correct: true,
  can_take_roll_call: true,
  roll_call_taken: false,
  can_cancel: false,
  can_restore: false,
  can_change: false,
  students: [student("p-rahim", "Rahim", "1"), student("p-karim", "Karim", "2"), student("p-sumi", "Sumi", "3", "LEAVE")],
  teachers: [],
};

const render = (detail: ClassSessionDetail = DETAIL, locale: "en" | "bn" = "en") => {
  const onSaved = vi.fn();
  renderApp(<RollCallPanel baseUrl="https://api.example.test/api/v1" detail={detail} onSaved={onSaved} onError={vi.fn()} />, { locale });
  return { onSaved, panel: within(screen.getByRole("region", { name: /Roll call|রোল কল/ })) };
};
const sent = () => (post.mock.calls[0][1] as { marks: { student_id: string; status: string }[] }).marks;

describe("roll call (5 Dec 2026)", () => {
  it("starts with everyone present: tick who is absent and save; a student on leave is left out", async () => {
    const { panel, onSaved } = render();
    expect(panel.getByText("Roll not taken yet")).toBeTruthy();
    expect(panel.getByText("On approved leave (saved as Leave): Sumi")).toBeTruthy();
    expect(panel.queryByRole("checkbox", { name: /Sumi/ })).toBeNull();
    expect(panel.getByText("2 present, 0 absent")).toBeTruthy();

    fireEvent.click(panel.getByRole("checkbox", { name: /2\. Karim/ }));
    expect(panel.getByText("1 present, 1 absent")).toBeTruthy();
    fireEvent.click(panel.getByRole("button", { name: "Save roll call" }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post.mock.calls[0][0]).toBe("https://api.example.test/api/v1/attendance/sessions/slot-8/2026-11-07/roll-call");
    expect(sent()).toEqual([
      { student_id: "p-rahim", status: "PRESENT" },
      { student_id: "p-karim", status: "ABSENT" },
    ]);
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ roll_call_taken: true })));
  });

  it("or marks each student, and saves only when everyone is marked", async () => {
    const { panel } = render();
    fireEvent.click(panel.getByRole("radio", { name: "Mark each student" }));
    const save = panel.getByRole("button", { name: "Save roll call" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(panel.getByText("0 of 2 marked")).toBeTruthy();

    fireEvent.click(within(panel.getByRole("group", { name: "1. Rahim" })).getByRole("radio", { name: "Absent" }));
    expect(save.disabled).toBe(true);
    fireEvent.click(within(panel.getByRole("group", { name: "2. Karim" })).getByRole("radio", { name: "Present" }));
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(sent()).toEqual([
      { student_id: "p-rahim", status: "ABSENT" },
      { student_id: "p-karim", status: "PRESENT" },
    ]);
  });

  it("starts a change from the marks already taken", () => {
    const taken: ClassSessionDetail = {
      ...DETAIL,
      roll_call_taken: true,
      students: [
        { ...student("p-rahim", "Rahim", "1", "PRESENT"), record: { id: "r1", status: "PRESENT", checked_in_at: null, late_minutes: null, source: "ROLL_CALL", distance_m: null, accuracy_m: null, flag: null } },
        { ...student("p-karim", "Karim", "2", "ABSENT"), record: { id: "r2", status: "ABSENT", checked_in_at: null, late_minutes: null, source: "ROLL_CALL", distance_m: null, accuracy_m: null, flag: null } },
      ],
    };
    const { panel } = render(taken);
    expect(panel.getByText("Roll taken")).toBeTruthy();
    expect((panel.getByRole("checkbox", { name: /2\. Karim/ }) as HTMLInputElement).checked).toBe(true);
    expect(panel.getByRole("button", { name: "Save changes" })).toBeTruthy();
  });

  it("explains when the roll can't be called now, without a form", () => {
    const { panel } = render({ ...DETAIL, can_take_roll_call: false });
    expect(panel.getByText("The roll can be called from the start of the class until the end of that day.")).toBeTruthy();
    expect(panel.queryByRole("button")).toBeNull();
  });

  it("is in Bangla", () => {
    const { panel } = render(DETAIL, "bn");
    expect(panel.getByRole("heading", { name: "রোল কল" })).toBeTruthy();
    expect(panel.getByRole("radio", { name: "সবাই উপস্থিত: অনুপস্থিতদের টিক দিন" })).toBeTruthy();
  });

  it("shows a student's roll-call class as not recorded until the roll is taken", () => {
    expect(todayStatus({ record: null, blocked: "ROLL_CALL", state: "CLOSED", mode: "ROLL_CALL" } as unknown as MyClass)).toBe("NOT_RECORDED");
  });
});
