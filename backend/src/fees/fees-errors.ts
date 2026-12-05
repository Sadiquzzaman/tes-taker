/** Error codes of fee collection (5 Dec 2026); the apps show their own text for each. */
export const FEES_ERRORS = {
  /** Only owners, admins and staff (or a solo teacher in their own workspace) manage fees. */
  STAFF_ONLY: 'FEES_STAFF_ONLY',
  SECTION_NOT_FOUND: 'FEES_SECTION_NOT_FOUND',
  /** The section has no monthly fee yet. */
  NO_PLAN: 'FEES_NO_PLAN',
  /** Not a month dues can be made for: before the plan's first month, or after this month. */
  MONTH_OUT_OF_RANGE: 'FEES_MONTH_OUT_OF_RANGE',
  DUE_NOT_FOUND: 'FEES_DUE_NOT_FOUND',
  /** More than what is still owed. */
  OVERPAYMENT: 'FEES_OVERPAYMENT',
  /** The month is waived for this student; nothing is owed. */
  WAIVED: 'FEES_WAIVED',
  PAYMENT_NOT_FOUND: 'FEES_PAYMENT_NOT_FOUND',
  PAYMENT_VOIDED: 'FEES_PAYMENT_VOIDED',
  /** Not a student of the section. */
  STUDENT_NOT_IN_SECTION: 'FEES_STUDENT_NOT_IN_SECTION',
} as const;
