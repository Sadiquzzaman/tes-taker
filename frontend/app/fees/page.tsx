import { getTranslations } from "next-intl/server";
import FeesPage from "@/component/Fees/FeesPage";
import PageLayout from "@/component/Layout";

/** Monthly fee collection (5 Dec 2026). */
export default async function Fees() {
  const t = await getTranslations("fees");
  return (
    <PageLayout route="/fees" subText={t("title")}>
      <FeesPage />
    </PageLayout>
  );
}
