import { readFileSync } from "node:fs";

import { expect, type Page } from "@playwright/test";

import { E2E_ADMIN_PASSWORD, E2E_SSH_INFO_PATH, type E2eSshInfo } from "./env";

export function sshInfo(): E2eSshInfo {
  return JSON.parse(readFileSync(E2E_SSH_INFO_PATH, "utf8")) as E2eSshInfo;
}

export function uniqueSuffix(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Logs in through the real form; the dictionary defaults to Russian. */
export async function login(page: Page, password: string = E2E_ADMIN_PASSWORD): Promise<void> {
  await page.goto("/login");
  await page.getByLabel(/Пароль|Password/).fill(password);
  await page.getByRole("button", { name: /Войти|Sign in/ }).click();
  await expect(page).toHaveURL("/");
}

export interface AddServerOptions {
  name: string;
  host: string;
  port: number;
  username: string;
}

/**
 * Adds a server through the UI, including the TOFU probe and fingerprint
 * confirmation. The caller must already be logged in.
 */
export async function addServer(page: Page, options: AddServerOptions): Promise<void> {
  await page.goto("/servers");
  await page.getByRole("button", { name: /Добавить сервер|Add server/ }).click();

  const dialog = page.getByRole("dialog");
  await dialog.getByLabel(/^Имя$|^Name$/).fill(options.name);
  await dialog.getByLabel(/^Хост$|^Host$/).fill(options.host);
  await dialog.getByLabel(/^Порт$|^Port$/).fill(String(options.port));
  await dialog.getByLabel(/^Пользователь$|^Username$/).fill(options.username);

  await dialog.getByRole("button", { name: /Проверить SSH|Check SSH/ }).click();
  await expect(page.getByText(/Подтверждение ключа хоста SSH|Confirm SSH host key/)).toBeVisible();
  await page.getByRole("button", { name: /Подтвердить и сохранить|Confirm and save/ }).click();

  await expect(
    page.getByRole("button", { name: /Подтвердить и сохранить|Confirm and save/ }),
  ).toBeHidden();
  await expect(page.getByRole("link", { name: options.name, exact: true })).toBeVisible();
}

/** Reloads until the predicate sees what the background worker wrote. */
export async function reloadUntil(
  page: Page,
  predicate: () => Promise<boolean>,
  timeout = 60_000,
): Promise<void> {
  await expect
    .poll(
      async () => {
        await page.reload();
        return predicate();
      },
      { timeout, intervals: [500, 1_000, 2_000] },
    )
    .toBe(true);
}
