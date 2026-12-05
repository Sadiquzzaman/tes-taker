"use client";

import { useTranslations } from "next-intl";
import { Card, Link } from "@/design/ui";
import useEntitlements from "@/hooks/api/subscription/useEntitlements";
import useFormat from "@/i18n/useFormat";
import { HELP_GUIDES, type HelpAskWho, type HelpAudience } from "@/utils/helpGuides";

/** A page in the person's menu, with the plan feature(s) it needs. */
export interface HelpMenuPage {
  route: string;
  feature?: string | string[];
}

/**
 * The Help page's guides (issue #365): the steps for this person's role, each linking to its page,
 * their account, and who to ask. A step whose page isn't in their menu, or whose plan feature is
 * off, is left out, by the same rule as the sidebar (SidebarNav).
 */
const HelpGuides = ({ audience, askWho, pages }: { audience: HelpAudience; askWho: HelpAskWho; pages: HelpMenuPage[] }) => {
  const t = useTranslations("help");
  const format = useFormat();
  const { entitlements, loading } = useEntitlements();

  const featureOn = (feature: string | string[]) => (Array.isArray(feature) ? feature : [feature]).some((key) => entitlements?.features?.[key]);
  const open = (route: string) =>
    pages.some((page) => page.route === route && (!page.feature || (entitlements ? featureOn(page.feature) : !loading)));

  const steps = HELP_GUIDES[audience].filter((step) => open(step.route));

  return (
    <div className="flex flex-col gap-4">
      <Card title={t(`guide.${audience}.title`)} description={t(`guide.${audience}.intro`)}>
        {steps.length === 0 ? (
          <p className="text-body-sm text-ink-muted">{t("noSteps")}</p>
        ) : (
          <ol className="flex flex-col gap-4">
            {steps.map((step, index) => (
              <li key={step.key} className="flex gap-3">
                <span
                  aria-hidden="true"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary-soft text-body-sm font-semibold text-primary"
                >
                  {format.number(index + 1)}
                </span>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <Link href={step.route} variant="plain" className="text-body font-semibold text-primary">
                    {t(`steps.${step.key}.title`)}
                  </Link>
                  <p className="text-body-sm text-ink-muted">{t(`steps.${step.key}.body`)}</p>
                </div>
              </li>
            ))}
          </ol>
        )}
      </Card>

      {open("/account") ? (
        <Card title={t("account.title")}>
          <p className="text-body-sm text-ink-muted">
            {t.rich("account.body", { link: (chunks) => <Link href="/account">{chunks}</Link> })}
          </p>
        </Card>
      ) : null}

      <Card title={t("stuck.title")}>
        <p className="text-body-sm text-ink-muted">
          {askWho === "features" && open("/features")
            ? t.rich("stuck.features", { link: (chunks) => <Link href="/features">{chunks}</Link> })
            : t(`stuck.${askWho === "features" ? "none" : askWho}`)}
        </p>
      </Card>
    </div>
  );
};

export default HelpGuides;
