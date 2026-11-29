import { expect, test } from "@playwright/test";

import { E2E_ADMIN_PASSWORD } from "./env";
import { login } from "./helpers";

test("wrong password is rejected and correct login opens dashboard", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Пароль").fill("wrong");
  await page.getByRole("button", { name: "Войти" }).click();
  await expect(page.getByText("Неверный пароль")).toBeVisible();
  await page.getByLabel("Пароль").fill(E2E_ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Войти" }).click();
  await expect(page).toHaveURL("/");
  await expect(page.locator("#main-content").getByRole("heading", { name: "Обзор" })).toBeVisible();
});

test("dashboard pages require a session", async ({ page }) => {
  await page.goto("/servers");
  await expect(page).toHaveURL(/\/login\?next=%2Fservers/);
  await expect(page.getByRole("button", { name: "Войти" })).toBeVisible();
});

test("repeated wrong passwords are rate limited", async ({ page }) => {
  // A dedicated address keeps this test independent from the successful login
  // above: the limiter is keyed by client IP.
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.42" });
  await page.goto("/login");

  for (let attempt = 0; attempt < 5; attempt += 1) {
    await page.getByLabel("Пароль").fill("wrong");
    const response = page.waitForResponse(
      (candidate) =>
        candidate.url().endsWith("/api/auth/login") && candidate.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Войти" }).click();
    expect((await response).status()).toBe(401);
    await expect(page.getByText("Неверный пароль")).toBeVisible();
  }

  await page.getByLabel("Пароль").fill(E2E_ADMIN_PASSWORD);
  const blocked = page.waitForResponse(
    (candidate) =>
      candidate.url().endsWith("/api/auth/login") && candidate.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Войти" }).click();
  expect((await blocked).status()).toBe(429);
  await expect(page.getByText(/Слишком много попыток|Too many attempts/)).toBeVisible();
  await expect(page).toHaveURL("/login");
});

test("login helper lands on the overview", async ({ page }) => {
  await login(page);
  await expect(page.locator("#main-content").getByRole("heading", { name: "Обзор" })).toBeVisible();
});
