/** Monthly fee collection (5 Dec 2026), as the API answers it (`/fees`). */
type FeeStatus = "PAID" | "PARTIAL" | "UNPAID" | "WAIVED";
type FeeAdjustmentKind = "DISCOUNT_AMOUNT" | "DISCOUNT_PERCENT" | "WAIVER";
type FeePaymentMethod = "CASH" | "BKASH" | "NAGAD" | "ROCKET" | "BANK" | "OTHER";

interface FeePlan {
  monthly_amount: number;
  due_day: number;
  start_month: string;
}

interface FeePayment {
  id: string;
  amount: number;
  method: FeePaymentMethod;
  paid_on: string;
  reference: string | null;
  note: string | null;
  created_at: string;
  voided: { at: string; reason: string | null } | null;
}

interface FeeSheetRow {
  student: { id: string; full_name: string; roll_no: string | null };
  due_id: string;
  amount: number;
  discount: number;
  net: number;
  paid: number;
  outstanding: number;
  status: FeeStatus;
  overdue: boolean;
  last_paid_on: string | null;
  adjustment: { kind: FeeAdjustmentKind; value: number | null; reason: string | null } | null;
  payments: FeePayment[];
}

interface FeeTotals {
  students: number;
  expected: number;
  collected: number;
  outstanding: number;
  paid: number;
  partial: number;
  unpaid: number;
  waived: number;
  overdue: number;
}

interface FeeSection {
  id: string;
  name: string;
  class_name: string;
}

/** `GET /fees/sections/:id?month=`. */
interface FeeSheet {
  section: FeeSection;
  month: string;
  this_month: string;
  plan: FeePlan | null;
  due_date: string | null;
  rows: FeeSheetRow[];
  totals: FeeTotals;
}

/** `GET /fees?month=`. */
interface FeesOverview {
  month: string;
  this_month: string;
  sections: { section: FeeSection; plan: FeePlan | null; totals: FeeTotals | null }[];
  totals: FeeTotals;
}
