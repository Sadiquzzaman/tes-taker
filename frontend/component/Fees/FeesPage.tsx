"use client";

import { AxiosError } from "axios";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { useToast } from "@/component/Toast/ToastContext";
import { Badge, Button, Card, ConfirmDialog, EmptyState, ErrorState, IconButton, Input, PageHeader, Select, Skeleton, StatTile, StatusPill, Table, type TableColumn } from "@/design/ui";
import { ChevronLeftIcon, ChevronRightIcon } from "@/design/ui";
import { useApiError } from "@/hooks/api/useApiError";
import useFormat from "@/i18n/useFormat";
import axiosReq from "@/lib/axios";
import { downloadCsv } from "@/utils/attendance/paperRegister";
import { feeSheetCsv, feeSheetFileName, isFeeError, shiftFeeMonth } from "@/utils/fees/fees";
import FeeDiscountDrawer from "./FeeDiscountDrawer";
import FeePaymentDrawer, { NewFeePayment } from "./FeePaymentDrawer";
import FeePlanDrawer from "./FeePlanDrawer";

const STATUS_TONE: Record<FeeStatus, "success" | "warning" | "danger" | "neutral"> = { PAID: "success", PARTIAL: "warning", UNPAID: "danger", WAIVED: "neutral" };

/**
 * Monthly fee collection (owner brief, 5 Dec 2026): pick a section (batch) and a month to see every
 * student's fee, what they paid and still owe, and the totals; record payments (part or whole),
 * void a mistake, give discounts or waivers, set the monthly fee, text the guardians of those who
 * still owe, and download the sheet. Owners, admins and staff, or a solo teacher.
 */
