import { cookies } from "next/headers";
import { getTranslations } from "next-intl/server";
import HelpGuides from "@/component/Help/HelpGuides";
import PageLayout from "@/component/Layout";
import { PageHeader } from "@/design/ui";
import { helpAskWho, helpAudience } from "@/utils/helpGuides";
import { menuContextFrom, visibleCategories, visibleMenuItems } from "@/utils/visibleMenu";

/** Help (issue #365): how-to guides for the signed-in person's role, linking only to pages in their menu. */
export default async function HelpPage() {
  const t = await getTranslations("help");
  const cookieStore = await cookies();
  const context = menuContextFrom((name) => cookieStore.get(name)?.value);
  const audience = helpAudience(context);
  const pages = visibleCategories(context)
    .flatMap((category) => visibleMenuItems(context, category))
    .map(({ route, feature }) => ({ route, feature }));

  return (
    <PageLayout route="/help" subText={t("title")}>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 pb-8">
        <PageHeader title={t("title")} description={t("intro")} />
        <HelpGuides audience={audience} askWho={helpAskWho(audience, context)} pages={pages} />
      </div>
    </PageLayout>
  );
}
