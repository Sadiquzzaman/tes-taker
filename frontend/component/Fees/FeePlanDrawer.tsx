"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button, Drawer, Input } from "@/design/ui";

/** The section's monthly fee: amount, the day it is due and the first month (5 Dec 2026). */
const FeePlanForm = ({
  open,
  plan,
  thisMonth,
  saving,
  onClose,
  onSave,
}: {
  open: boolean;
  plan: FeePlan | null;
  thisMonth: string;
  saving: boolean;
  onClose: () => void;
  onSave: (plan: FeePlan) => void;
}) => {
  const t = useTranslations("fees.plan");
  const tUi = useTranslations("ui");
  // The drawer's content is keyed (below), so each opening starts from the saved plan.
  const [amount, setAmount] = useState(plan ? String(plan.monthly_amount) : "");
  const [dueDay, setDueDay] = useState(String(plan?.due_day ?? 10));
  const [startMonth, setStartMonth] = useState(plan?.start_month ?? thisMonth);

  const valid = amount !== "" && Number(amount) >= 0 && Number(dueDay) >= 1 && Number(dueDay) <= 28 && /^\d{4}-\d{2}$/.test(startMonth);

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={plan ? t("editTitle") : t("title")}
      description={t("intro")}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {tUi("cancel")}
          </Button>
          <Button disabled={!valid} loading={saving} onClick={() => onSave({ monthly_amount: Number(amount), due_day: Number(dueDay), start_month: startMonth })}>
            {t("save")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Input label={t("amount")} hint={t("amountHint")} type="number" min={0} inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} />
        <Input label={t("dueDay")} hint={t("dueDayHint")} type="number" min={1} max={28} inputMode="numeric" value={dueDay} onChange={(event) => setDueDay(event.target.value)} />
        <Input label={t("startMonth")} hint={t("startMonthHint")} type="month" value={startMonth} onChange={(event) => setStartMonth(event.target.value)} />
        {plan ? <p className="text-body-sm text-ink-muted">{t("changeNote")}</p> : null}
      </div>
    </Drawer>
  );
};

type Props = Parameters<typeof FeePlanForm>[0];

const FeePlanDrawer = (props: Props) => <FeePlanForm key={`${props.open}-${props.plan?.monthly_amount}-${props.plan?.start_month}`} {...props} />;

export default FeePlanDrawer;
