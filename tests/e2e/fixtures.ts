import { test as base, expect, type Page } from "@playwright/test";
import { copy } from "../../src/shared/copy/copy";
export type { Page, APIRequestContext } from "@playwright/test";

// Keep existing flows focused on their own behavior while preserving the real sign-in state.
export async function bypassProfile(page: Page) {
  await page.route("**/api/me", async (route) => {
    try {
      const response = await route.fetch();
      if (!response.ok()) return route.fulfill({ json: { signed_in: false, profile_needed: false } });
      const body = await response.json();
      return route.fulfill({ response, json: { ...body, profile_needed: false } });
    } catch {
      return route.fulfill({ json: { signed_in: false, profile_needed: false } });
    }
  });
}
// The mock solve doc has plan questions, so it asks how to solve first. These specs cover the guided path.
export async function pickGuidedSolve(page: Page) {
  const guided = page.locator("[data-solve-choice]").getByRole("button", { name: copy.solveGuided });
  await page.addLocatorHandler(guided, () => guided.click());
}
export const test = base.extend({
  page: async ({ page }, provide) => {
    await bypassProfile(page);
    await pickGuidedSolve(page);
    await provide(page);
  },
});
export { expect };
