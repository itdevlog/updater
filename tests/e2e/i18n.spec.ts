import { expect } from "@playwright/test";
import { apiPatch, login, test } from "./support";

test("RU and EN dictionaries render fully and the choice persists", async ({ page }) => {
  await login(page, "ru");
  await page.goto("/servers");
  await expect(page.getByRole("heading", { name: "Серверы" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Основная навигация" })).toBeVisible();

  await page.getByRole("button", { name: "English" }).click();
  await expect(page.getByRole("heading", { name: "Servers" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Primary navigation" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Jobs" })).toBeVisible();

  const text = (await page.locator("body").innerText()).toLowerCase();
  expect(text).not.toContain("serverdetail.");
  expect(text).not.toContain("servers.columns");
  expect(text).not.toContain("nav.");

  await page.reload();
  await expect(page.getByRole("heading", { name: "Servers" })).toBeVisible();

  await page.getByRole("button", { name: "Русский" }).click();
  await expect(page.getByRole("heading", { name: "Серверы" })).toBeVisible();

  const response = await apiPatch(page, "/api/settings", { locale: "ru" });
  expect(response.ok()).toBe(true);
});

test("light and dark themes apply and persist across reloads", async ({ page }) => {
  await login(page);
  await page.goto("/");

  await page.getByRole("button", { name: "Переключить тему" }).click();
  await page.getByRole("menuitemradio", { name: "Тёмная" }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);

  await page.reload();
  await expect(page.locator("html")).toHaveClass(/dark/);

  await page.getByRole("button", { name: "Переключить тему" }).click();
  await page.getByRole("menuitemradio", { name: "Светлая" }).click();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
});

test("navigation adapts at desktop and tablet widths", async ({ page }) => {
  await login(page);

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/servers");
  await expect(page.getByRole("navigation", { name: "Основная навигация" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Мобильная навигация" })).toBeHidden();

  await page.setViewportSize({ width: 768, height: 1024 });
  await page.reload();
  await expect(page.getByRole("navigation", { name: "Основная навигация" })).toBeHidden();
  await expect(page.getByRole("navigation", { name: "Мобильная навигация" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Серверы" })).toBeVisible();
});
