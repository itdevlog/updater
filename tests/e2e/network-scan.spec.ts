import { expect } from "@playwright/test";
import { MOCK_STABLE_PORT } from "./runtime";
import { apiPatch, login, mockState, test } from "./support";

test("network scan discovers the local mock SSH port and only fills the manual form", async ({
  page,
}) => {
  await login(page);
  const configured = await apiPatch(page, "/api/settings", {
    scanNetworks: [{ cidr: "127.0.0.1/32", port: MOCK_STABLE_PORT }],
  });
  expect(configured.ok()).toBe(true);

  await page.goto("/servers");
  await page.getByRole("button", { name: "Добавить сервер" }).click();
  await page.getByRole("tab", { name: "Поиск в сети" }).click();
  await page.getByRole("button", { name: "Сканировать" }).click();

  await expect(page.getByText("Найденные хосты")).toBeVisible();
  const selectCandidate = page.getByRole("button", {
    name: `Выбрать 127.0.0.1:${MOCK_STABLE_PORT}`,
  });
  await expect(selectCandidate).toBeVisible();

  const beforeSelect = await mockState("stable");
  await selectCandidate.click();

  await expect(page.getByRole("tab", { name: "Вручную" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByLabel("Имя")).toHaveValue("127.0.0.1");
  await expect(page.getByLabel("Хост")).toHaveValue("127.0.0.1");
  await expect(page.getByLabel("Порт")).toHaveValue(String(MOCK_STABLE_PORT));

  const afterSelect = await mockState("stable");
  expect(afterSelect.authAttempts).toBe(beforeSelect.authAttempts);
});
