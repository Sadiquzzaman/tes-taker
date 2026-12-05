import { getTranslations } from "next-intl/server";
import { cookies } from "next/headers";
import SidebarNav from "@/component/Dashboard/SidebarNav";
import { menuContextFrom, visibleCategories, visibleMenuItems } from "@/utils/visibleMenu";

/** The sidebar links for the signed-in role, folded into groups (shown by AppShell in the sidebar and the phone menu). */
const Sidebar = async ({ activeRoute }: { activeRoute: string }) => {
  const cookieStore = await cookies();
  const t = await getTranslations();
  const context = menuContextFrom((name) => cookieStore.get(name)?.value);

  return (
    <div className="flex flex-col gap-1 py-2">
      {visibleCategories(context).map((category) => {
        const items = visibleMenuItems(context, category);

        if (items.length === 0) return null;

        return (
          <div key={category} className="flex flex-col gap-0.5">
            <p className="px-3 pb-1 pt-4 text-caption font-medium uppercase tracking-wide text-ink-muted">
              {t(`nav.category.${category}`)}
            </p>
            <SidebarNav items={items} activeRoute={activeRoute} />
          </div>
        );
      })}
    </div>
  );
};

export default Sidebar;
