import { expect, test } from "@playwright/test";

import { addServer, login, reloadUntil, sshInfo, uniqueSuffix } from "./helpers";

test.describe.configure({ mode: "serial" });

test("scan finds services, check reports an update, apply streams logs, bulk check runs", async ({
  page,
}) => {
  await login(page);

  const suffix = uniqueSuffix();
  const name = `Lifecycle ${suffix}`;
  const { port } = sshInfo();

  await addServer(page, {
    name,
    host: "127.0.0.1",
    port,
    username: `life${suffix}`,
  });

  await page.getByRole("link", { name, exact: true }).click();
  await expect(page).toHaveURL(/\/servers\/[^/?]+$/);
  const serverUrl = page.url();

  await page.getByRole("button", { name: "Сканировать", exact: true }).click();
  await expect
    .poll(
      async () => {
        await page.goto(`${serverUrl}?tab=found`);
        return page.getByRole("cell", { name: "sample-app", exact: true }).count();
      },
      { timeout: 60_000, intervals: [500, 1_000, 2_000] },
    )
    .toBeGreaterThan(0);

  for (const serviceName of ["sample-app", "sample.service"]) {
    const row = page
      .getByRole("row")
      .filter({ has: page.getByRole("cell", { name: serviceName, exact: true }) });
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "Включить", exact: true }).click();
    await expect(row).toBeHidden();
  }

  await page.goto(`${serverUrl}?tab=services`);
  await page.getByRole("link", { name: "sample-app", exact: true }).click();
  await expect(page.getByRole("heading", { name: "sample-app", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Проверить", exact: true }).click();
  await reloadUntil(page, async () =>
    page
      .getByText("Доступно обновление", { exact: true })
      .first()
      .isVisible()
      .catch(() => false),
  );

  await page.getByRole("button", { name: "Обновить", exact: true }).click();
  await expect(page.getByText("Автоматического отката нет.")).toBeVisible();
  await expect(page.getByText("Recreate containers")).toBeVisible();
  const confirm = page.getByRole("button", { name: "Подтвердить обновление", exact: true });
  await expect(confirm).toBeEnabled();
  await confirm.click();

  await expect(page.getByText("Обновление запущено.")).toBeVisible();
  await page.getByRole("link", { name: "Открыть задания", exact: true }).click();
  await expect(page).toHaveURL(/\/jobs\/[\w-]+$/);

  const log = page.getByTestId("job-log");
  await expect(log).toContainText("Pull images", { timeout: 30_000 });
  await expect(log).toContainText("Recreate containers", { timeout: 30_000 });
  await expect(log).toContainText("Started", { timeout: 30_000 });
  await expect(page.getByText("Успешно").first()).toBeVisible({ timeout: 30_000 });

  await page.goto(`${serverUrl}?tab=services`);
  await expect(page.getByRole("link", { name: "sample.service", exact: true })).toBeVisible();
  await page.getByRole("checkbox", { name: "Выбор" }).first().click();
  await page.getByRole("button", { name: "Проверить выбранные", exact: true }).click();
  await expect(page).toHaveURL(/batchId=/);

  await reloadUntil(page, async () =>
    page
      .getByText("2 из 2 завершено", { exact: true })
      .first()
      .isVisible()
      .catch(() => false),
  );
  await expect(page.getByText("Проверка", { exact: true }).first()).toBeVisible();
});
