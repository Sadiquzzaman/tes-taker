import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import sidebarList from "./sidebarList";

/** Issue #365: Help was in the menu with no page behind it, so every role got "page not found". */
describe("menu pages", () => {
  it("has a page in app/ for every menu item", () => {
    const routes = [...new Set(sidebarList.map((item) => item.route))];
    const missing = routes.filter((route) => !existsSync(`${process.cwd()}/app${route}/page.tsx`));
    expect(missing).toEqual([]);
  });
});
