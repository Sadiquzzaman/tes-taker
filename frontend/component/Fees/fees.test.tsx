import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "@/i18n/test-utils";
import FeesPage from "./FeesPage";

const get = vi.fn();
const post = vi.fn();
const put = vi.fn();
const del = vi.fn();
vi.mock("@/lib/axios", () => ({
  default: {
    get: (...args: unknown[]) => get(...args),
    post: (...args: unknown[]) => post(...args),
    put: (...args: unknown[]) => put(...args),
    delete: (...args: unknown[]) => del(...args),
  },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => "/fees" }));

const SECTION: FeeSection = { id: "s6", name: "A", class_name: "Class 6" };
const PLAN: FeePlan = { monthly_amount: 1500, due_day: 10, start_month: "2026-12" };
const row = (id: string, name: string, roll: string, extra: Partial<FeeSheetRow> = {}): FeeSheetRow => ({
  student: { id, full_name: name, roll_no: roll },
  due_id: `due-${id}`,
  amount: 1500,
  discount: 0,
  net: 1500,
  paid: 0,
  outstanding: 1500,
  status: "UNPAID",
  overdue: false,
  last_paid_on: null,
  adjustment: null,
  payments: [],
  ...extra,
});
const SHEET: FeeSheet = {
  section: SECTION,
  month: "2026-12",
  this_month: "2026-12",
  plan: PLAN,
  due_date: "2026-12-10",
  rows: [
    row("rahim", "Rahim", "1", { paid: 1500, outstanding: 0, status: "PAID", payments: [{ id: "p1", amount: 1500, method: "BKASH", paid_on: "2026-12-02", reference: "TX1", note: null, created_at: "2026-12-02T05:00:00Z", voided: null }] }),
    row("karim", "Karim", "2", { overdue: true }),
    row("sumi", "Sumi", "3", { discount: 1500, net: 0, outstanding: 0, status: "WAIVED", adjustment: { kind: "WAIVER", value: null, reason: "Scholarship" } }),
  ],
  totals: { students: 3, expected: 3000, collected: 1500, outstanding: 1500, paid: 1, partial: 0, unpaid: 1, waived: 1, overdue: 1 },
};
const OVERVIEW: FeesOverview = { month: "2026-12", this_month: "2026-12", sections: [{ section: SECTION, plan: PLAN, totals: SHEET.totals }], totals: SHEET.totals };

const serve = (sheet: FeeSheet = SHEET, overview: FeesOverview = OVERVIEW) =>
  get.mockImplementation((url: string) => Promise.resolve({ data: { payload: url.endsWith("/fees") ? overview : sheet } }));

beforeEach(() => {
  vi.clearAllMocks();
  post.mockImplementation((url: string, body: { amount?: number }) =>
    Promise.resolve({ data: { payload: url.includes("/reminders") ? { students: 1, sms: 2 } : { ...SHEET.rows[1], paid: body?.amount ?? 0, outstanding: 1500 - (body?.amount ?? 0), status: "PARTIAL" } } }),
  );
  put.mockResolvedValue({ data: { payload: SHEET } });
});
afterEach(() => cleanup());

const table = async () => within(await screen.findByRole("table", { name: "Fees of Class 6 A, December 2026" }));
const rowFor = async (name: string) => (await table()).getByText(new RegExp(`\\. ${name}$`)).closest("tr") as HTMLElement;

