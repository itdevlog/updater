import { expect, test } from "@playwright/test";

import { login } from "./helpers";

test("the dashboard switches between Russian and English", async ({ page }) => {
  await login(page);

  await expect(page.locator("#main-content").getByRole("heading", { name: "Обзор" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Серверы", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Переключить язык" }).click();
  await page.getByRole("menuitemradio", { name: "English" }).click();

  await expect(
    page.locator("#main-content").getByRole("heading", { name: "Overview" }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Servers", exact: true })).toBeVisible();

  await page.reload();
  await expect(
    page.locator("#main-content").getByRole("heading", { name: "Overview" }),
  ).toBeVisible();
});
