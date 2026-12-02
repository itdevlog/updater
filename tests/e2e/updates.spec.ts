import { expect, type Page } from "@playwright/test";
import { SEEDED } from "./runtime";
import { jobCount, login, setScenario, test, waitForServiceJob } from "./support";

async function openService(page: Page, id: string): Promise<void> {
  await page.goto(`/services/${id}`);
  await expect(page.getByRole("button", { name: "Проверить сейчас" })).toBeVisible();
}

test("check, preview, apply, live log and SSE reconnect", async ({ page }) => {
  await login(page);
  await setScenario("stable", "default");
  await openService(page, SEEDED.services.git);

  await page.getByRole("button", { name: "Проверить сейчас" }).click();
  const check = await waitForServiceJob(page, SEEDED.services.git, "check", [
    "succeeded",
    "failed",
    "interrupted",
  ]);
  expect(check.status).toBe("succeeded");
  await page.reload();
  await expect(page.getByText("Доступно обновление").first()).toBeVisible();

  await setScenario("stable", "slow-apply");
  await page.getByRole("button", { name: "Применить обновление" }).click();
  await expect(page.getByRole("heading", { name: "Подтверждение применения" })).toBeVisible();
  await expect(page.getByText("Предварительные проверки")).toBeVisible();
  await expect(page.getByText("Изменяющие команды").first()).toBeVisible();
  await expect(page.getByText("git -C '/srv/live-app' pull --ff-only")).toBeVisible();
  await expect(page.getByText("Откат не предусмотрен", { exact: false }).first()).toBeVisible();
  await page.getByRole("button", { name: "Поставить в очередь" }).click();
  await expect(page.getByText("Задание поставлено в очередь.").first()).toBeVisible();
  await page.getByRole("link", { name: "Открыть задание" }).click();
  await expect(page).toHaveURL(/\/jobs\/[A-Za-z0-9_-]+/);

  await expect(page.getByText(/В реальном времени|Переподключение…/)).toBeVisible();

  await page.context().setOffline(true);
  await expect(page.getByText(/Переподключение…|Нет связи/)).toBeVisible();
  await page.context().setOffline(false);

  await expect(page.getByText("Fast-forward")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("Завершено").first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("Успешно").first()).toBeVisible();

  const applies = await jobCount(page, {
    serviceId: SEEDED.services.git,
    kind: "apply",
  });
  expect(applies).toBe(1);
});

test("successful pull with a failed build is reported as a warning without retry", async ({
  page,
}) => {
  await login(page);
  await setScenario("stable", "fail-build");
  await openService(page, SEEDED.services.badBuild);

  await page.getByRole("button", { name: "Применить обновление" }).click();
  await page.getByRole("button", { name: "Поставить в очередь" }).click();
  await expect(page.getByText("Задание поставлено в очередь.").first()).toBeVisible();
  await page.getByRole("link", { name: "Открыть задание" }).click();

  await expect(page.getByText("Сборка завершилась с ошибкой. Файлы уже обновлены.")).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByText("Ошибка").first()).toBeVisible();
  await expect(page.getByText("Подтверждено").first()).toBeVisible();

  await page.waitForTimeout(2_000);
  const applies = await jobCount(page, {
    serviceId: SEEDED.services.badBuild,
    kind: "apply",
  });
  expect(applies).toBe(1);
  await setScenario("stable", "default");
});

test("SSH disconnect during apply records phase/remoteChange and does not retry", async ({
  page,
}) => {
  await login(page);
  await setScenario("stable", "disconnect");
  await openService(page, SEEDED.services.slowApply);

  await page.getByRole("button", { name: "Применить обновление" }).click();
  await page.getByRole("button", { name: "Поставить в очередь" }).click();
  await expect(page.getByText("Задание поставлено в очередь.").first()).toBeVisible();
  await page.getByRole("link", { name: "Открыть задание" }).click();

  await expect(
    page.getByText(/Не удалось (подключиться к серверу по SSH|обновить репозиторий)\./),
  ).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("Возможно").first()).toBeVisible();
  await expect(page.getByText("Изменение").first()).toBeVisible();

  await page.waitForTimeout(2_000);
  const applies = await jobCount(page, {
    serviceId: SEEDED.services.slowApply,
    kind: "apply",
  });
  expect(applies).toBe(1);
  await setScenario("stable", "default");
});
