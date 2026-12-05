"use client";

import { AxiosError } from "axios";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useState } from "react";
import { Button, Checkbox, RadioGroup, StatusPill } from "@/design/ui";
import useFormat from "@/i18n/useFormat";
import axiosReq from "@/lib/axios";

type Mark = "PRESENT" | "ABSENT";
type Mode = "each" | "absentOnly";

/** Roll-call problems the panel explains itself (messages `classAttendance.rollCall.errors`). */
const KNOWN_ERRORS = ["ATTENDANCE_ROLL_CALL_NOT_NOW", "ATTENDANCE_ROLL_CALL_INCOMPLETE", "ATTENDANCE_ROLL_CALL_NOT_ROLL_CALL"] as const;
type RollCallError = (typeof KNOWN_ERRORS)[number];
const isKnownError = (code: unknown): code is RollCallError => KNOWN_ERRORS.includes(code as RollCallError);

/**
 * The teacher's roll call in a roll-call class (owner brief, 5 Dec 2026). Two ways to take it: mark
 * each student Present or Absent, or start with everyone present and tick only who is absent. Both
 * send every student; students on approved leave are shown and left out. Taken again the same day,
 * it changes what differs (the class keeps a trail).
 */
const RollCallPanel = ({
  baseUrl,
  detail,
  onSaved,
  onError,
}: {
  baseUrl?: string;
  detail: ClassSessionDetail;
  onSaved: (detail: ClassSessionDetail) => void;
  onError: (error: AxiosError<ApiError>) => void;
}) => {
  const t = useTranslations("classAttendance.rollCall");
  const format = useFormat();
  const onRoll = useMemo(() => detail.students.filter((row) => row.status !== "LEAVE"), [detail.students]);
  const onLeave = detail.students.filter((row) => row.status === "LEAVE");
  const [mode, setMode] = useState<Mode>("absentOnly");
  const [marks, setMarks] = useState<Record<string, Mark>>({});
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");

  // Start from the marks already taken, if any.
  useEffect(() => {
    const taken: Record<string, Mark> = {};
    for (const row of onRoll) {
      if (row.record?.status === "PRESENT" || row.record?.status === "ABSENT") taken[row.person.id] = row.record.status;
    }
    setMarks(taken);
  }, [onRoll]);

  if (detail.mode !== "ROLL_CALL") return null;

  const nameOf = (row: ClassRosterRow) => {
    const roll = row.person.roll_no && /^\d+$/.test(row.person.roll_no) ? format.number(Number(row.person.roll_no)) : row.person.roll_no;
    return roll ? `${roll}. ${row.person.full_name}` : row.person.full_name;
  };
  // "Everyone present": an unticked student is Present.
  const markOf = (id: string): Mark | undefined => (mode === "absentOnly" ? (marks[id] === "ABSENT" ? "ABSENT" : "PRESENT") : marks[id]);
  const marked = onRoll.filter((row) => markOf(row.person.id)).length;
  const absent = onRoll.filter((row) => markOf(row.person.id) === "ABSENT").length;
  const complete = marked === onRoll.length && onRoll.length > 0;

  const save = async () => {
    setSaving(true);
    setProblem("");
    try {
      const body = { marks: onRoll.map((row) => ({ student_id: row.person.id, status: markOf(row.person.id) })) };
      const response = await axiosReq.post<ApiResponse<ClassSessionDetail>>(`${baseUrl}/attendance/sessions/${detail.slot_id}/${detail.date}/roll-call`, body);
      if (response.data?.payload) onSaved(response.data.payload);
    } catch (error) {
      const data = (error as AxiosError<ApiError>).response?.data;
      if (data && isKnownError(data.code)) setProblem(t(`errors.${data.code}`));
      else onError(error as AxiosError<ApiError>);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section aria-labelledby="roll-call-heading" className="flex flex-col gap-3 rounded-input border border-border bg-canvas p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="roll-call-heading" className="text-body font-semibold text-ink">
          {t("title")}
        </h3>
        <StatusPill tone={detail.roll_call_taken ? "success" : "warning"}>{detail.roll_call_taken ? t("taken") : t("notTaken")}</StatusPill>
      </div>

      {!detail.can_take_roll_call ? (
        <p className="text-body-sm text-ink-muted">{detail.roll_call_taken ? t("closedTaken") : t("closedNotTaken")}</p>
      ) : (
        <>
          <RadioGroup
            legend={t("how")}
            name={`roll-call-mode-${detail.slot_id}`}
            inline
            value={mode}
            onChange={(value) => setMode(value as Mode)}
            options={[
              { value: "absentOnly", label: t("modeAbsentOnly") },
              { value: "each", label: t("modeEach") },
            ]}
          />
          <p className="text-caption text-ink-muted">{mode === "absentOnly" ? t("modeAbsentOnlyHint") : t("modeEachHint")}</p>

          {onRoll.length === 0 ? (
            <p className="text-body-sm text-ink-muted">{t("noStudents")}</p>
          ) : (
            <ul className="flex flex-col divide-y divide-border" aria-label={t("listLabel")}>
              {onRoll.map((row) => {
                const name = nameOf(row);
                return (
                  <li key={row.person.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    {mode === "absentOnly" ? (
                      <Checkbox
                        label={name}
                        hint={markOf(row.person.id) === "ABSENT" ? t("absent") : t("present")}
                        checked={marks[row.person.id] === "ABSENT"}
                        onChange={(event) => setMarks((current) => ({ ...current, [row.person.id]: event.target.checked ? "ABSENT" : "PRESENT" }))}
                      />
                    ) : (
                      <RadioGroup
                        legend={name}
                        name={`roll-call-${row.person.id}`}
                        inline
                        value={marks[row.person.id] ?? null}
                        onChange={(value) => setMarks((current) => ({ ...current, [row.person.id]: value as Mark }))}
                        options={[
                          { value: "PRESENT", label: t("present") },
                          { value: "ABSENT", label: t("absent") },
                        ]}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {onLeave.length > 0 ? (
            <p className="text-caption text-ink-muted">{t("onLeave", { names: onLeave.map((row) => row.person.full_name).join(", ") })}</p>
          ) : null}
          {problem ? (
            <p role="alert" className="text-body-sm text-danger">
              {problem}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-body-sm text-ink-muted">
              {complete
                ? t("summary", { present: marked - absent, absent })
                : t("marked", { marked, total: onRoll.length })}
            </span>
            <Button size="sm" disabled={!complete || saving} loading={saving} onClick={() => void save()}>
              {detail.roll_call_taken ? t("saveChanges") : t("save")}
            </Button>
          </div>
        </>
      )}
    </section>
  );
};

export default RollCallPanel;
