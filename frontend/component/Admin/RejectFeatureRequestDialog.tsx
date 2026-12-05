"use client";

import { AxiosError } from "axios";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { useToast } from "@/component/Toast/ToastContext";
import { Button, Modal, Textarea } from "@/design/ui";
import { useApiError } from "@/hooks/api/useApiError";
import axiosReq from "@/lib/axios";

/**
 * Turns a "Request this feature" request down (5 Dec 2026). The reason is optional and is shown to
 * the person who asked, in-app.
 */
const RejectFeatureRequestDialog = ({
  request,
  onClose,
  onRejected,
}: {
  /** The request, with the names to show; null = closed. */
  request: { id: string; organization: string; feature: string } | null;
  onClose: () => void;
  onRejected: () => void | Promise<void>;
}) => {
  const t = useTranslations("admin.featureRequests");
  const tUi = useTranslations("ui");
  const { triggerToast } = useToast();
  const { handleError } = useApiError();
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (request) setReason("");
  }, [request]);

  const reject = async () => {
    if (!request) return;
    setSaving(true);
    try {
      await axiosReq.patch(`${process.env.NEXT_PUBLIC_BASE_URL}/subscriptions/admin/feature-requests/${request.id}/reject`, {
        reason: reason.trim() || undefined,
      });
      triggerToast({ title: t("rejectedTitle"), description: t("rejected", request), type: "success" });
      await onRejected();
      onClose();
    } catch (error) {
      handleError(error as AxiosError<ApiError>);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={Boolean(request)}
      onClose={onClose}
      title={request ? t("rejectTitle", request) : ""}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {tUi("cancel")}
          </Button>
          <Button variant="danger" loading={saving} onClick={() => void reject()}>
            {t("reject")}
          </Button>
        </>
      }
    >
      <Textarea label={t("rejectReason")} hint={t("rejectHint")} value={reason} maxLength={500} rows={3} onChange={(event) => setReason(event.target.value)} />
    </Modal>
  );
};

export default RejectFeatureRequestDialog;