const FeesPage = () => {
  const t = useTranslations("fees");
  const format = useFormat();
  const baseUrl = process.env.NEXT_PUBLIC_BASE_URL;
  const { triggerToast } = useToast();
  const { handleError } = useApiError();
  const [month, setMonth] = useState("");
  const [overview, setOverview] = useState<FeesOverview | null>(null);
  const [sectionId, setSectionId] = useState("");
  const [sheet, setSheet] = useState<FeeSheet | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [planOpen, setPlanOpen] = useState(false);
  const [paying, setPaying] = useState<FeeSheetRow | null>(null);
  const [discounting, setDiscounting] = useState<FeeSheetRow | null>(null);
  const [reminding, setReminding] = useState(false);

  const taka = useCallback((value: number) => `৳${format.number(value)}`, [format]);
  const nameOf = (row: FeeSheetRow) => {
    const roll = row.student.roll_no && /^\d+$/.test(row.student.roll_no) ? format.number(Number(row.student.roll_no)) : row.student.roll_no;
    return roll ? `${roll}. ${row.student.full_name}` : row.student.full_name;
  };
  const monthName = (value: string) => format.date(`${value}-01T00:00:00Z`, { month: "long", year: "numeric", timeZone: "UTC" });

  const fail = useCallback(
    (error: unknown) => {
      const data = (error as AxiosError<ApiError>).response?.data;
      if (data && isFeeError(data.code)) triggerToast({ title: t(`errors.${data.code}`), type: "error" });
      else handleError(error as AxiosError<ApiError>);
    },
    [handleError, t, triggerToast],
  );

  // The sections and their totals for the month (this month the first time).
  useEffect(() => {
    let live = true;
    setFailed(false);
    axiosReq
      .get<ApiResponse<FeesOverview>>(`${baseUrl}/fees`, { params: { month: month || undefined } })
      .then((response) => {
        if (!live || !response.data?.payload) return;
        const payload = response.data.payload;
        setOverview(payload);
        if (!month) setMonth(payload.month);
        setSectionId((current) => current || (payload.sections.find((row) => row.plan) ?? payload.sections[0])?.section.id || "");
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [baseUrl, month]);

  const loadSheet = useCallback(async () => {
    if (!sectionId || !month) return;
    setLoading(true);
    try {
      const response = await axiosReq.get<ApiResponse<FeeSheet>>(`${baseUrl}/fees/sections/${sectionId}`, { params: { month } });
      setSheet(response.data?.payload ?? null);
    } catch (error) {
      setSheet(null);
      fail(error);
    } finally {
      setLoading(false);
    }
  }, [baseUrl, fail, month, sectionId]);

  useEffect(() => {
    void loadSheet();
  }, [loadSheet]);

  /** Runs a change, then shows the sheet as it is now (a whole sheet, or one row). */
  const change = async (action: () => Promise<{ data?: { payload?: FeeSheet | FeeSheetRow } }>, toast: string, after?: () => void) => {
    setSaving(true);
    try {
      const response = await action();
      const payload = response.data?.payload;
      if (payload && "rows" in payload) setSheet(payload);
      else await loadSheet();
      if (payload && !("rows" in payload)) {
        setPaying((current) => (current && current.due_id === payload.due_id ? payload : current));
      }
      triggerToast({ title: toast, type: "success" });
      after?.();
    } catch (error) {
      fail(error);
    } finally {
      setSaving(false);
    }
  };

  const savePlan = (plan: FeePlan) =>
    change(() => axiosReq.put(`${baseUrl}/fees/sections/${sectionId}/plan`, plan), t("plan.saved"), () => setPlanOpen(false));
  const pay = (payment: NewFeePayment) => paying && change(() => axiosReq.post(`${baseUrl}/fees/dues/${paying.due_id}/payments`, payment), t("payment.saved"));
  const payInFull = (row: FeeSheetRow) =>
    change(() => axiosReq.post(`${baseUrl}/fees/dues/${row.due_id}/payments`, { amount: row.outstanding, method: "CASH" }), t("payment.savedFor", { name: row.student.full_name }));
  const voidPayment = (payment: FeePayment, reason: string) => change(() => axiosReq.post(`${baseUrl}/fees/payments/${payment.id}/void`, { reason }), t("payment.voidedToast"));
  const saveDiscount = (adjustment: { kind: FeeAdjustmentKind; value?: number; reason?: string }) =>
    discounting &&
    change(() => axiosReq.put(`${baseUrl}/fees/sections/${sectionId}/students/${discounting.student.id}/adjustment`, adjustment), t("discount.saved"), () => setDiscounting(null));
  const removeDiscount = () =>
    discounting && change(() => axiosReq.delete(`${baseUrl}/fees/sections/${sectionId}/students/${discounting.student.id}/adjustment`), t("discount.removed"), () => setDiscounting(null));
  const remind = async () => {
    setSaving(true);
    try {
      const response = await axiosReq.post<ApiResponse<{ students: number; sms: number }>>(`${baseUrl}/fees/sections/${sectionId}/reminders`, {}, { params: { month } });
      const sent = response.data?.payload;
      triggerToast({ title: t("reminders.sent", { students: sent?.students ?? 0, sms: sent?.sms ?? 0 }), type: "success" });
      setReminding(false);
    } catch (error) {
      fail(error);
    } finally {
      setSaving(false);
    }
  };

  const download = () => {
    if (!sheet) return;
    const headers = (["roll", "name", "fee", "discount", "paid", "outstanding", "status"] as const).map((key) => t(`csv.${key}`));
    downloadCsv(feeSheetFileName(sheet), feeSheetCsv(sheet, headers, (status) => t(`statuses.${status}`)));
  };

  const columns: TableColumn<FeeSheetRow>[] = [
      {
        key: "student",
        header: t("student"),
        cell: (row) => (
          <span className="flex flex-col gap-1">
            <span className="font-medium text-ink">{nameOf(row)}</span>
            {row.adjustment ? (
              <Badge tone="info">
                {row.adjustment.kind === "WAIVER"
                  ? t("adjustment.WAIVER")
                  : row.adjustment.kind === "DISCOUNT_PERCENT"
                    ? t("adjustment.DISCOUNT_PERCENT", { value: format.number(row.adjustment.value ?? 0) })
                    : t("adjustment.DISCOUNT_AMOUNT", { value: taka(row.adjustment.value ?? 0) })}
              </Badge>
            ) : null}
          </span>
        ),
      },
      { key: "net", header: t("fee"), align: "right", cell: (row) => taka(row.net) },
      { key: "paid", header: t("paid"), align: "right", cell: (row) => taka(row.paid), hideOnMobile: true },
      { key: "outstanding", header: t("outstanding"), align: "right", cell: (row) => (row.outstanding > 0 ? <span className="font-medium text-danger">{taka(row.outstanding)}</span> : taka(0)) },
      {
        key: "status",
        header: t("status"),
        cell: (row) => (
          <span className="flex flex-wrap gap-1">
            <StatusPill tone={STATUS_TONE[row.status]}>{t(`statuses.${row.status}`)}</StatusPill>
            {row.overdue ? <Badge tone="danger">{t("overdue")}</Badge> : null}
          </span>
        ),
      },
      {
        key: "actions",
        header: t("actions"),
        align: "right",
        cell: (row) => (
          <div className="flex flex-wrap justify-end gap-2">
            {row.outstanding > 0 ? (
              <Button size="sm" disabled={saving} onClick={() => void payInFull(row)} aria-label={t("payInFullFor", { name: row.student.full_name })}>
                {t("payInFull")}
              </Button>
            ) : null}
            <Button size="sm" variant="secondary" onClick={() => setPaying(row)} aria-label={t("paymentsFor", { name: row.student.full_name })}>
              {t("payments")}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setDiscounting(row)} aria-label={t("discountFor", { name: row.student.full_name })}>
              {t("discountButton")}
            </Button>
          </div>
        ),
      },
  ];

  if (failed) return <ErrorState title={t("loadFailed")} />;
  if (!overview) return <Skeleton lines={8} />;

  const thisMonth = overview.this_month;
  // The school date in Dhaka (no API gives the organisation's time zone yet; docs/TODO.md).
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka" }).format(new Date());
  const totals = sheet?.totals;

  return (
    <div className="flex flex-col gap-6 pb-8">
      <PageHeader title={t("title")} description={t("intro")} />

      {overview.sections.length === 0 ? (
        <EmptyState title={t("noSections")} />
      ) : (
        <>
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
            <Select
              label={t("section")}
              fieldClassName="sm:w-64"
              placeholder={false}
              value={sectionId}
              onChange={(event) => setSectionId(event.target.value)}
              options={overview.sections.map((row) => ({ value: row.section.id, label: `${row.section.class_name} ${row.section.name}`.trim() }))}
            />
            <div className="flex items-end gap-2">
              <IconButton label={t("previousMonth")} icon={<ChevronLeftIcon />} variant="secondary" size="sm" onClick={() => setMonth(shiftFeeMonth(month, -1))} />
              <Input label={t("month")} type="month" max={thisMonth} value={month} fieldClassName="w-44" onChange={(event) => event.target.value && setMonth(event.target.value)} />
              <IconButton label={t("nextMonth")} icon={<ChevronRightIcon />} variant="secondary" size="sm" disabled={month >= thisMonth} onClick={() => setMonth(shiftFeeMonth(month, 1))} />
            </div>
            <div className="flex flex-wrap gap-2 sm:ml-auto">
              <Button variant="secondary" onClick={() => setPlanOpen(true)}>
                {sheet?.plan ? t("plan.edit") : t("plan.set")}
              </Button>
              {sheet?.plan ? (
                <>
                  <Button variant="secondary" disabled={!totals?.outstanding} onClick={() => setReminding(true)}>
                    {t("reminders.button")}
                  </Button>
                  <Button variant="secondary" disabled={!sheet.rows.length} onClick={download}>
                    {t("download")}
                  </Button>
                </>
              ) : null}
            </div>
          </div>

          {loading && !sheet ? (
            <Skeleton lines={6} />
          ) : !sheet ? null : !sheet.plan ? (
            <EmptyState title={t("noPlan")} description={t("noPlanHint")} action={<Button onClick={() => setPlanOpen(true)}>{t("plan.set")}</Button>} />
          ) : (
            <>
              <p className="text-body-sm text-ink-muted">
                {t("planLine", { amount: taka(sheet.plan.monthly_amount), month: monthName(sheet.month), due: sheet.due_date ? format.date(`${sheet.due_date}T00:00:00Z`, { day: "numeric", month: "long", timeZone: "UTC" }) : "" })}
              </p>
              {totals ? (
                <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                  <StatTile label={t("totals.expected")} value={taka(totals.expected)} />
                  <StatTile label={t("totals.collected")} value={taka(totals.collected)} />
                  <StatTile label={t("totals.outstanding")} value={taka(totals.outstanding)} />
                  <StatTile label={t("totals.students")} value={t("totals.counts", { paid: totals.paid, partial: totals.partial, unpaid: totals.unpaid, students: totals.students })} />
                </div>
              ) : null}
              <Card flush>
                <Table
                  caption={t("sheetCaption", { section: `${sheet.section.class_name} ${sheet.section.name}`.trim(), month: monthName(sheet.month) })}
                  columns={columns}
                  rows={sheet.rows}
                  getRowId={(row) => row.due_id}
                  empty={<EmptyState title={t("noStudents")} />}
                />
              </Card>
            </>
          )}
        </>
      )}

      <FeePlanDrawer open={planOpen} plan={sheet?.plan ?? null} thisMonth={thisMonth} saving={saving} onClose={() => setPlanOpen(false)} onSave={(plan) => void savePlan(plan)} />
      <FeePaymentDrawer row={paying} today={today} saving={saving} onClose={() => setPaying(null)} onPay={(payment) => void pay(payment)} onVoid={(payment, reason) => void voidPayment(payment, reason)} />
      <FeeDiscountDrawer row={discounting} saving={saving} onClose={() => setDiscounting(null)} onSave={(adjustment) => void saveDiscount(adjustment)} onRemove={() => void removeDiscount()} />
      <ConfirmDialog
        open={reminding}
        title={t("reminders.title")}
        description={totals ? t("reminders.detail", { students: totals.unpaid + totals.partial }) : null}
        confirmLabel={t("reminders.confirm")}
        loading={saving}
        onCancel={() => setReminding(false)}
        onConfirm={() => void remind()}
      />
    </div>
  );
};

export default FeesPage;
