"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button, Drawer, Input, RadioGroup } from "@/design/ui";

type Choice = "NONE" | FeeAdjustmentKind;

/** A student's discount (amount or percent) or waiver in the section, or none (5 Dec 2026). */
const FeeDiscountForm = ({
  row,
  saving,
  onClose,
  onSave,
  onRemove,
}: {
  row: FeeSheetRow | null;
  saving: boolean;
  onClose: () => void;
  onSave: (adjustment: { kind: FeeAdjustmentKind; value?: number; reason?: string }) => void;
  onRemove: () => void;
}) => {
  const t = useTranslations("fees.discount");
  const tUi = useTranslations("ui");
  // Keyed by the student (below), so each opening starts from their current discount.
  const [choice, setChoice] = useState<Choice>(row?.adjustment?.kind ?? "NONE");
  const [value, setValue] = useState(row?.adjustment?.value != null ? String(row.adjustment.value) : "");
  const [reason, setReason] = useState(row?.adjustment?.reason ?? "");

  const needsValue = choice === "DISCOUNT_AMOUNT" || choice === "DISCOUNT_PERCENT";
  const valid = choice !== "NONE" && (!needsValue || (Number(value) > 0 && (choice !== "DISCOUNT_PERCENT" || Number(value) <= 100)));

  const save = () => {
    if (choice === "NONE") onRemove();
    else onSave({ kind: choice, value: needsValue ? Number(value) : undefined, reason: reason.trim() || undefined });
  };

  return (
    <Drawer
      open={row !== null}
      onClose={onClose}
      title={row ? t("title", { name: row.student.full_name }) : ""}
      description={t("intro")}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {tUi("cancel")}
          </Button>
          <Button disabled={!valid && !(choice === "NONE" && row?.adjustment)} loading={saving} onClick={save}>
            {t("save")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <RadioGroup
          legend={t("kind")}
          name="fee-discount-kind"
          value={choice}
          onChange={(next) => setChoice(next as Choice)}
          options={[
            { value: "NONE", label: t("kinds.NONE") },
            { value: "DISCOUNT_AMOUNT", label: t("kinds.DISCOUNT_AMOUNT") },
            { value: "DISCOUNT_PERCENT", label: t("kinds.DISCOUNT_PERCENT") },
            { value: "WAIVER", label: t("kinds.WAIVER") },
          ]}
        />
        {needsValue ? (
          <Input
            label={choice === "DISCOUNT_PERCENT" ? t("percent") : t("amount")}
            type="number"
            min={0}
            max={choice === "DISCOUNT_PERCENT" ? 100 : undefined}
            inputMode="decimal"
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
        ) : null}
        {choice !== "NONE" ? <Input label={t("reason")} hint={t("reasonHint")} maxLength={300} value={reason} onChange={(event) => setReason(event.target.value)} /> : null}
        <p className="text-body-sm text-ink-muted">{t("note")}</p>
      </div>
    </Drawer>
  );
};

type Props = Parameters<typeof FeeDiscountForm>[0];

const FeeDiscountDrawer = (props: Props) => <FeeDiscountForm key={props.row ? `${props.row.due_id}-${props.row.adjustment?.kind}-${props.row.adjustment?.value}` : "closed"} {...props} />;

export default FeeDiscountDrawer;