describe("fees page (5 Dec 2026)", () => {
  it("shows the month's sheet: every student's fee, payments, status and the totals", async () => {
    serve();
    renderApp(<FeesPage />);
    const karim = await rowFor("Karim");
    expect(within(karim).getByText("Unpaid")).toBeTruthy();
    expect(within(karim).getByText("Overdue")).toBeTruthy();
    // The waiver badge and the status.
    expect(within(await rowFor("Sumi")).getAllByText("Waived")).toHaveLength(2);
    expect(screen.getByText("৳3,000")).toBeTruthy();
    expect(screen.getAllByText("৳1,500").length).toBeGreaterThan(0);
    expect(screen.getByText("1 paid · 0 part · 1 unpaid")).toBeTruthy();
    expect(get).toHaveBeenCalledWith(expect.stringMatching(/\/fees\/sections\/s6$/), { params: { month: "2026-12" } });
  });

  it("marks a student paid in full, or records a part payment by bKash with a reference", async () => {
    serve();
    renderApp(<FeesPage />);
    fireEvent.click(within(await rowFor("Karim")).getByRole("button", { name: "Mark Karim paid in full" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith(expect.stringMatching(/\/fees\/dues\/due-karim\/payments$/), { amount: 1500, method: "CASH" }));

    fireEvent.click(within(await rowFor("Karim")).getByRole("button", { name: "Payments of Karim" }));
    const drawer = await screen.findByRole("dialog", { name: "Payments of Karim" });
    fireEvent.change(within(drawer).getByLabelText(/Amount/), { target: { value: "500" } });
    fireEvent.change(within(drawer).getByLabelText("Paid by"), { target: { value: "BKASH" } });
    fireEvent.change(within(drawer).getByLabelText(/Reference/), { target: { value: "TX9" } });
    fireEvent.click(within(drawer).getByRole("button", { name: "Save payment" }));
    await waitFor(() => expect(post).toHaveBeenLastCalledWith(expect.stringMatching(/\/fees\/dues\/due-karim\/payments$/), expect.objectContaining({ amount: 500, method: "BKASH", reference: "TX9" })));
  });

  it("voids a payment recorded by mistake, with a reason", async () => {
    serve();
    renderApp(<FeesPage />);
    fireEvent.click(within(await rowFor("Rahim")).getByRole("button", { name: "Payments of Rahim" }));
    const drawer = await screen.findByRole("dialog", { name: "Payments of Rahim" });
    expect(within(drawer).getByText(/৳1,500 by bKash/)).toBeTruthy();
    fireEvent.click(within(drawer).getByRole("button", { name: "Void" }));
    const confirm = within(drawer).getByRole("button", { name: "Void payment" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(within(drawer).getByLabelText("Why void it?"), { target: { value: "Wrong student" } });
    fireEvent.click(confirm);
    await waitFor(() => expect(post).toHaveBeenCalledWith(expect.stringMatching(/\/fees\/payments\/p1\/void$/), { reason: "Wrong student" }));
  });

  it("gives a discount and sets the monthly fee", async () => {
    serve();
    renderApp(<FeesPage />);
    fireEvent.click(within(await rowFor("Karim")).getByRole("button", { name: "Discount for Karim" }));
    const discount = await screen.findByRole("dialog", { name: "Discount for Karim" });
    fireEvent.click(within(discount).getByRole("radio", { name: "Percent off" }));
    fireEvent.change(within(discount).getByLabelText("Percent (1–100)"), { target: { value: "25" } });
    fireEvent.click(within(discount).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(put).toHaveBeenCalledWith(expect.stringMatching(/\/fees\/sections\/s6\/students\/karim\/adjustment$/), { kind: "DISCOUNT_PERCENT", value: 25, reason: undefined }));

    fireEvent.click(screen.getByRole("button", { name: "Monthly fee" }));
    const plan = await screen.findByRole("dialog", { name: "Change the monthly fee" });
    fireEvent.change(within(plan).getByLabelText(/Monthly fee/), { target: { value: "1800" } });
    fireEvent.click(within(plan).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(put).toHaveBeenLastCalledWith(expect.stringMatching(/\/fees\/sections\/s6\/plan$/), { monthly_amount: 1800, due_day: 10, start_month: "2026-12" }));
  });

  it("asks before texting the guardians of those who still owe", async () => {
    serve();
    renderApp(<FeesPage />);
    await table();
    fireEvent.click(screen.getByRole("button", { name: "Send reminders" }));
    const dialog = await screen.findByRole("dialog", { name: "Send fee reminders?" });
    expect(within(dialog).getByText(/The guardians of 1 student who still owes/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Send SMS" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith(expect.stringMatching(/\/fees\/sections\/s6\/reminders$/), {}, { params: { month: "2026-12" } }));
    expect(await screen.findByText("1 students reminded · 2 SMS")).toBeTruthy();
  });

  it("asks for the monthly fee when a class has none, in Bangla too", async () => {
    serve({ ...SHEET, plan: null, due_date: null, rows: [], totals: { ...SHEET.totals, students: 0 } }, { ...OVERVIEW, sections: [{ section: SECTION, plan: null, totals: null }] });
    renderApp(<FeesPage />, { locale: "bn" });
    expect(await screen.findByText("এই ক্লাসের মাসিক বেতন এখনো ঠিক করা হয়নি")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "মাসিক বেতন ঠিক করুন" }).length).toBeGreaterThan(0);
  });
});
