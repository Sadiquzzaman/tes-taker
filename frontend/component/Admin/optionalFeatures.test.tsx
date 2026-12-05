import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "@/i18n/test-utils";
import AdminFeatureRequestsTable from "./AdminFeatureRequestsTable";
import AdminOrganizationPlanDrawer from "./AdminOrganizationPlanDrawer";
import AdminOrganizationsTable from "./AdminOrganizationsTable";

const get = vi.fn();
const put = vi.fn();
const patch = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => "/admin" }));
vi.mock("@/lib/axios", () => ({
  default: {
    get: (...args: unknown[]) => get(...args),
    post: vi.fn(),
    put: (...args: unknown[]) => put(...args),
    patch: (...args: unknown[]) => patch(...args),
    delete: vi.fn(),
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  put.mockResolvedValue({ data: {} });
  patch.mockResolvedValue({ data: {} });
});
afterEach(() => cleanup());

const OPTIONAL = ["attendance", "homework", "calendar", "performance", "chat", "resources", "integrity"];
const school: AdminOrganizationItem = { id: "org-9", name: "Shapla Coaching", kind: "COACHING", status: "approved" };

const adminView = (): AdminOrganizationEntitlements => ({
  organization: { id: "org-9", name: "Shapla Coaching", kind: "COACHING", status: "approved" },
  entitlements: {
    plan: { id: "pro", name: "Pro", slug: "pro" },
    features: { chat: true, attendance: false, homework: false },
    limits: {},
    usage: { exams_used_this_month: 0, total_exams_used: 0 },
  },
  overrides: [{ id: "o-chat", key: "chat", value: true, expires_at: null }],
  optional_features: OPTIONAL,
  optional_features_off: true,
  pending_requests: [{ id: "req-1", feature_key: "attendance", note: "Roll call for my batches", created_at: "2026-12-04T10:00:00.000Z", user: { id: "u1", full_name: "Shapla Roy" } }],
});

const mockApi = (organizations: AdminOrganizationItem[] = []) =>
  get.mockImplementation((url: string) =>
    Promise.resolve({
      data: url.endsWith("/entitlements")
        ? { payload: adminView() }
        : url.endsWith("/feature-catalog")
          ? { payload: { features: [], limits: [] } }
          : url.includes("/sms-credits/admin/")
            ? { payload: { period: "2026-12", allowance: { granted: 0, left: 0 }, top_up: { left: 0 }, total_left: 0, low: false, packs: [] } }
            : url.endsWith("/audit-logs/admin")
              ? { payload: [], meta: { page: 1, limit: 10, total: 0, total_pages: 1 } }
              : url.endsWith("/organizations/admin")
                ? { payload: organizations, meta: { total_pages: 1 } }
                : { payload: [] },
    }),
  );

const optionalSection = async () => within((await screen.findByRole("heading", { name: "Optional features" })).closest("section") as HTMLElement);

describe("optional features in the organisation's Plan & features (5 Dec 2026)", () => {
  it("shows which optional features are on, off and requested", async () => {
    mockApi();
    renderApp(<AdminOrganizationPlanDrawer organization={school} onClose={() => {}} />);
    const section = await optionalSection();
    expect(section.getByText(/started with every optional feature off/)).toBeTruthy();
    const row = (name: string) => section.getByText(name, { selector: "span" }).closest("li") as HTMLElement;
    expect(within(row("Chat")).getByText("On")).toBeTruthy();
    expect(within(row("Homework")).getByText("Off")).toBeTruthy();
    expect(within(row("Attendance")).getByText("Requested")).toBeTruthy();
    expect(within(row("Attendance")).getByText(/Asked by Shapla Roy/)).toBeTruthy();
    expect(within(row("Attendance")).getByText("Roll call for my batches")).toBeTruthy();
  });

  it("switches an optional feature on at once", async () => {
    mockApi();
    renderApp(<AdminOrganizationPlanDrawer organization={school} onClose={() => {}} />);
    const section = await optionalSection();
    fireEvent.click(section.getByRole("switch", { name: "Switch for Homework" }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(put.mock.calls[0][0]).toMatch(/\/subscriptions\/admin\/organizations\/org-9\/overrides\/homework$/);
    expect(put.mock.calls[0][1]).toMatchObject({ value: true });
  });

  it("approves or rejects a request right there", async () => {
    mockApi();
    renderApp(<AdminOrganizationPlanDrawer organization={school} onClose={() => {}} />);
    let section = await optionalSection();
    fireEvent.click(section.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch.mock.calls[0][0]).toMatch(/\/subscriptions\/admin\/feature-requests\/req-1\/grant$/);

    section = await optionalSection();
    fireEvent.click(section.getByRole("button", { name: "Reject" }));
    const dialog = await screen.findByRole("dialog", { name: "Reject Attendance for Shapla Coaching?" });
    fireEvent.change(within(dialog).getByLabelText("Reason (optional)"), { target: { value: "Comes with Premium." } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
    expect(patch.mock.calls[1]).toEqual([expect.stringMatching(/\/feature-requests\/req-1\/reject$/), { reason: "Comes with Premium." }]);
  });
});

describe("feature requests list: reject (5 Dec 2026)", () => {
  const request = {
    id: "req-2",
    organization_id: "org-9",
    feature_key: "chat",
    note: null,
    status: "OPEN",
    created_at: "2026-12-04T10:00:00.000Z",
    handled_at: null,
    organization: { id: "org-9", name: "Shapla Coaching", kind: "COACHING" },
    user: { id: "u1", full_name: "Shapla Roy" },
  };

  it("rejects with a reason, and lists rejected requests with it", async () => {
    get.mockResolvedValue({ data: { payload: [request] } });
    renderApp(<AdminFeatureRequestsTable />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Reject" }))[0]);
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Reason (optional)"), { target: { value: "Not on your plan." } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(patch).toHaveBeenCalledWith(expect.stringMatching(/\/feature-requests\/req-2\/reject$/), { reason: "Not on your plan." }));
    expect(await screen.findByText("Shapla Coaching was told that Chat was not approved.")).toBeTruthy();
    cleanup();

    get.mockResolvedValue({ data: { payload: [{ ...request, status: "REJECTED", decision_note: "Not on your plan.", handled_at: "2026-12-05T10:00:00.000Z" }] } });
    renderApp(<AdminFeatureRequestsTable />);
    expect((await screen.findAllByText("Rejected")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Not on your plan.").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Reject" })).toBeNull();
  });
});

describe("approving an organisation (5 Dec 2026)", () => {
  it("switches on the ticked optional features with the approval", async () => {
    mockApi([{ id: "org-9", name: "Shapla Coaching", kind: "COACHING", status: "pending" }]);
    renderApp(<AdminOrganizationsTable />);
    const row = (await screen.findAllByText("Shapla Coaching"))[0].closest("tr") as HTMLElement;
    fireEvent.click(within(row).getByRole("button", { name: /Approve/ }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(await within(dialog).findByRole("checkbox", { name: "Attendance" }));
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Homework" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(2));
    expect(patch.mock.calls[0][0]).toMatch(/\/organizations\/admin\/org-9\/approve$/);
    expect(put.mock.calls.map((call) => call[0].split("/").pop())).toEqual(["attendance", "homework"]);
    expect(put.mock.calls[0][1]).toMatchObject({ value: true });
  });
});
