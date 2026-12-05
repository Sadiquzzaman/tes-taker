import { toCsv } from "@/utils/attendance/paperRegister";

export const FEE_METHODS: FeePaymentMethod[] = ["CASH", "BKASH", "NAGAD", "ROCKET", "BANK", "OTHER"];

/** Fee problems the page explains itself (messages `fees.errors`). */
export const FEE_ERRORS = [
  "FEES_STAFF_ONLY",
  "FEES_NO_PLAN",
  "FEES_MONTH_OUT_OF_RANGE",
  "FEES_OVERPAYMENT",
  "FEES_WAIVED",
  "FEES_PAYMENT_VOIDED",
  "FEES_STUDENT_NOT_IN_SECTION",
] as const;
export type FeeErrorCode = (typeof FEE_ERRORS)[number];
export const isFeeError = (code: unknown): code is FeeErrorCode => FEE_ERRORS.includes(code as FeeErrorCode);

/** The month before or after a "YYYY-MM". */
export const shiftFeeMonth = (month: string, by: number) => {
  const [year, m] = month.split("-").map(Number);
  const date = new Date(Date.UTC(year, m - 1 + by, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
};

/** The sheet as a CSV (roll, name, fee, discount, paid, owed, status), with headers in the user's language. */
export const feeSheetCsv = (sheet: FeeSheet, headers: string[], statusName: (status: FeeStatus) => string) =>
  toCsv([
    headers,
    ...sheet.rows.map((row) => [
      row.student.roll_no ?? "",
      row.student.full_name,
      String(row.amount),
      String(row.discount),
      String(row.paid),
      String(row.outstanding),
      statusName(row.status),
    ]),
  ]);

/** "class-6-a-2026-12-fees.csv". */
export const feeSheetFileName = (sheet: FeeSheet) =>
  `${sheet.section.class_name} ${sheet.section.name} ${sheet.month} fees`
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
    .replace(/^-|-$/g, "")
    .concat(".csv");
