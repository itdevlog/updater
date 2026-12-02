import { expect } from "@playwright/test";
import { SEEDED } from "./runtime";
import { apiGet, apiPost, jobCount, login, test, waitForJob } from "./support";

test("global services filters live in the URL and Back restores the previous view", async ({
  page,
}) => {
  await login(page);
  await page.goto("/services");

  await expect(page.getByText("Страница 1 из 2")).toBeVisible();

  await page.getByLabel("Статус обновления").selectOption("update_available");
  await page.getByRole("button", { name: "Применить фильтры" }).click();
  await expect(page).toHaveURL(/updateStatus=update_available/);
  await expect(
    page.locator('[data-slot="table-body"]').getByText("Доступно обновление").first(),
  ).toBeVisible();

  const filteredUrl = page.url();
  await page.getByLabel("Тип", { exact: true }).selectOption("git");
  await page.getByRole("button", { name: "Применить фильтры" }).click();
  await expect(page).toHaveURL(/type=git/);
  await expect(page).toHaveURL(/updateStatus=update_available/);

  await page.goBack();
  await expect(page).toHaveURL(filteredUrl);
  await page.goBack();
  await expect(page).toHaveURL(/\/services$/);
});

test("global services pagination keeps its query and supports page two", async ({ page }) => {
  await login(page);
  await page.goto("/services?sort=service&order=desc");

  await page.getByRole("link", { name: "Вперёд" }).click();
  await expect(page).toHaveURL(/page=2/);
  await expect(page).toHaveURL(/sort=service/);
  await expect(page.getByText("Страница 2 из 2")).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(/\/services\?sort=service&order=desc/);
});

test("bulk API reports created, skipped, unsupported and failed per item", async ({ page }) => {
  await login(page);

  const gitPreview = await apiGet(page, `/api/services/${SEEDED.services.bulkGit}/preview`);
  const systemdPreview = await apiGet(page, `/api/services/${SEEDED.services.bulkSystemd}/preview`);
  expect(gitPreview.ok()).toBe(true);
  expect(systemdPreview.ok()).toBe(true);
  const git = (await gitPreview.json()) as {
    serviceUpdatedAt: number;
    commandPlanHash: string;
  };
  const systemd = (await systemdPreview.json()) as {
    serviceUpdatedAt: number;
    commandPlanHash: string;
  };

  const response = await apiPost(page, "/api/services/bulk", {
    action: "apply",
    ids: [
      SEEDED.services.bulkGit,
      SEEDED.services.bulkSystemd,
      SEEDED.services.bulkDisabled,
      SEEDED.services.bulkContainer,
      SEEDED.services.bulkMissing,
      "missing-service-id",
    ],
    confirmations: [
      {
        id: SEEDED.services.bulkGit,
        serviceUpdatedAt: git.serviceUpdatedAt,
        commandPlanHash: git.commandPlanHash,
      },
      {
        id: SEEDED.services.bulkSystemd,
        serviceUpdatedAt: systemd.serviceUpdatedAt,
        commandPlanHash: systemd.commandPlanHash,
      },
    ],
  });
  expect(response.ok()).toBe(true);
  const body = (await response.json()) as {
    batchId: string | null;
    items: Array<{ id: string; outcome: string; code?: string; jobId?: string }>;
  };
  const outcomes = Object.fromEntries(body.items.map((item) => [item.id, item.outcome]));
  expect(outcomes[SEEDED.services.bulkGit]).toBe("created");
  expect(outcomes[SEEDED.services.bulkSystemd]).toBe("created");
  expect(outcomes[SEEDED.services.bulkDisabled]).toBe("skipped");
  expect(outcomes[SEEDED.services.bulkContainer]).toBe("unsupported");
  expect(outcomes[SEEDED.services.bulkMissing]).toBe("unsupported");
  expect(outcomes["missing-service-id"]).toBe("failed");
  expect(body.batchId).not.toBeNull();

  const jobIds = body.items.flatMap((item) => (item.jobId === undefined ? [] : [item.jobId]));
  expect(jobIds).toHaveLength(2);
  for (const jobId of jobIds) {
    await waitForJob(page, jobId, ["succeeded", "failed", "cancelled", "interrupted"]);
  }
});

test("bulk apply from the server table shows created, skipped and unsupported counts", async ({
  page,
}) => {
  await login(page);
  await page.goto(`/servers/${SEEDED.liveServerId}?tab=services&pageSize=100`);

  for (const name of [
    "bulk-git",
    "bulk-systemd.service",
    "bulk-container",
    "bulk-missing.service",
    "bulk-disabled",
  ]) {
    await page.getByRole("checkbox", { name: `Выбрать ${name}` }).check();
  }

  await expect(page.getByText("Выбрано 5 из 100")).toBeVisible();
  await page.getByRole("button", { name: "Применить выбранные" }).click();
  await expect(page.getByRole("heading", { name: "Подтверждение применения" })).toBeVisible();

  await expect(
    page.getByText("Отдельные контейнеры доступны только для чтения и не могут быть обновлены."),
  ).toBeVisible();
  await expect(
    page.getByText("Сервис отсутствует на сервере и не может быть применён."),
  ).toBeVisible();
  await expect(page.getByText("Включите сервис перед применением.")).toBeVisible();

  await page.getByRole("button", { name: "Поставить в очередь" }).click();
  const result = page.getByTestId("bulk-result");
  await expect(result).toBeVisible();
  await expect(result.getByText(/Создано: 2/)).toBeVisible();
  await expect(result.getByText(/Пропущено: 1/)).toBeVisible();
  await expect(result.getByText(/Не поддерживается: 2/)).toBeVisible();
  await expect(result.getByText(/Ошибка: 0/)).toBeVisible();

  await expect
    .poll(
      async () =>
        (await jobCount(page, { serverId: SEEDED.liveServerId, status: "queued" })) +
        (await jobCount(page, { serverId: SEEDED.liveServerId, status: "running" })),
      { timeout: 40_000 },
    )
    .toBe(0);
});
