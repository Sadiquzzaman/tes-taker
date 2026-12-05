"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button, Drawer, Input, Select, StatusPill, Textarea } from "@/design/ui";
import useFormat from "@/i18n/useFormat";
import { FEE_METHODS } from "@/utils/fees/fees";

export interface NewFeePayment {
  amount: number;
  method: FeePaymentMethod;
  paid_on: string;
  reference?: string;
}

/**
 * One student's month (5 Dec 2026): what they owe, a payment (part or all of it) and the payments so
 * far; a payment recorded by mistake is voided with a reason, never deleted.
 */
const FeePaymentForm = ({
  row,
  today,
  saving,
  onClose,
  onPay,
  onVoid,
}: {
  row: FeeSheetRow | null;
  today: string;
  saving: boolean;
  onClose: () => void;
  onPay: (payment: NewFeePayment) => void;
  onVoid: (payment: FeePayment, reason: string) => void;
}) => {
  const t = useTranslations("fees.payment");
  const tFees = useTranslations("fees");
  const format = useFormat();
  // Keyed by the row's money (below), so a new student or a saved payment starts a fresh form.
  const [amount, setAmount] = useState(row && row.outstanding > 0 ? String(row.outstanding) : "");
  const [method, setMethod] = useState<FeePaymentMethod>("CASH");
  const [paidOn, setPaidOn] = useState(today);
  const [reference, setReference] = useState("");
  const [voiding, setVoiding] = useState<string | null>(null);
  const [voidReason, setVoidReason] = useState("");

  const taka = (value: number) => `৳${format.number(value)}`;
  const valid = row !== null && Number(amount) > 0 && Number(amount) <= row.outstanding;

  return (
    <Drawer
      open={row !== null}
      onClose={onClose}
      title={row ? t("title", { name: row.student.full_name }) : ""}
      description={row ? t("summary", { net: taka(row.net), paid: taka(row.paid), outstanding: taka(row.outstanding) }) : undefined}
    >
      {row ? (
        <div className="flex flex-col gap-6">
          {row.outstanding > 0 ? (
            <section aria-label={t("record")} className="flex flex-col gap-3 rounded-input border border-border bg-canvas p-3">
              <h3 className="text-body font-semibold text-ink">{t("record")}</h3>
              <div className="grid gap-3 sm:grid-cols-2">
                <Input label={t("amount")} hint={t("amountHint", { outstanding: taka(row.outstanding) })} type="number" min={0} inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} />
                <Select
                  label={t("method")}
                  placeholder={false}
                  value={method}
                  onChange={(event) => setMethod(event.target.value as FeePaymentMethod)}
                  options={FEE_METHODS.map((value) => ({ value, label: tFees(`methods.${value}`) }))}
                />
                <Input label={t("paidOn")} type="date" max={today} value={paidOn} onChange={(event) => setPaidOn(event.target.value)} />
                <Input label={t("reference")} hint={t("referenceHint")} value={reference} maxLength={100} onChange={(event) => setReference(event.target.value)} />
              </div>
              <div className="flex justify-end">
                <Button disabled={!valid || !paidOn} loading={saving} onClick={() => onPay({ amount: Number(amount), method, paid_on: paidOn, reference: reference.trim() || undefined })}>
                  {t("save")}
                </Button>
              </div>
            </section>
          ) : (
            <p className="text-body-sm text-ink-muted">{row.status === "WAIVED" ? t("waived") : t("nothingOwed")}</p>
          )}

          <section aria-label={t("history")} className="flex flex-col gap-2">
            <h3 className="text-body font-semibold text-ink">{t("history")}</h3>
            {row.payments.length === 0 ? (
              <p className="text-body-sm text-ink-muted">{t("none")}</p>
            ) : (
              <ul className="flex flex-col divide-y divide-border">
                {row.payments.map((payment) => (
                  <li key={payment.id} className="flex flex-col gap-2 py-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className={payment.voided ? "text-body-sm text-ink-muted line-through" : "text-body-sm text-ink"}>
                        {t("line", { amount: taka(payment.amount), method: tFees(`methods.${payment.method}`), date: format.date(`${payment.paid_on}T00:00:00Z`, { timeZone: "UTC" }) })}
                        {payment.reference ? ` · ${payment.reference}` : ""}
                      </span>
                      {payment.voided ? (
                        <StatusPill tone="neutral">{t("voided")}</StatusPill>
                      ) : voiding !== payment.id ? (
                        <Button size="sm" variant="ghost" onClick={() => setVoiding(payment.id)}>
                          {t("void")}
                        </Button>
                      ) : null}
                    </div>
                    {payment.voided?.reason ? <span className="text-caption text-ink-muted">{t("voidedBecause", { reason: payment.voided.reason })}</span> : null}
                    {voiding === payment.id ? (
                      <div className="flex flex-col gap-2 rounded-input border border-border bg-canvas p-3">
                        <Textarea label={t("voidReason")} hint={t("voidHint")} rows={2} maxLength={300} value={voidReason} onChange={(event) => setVoidReason(event.target.value)} />
                        <div className="flex justify-end gap-2">
                          <Button size="sm" variant="ghost" onClick={() => setVoiding(null)}>
                            {t("keep")}
                          </Button>
                          <Button size="sm" variant="danger" disabled={voidReason.trim().length < 3} loading={saving} onClick={() => onVoid(payment, voidReason.trim())}>
                            {t("confirmVoid")}
                          </Button>
                        </div>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      ) : null}
    </Drawer>
  );
};

type Props = Parameters<typeof FeePaymentForm>[0];

const FeePaymentDrawer = (props: Props) => (
  <FeePaymentForm key={props.row ? `${props.row.due_id}-${props.row.paid}-${props.row.payments.length}` : "closed"} {...props} />
);

export default FeePaymentDrawer;
