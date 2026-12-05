"use client";

import { useTranslations } from "next-intl";
import { Button, StatusPill, Switch } from "@/design/ui";
import useFormat from "@/i18n/useFormat";

type PendingRequest = NonNullable<AdminOrganizationEntitlements["pending_requests"]>[number];

/**
 * One organisation's optional features (owner brief, 5 Dec 2026): which are on, which are off and
 * which it has asked for. Each switches on or off at once; a request is approved (switched on and
 * closed) or rejected right here.
 */
const AdminOptionalFeatures = ({
  data,
  saving,
  featureName,
  onSwitch,
  onApprove,
  onReject,
}: {
  data: AdminOrganizationEntitlements;
  saving: string | null;
  featureName: (key: string) => string;
  onSwitch: (key: string, on: boolean) => void;
  onApprove: (request: PendingRequest) => void;
  onReject: (request: PendingRequest) => void;
}) => {
  const t = useTranslations("admin.organizationPlan");
  const format = useFormat();
  const keys = data.optional_features ?? [];
  if (keys.length === 0) return null;
  const pending = new Map((data.pending_requests ?? []).map((request) => [request.feature_key, request]));

  return (
    <section className="flex flex-col gap-2" aria-labelledby="org-optional-heading">
      <h3 id="org-optional-heading" className="text-title-sm font-semibold text-ink">
        {t("optionalHeading")}
      </h3>
      <p className="text-body-sm text-ink-muted">{data.optional_features_off ? t("optionalIntroOff") : t("optionalIntroPlan")}</p>
      <ul className="flex flex-col divide-y divide-border">
        {keys.map((key) => {
          const on = Boolean(data.entitlements.features?.[key]);
          const request = pending.get(key);
          const name = featureName(key);
          return (
            <li key={key} className="flex flex-col gap-2 py-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="text-body-sm font-medium text-ink">{name}</span>
                  {request ? (
                    <StatusPill tone="warning">{t("statusRequested")}</StatusPill>
                  ) : (
                    <StatusPill tone={on ? "success" : "neutral"}>{on ? t("statusOn") : t("statusOff")}</StatusPill>
                  )}
                </div>
                <Switch label={t("switchFor", { name })} checked={on} disabled={Boolean(saving)} onChange={(next) => onSwitch(key, next)} />
              </div>
              {request ? (
                <div className="flex flex-col gap-2 rounded-input bg-warning-soft p-3 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-body-sm text-ink">
                    {t("requestedBy", { name: request.user?.full_name ?? "—", date: format.date(request.created_at) })}
                    {request.note ? <span className="block text-ink-muted">{request.note}</span> : null}
                  </p>
                  <div className="flex shrink-0 gap-2">
                    <Button size="sm" loading={saving === `request:${request.id}`} disabled={Boolean(saving)} onClick={() => onApprove(request)}>
                      {t("approveRequest")}
                    </Button>
                    <Button size="sm" variant="secondary" disabled={Boolean(saving)} onClick={() => onReject(request)}>
                      {t("rejectRequest")}
                    </Button>
                  </div>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
};

export default AdminOptionalFeatures;
