import type { Page } from "@playwright/test";

export async function openScanTools(page: Page, group: string, toolbar = "Scanning controls") {
  const bar = page.getByRole("region", { name: toolbar, exact: true });
  const button = bar.getByRole("button", { name: group, exact: true });
  if (await button.getAttribute("aria-expanded") !== "true") await button.click();
  return bar.getByRole("region", { name: group, exact: true });
}
