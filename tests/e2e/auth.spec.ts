import { expect } from "@playwright/test";
import { E2E_ADMIN_PASSWORD, E2E_BASE_URL } from "./runtime";
import { login, test } from "./support";

test("wrong password is rejected and correct login opens dashboard", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Пароль").fill("wrong");
  await page.getByRole("button", { name: "Войти" }).click();
  await expect(page.getByText("Неверный пароль")).toBeVisible();
  await page.getByLabel("Пароль").fill(E2E_ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Войти" }).click();
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("heading", { name: "Обзор" })).toBeVisible();
});

test("protected pages redirect and protected APIs return 401 without a session", async ({
  page,
}) => {
  await page.goto("/servers");
  await expect(page).toHaveURL(/\/login\?next=%2Fservers/);

  const api = await page.request.get("/api/servers");
  expect(api.status()).toBe(401);
  const body = (await api.json()) as { error?: { code?: string } };
  expect(body.error?.code).toBe("UNAUTHORIZED");
});

test("logout clears the session cookie", async ({ page }) => {
  await login(page);
  const response = await page.request.post("/api/auth/logout", {
    headers: { Origin: E2E_BASE_URL },
  });
  expect(response.ok()).toBe(true);

  const api = await page.request.get("/api/servers");
  expect(api.status()).toBe(401);
});

test("sixth login attempt is rate limited", async ({ page }) => {
  await page.goto("/login");

  for (let attempt = 0; attempt < 5; attempt += 1) {
    await page.getByLabel("Пароль").fill(`wrong-${attempt}`);
    await page.getByRole("button", { name: "Войти" }).click();
    await expect(page.getByText("Неверный пароль")).toBeVisible();
  }

  await page.getByLabel("Пароль").fill(E2E_ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Войти" }).click();
  await expect(page.getByText("Слишком много попыток входа. Попробуйте позже.")).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
});
