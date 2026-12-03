import { expect } from "@playwright/test";
import { E2E_BASE_URL, SEEDED } from "./runtime";
import { apiGet, apiPost, login, mockState, resetMock, rotateMockHostKey, test } from "./support";

test("servers list shows the seeded twenty-server fleet and client-side search", async ({
  page,
}) => {
  await login(page);
  await page.goto("/servers");

  await expect(page.getByText("20 серверов")).toBeVisible();
  await expect(page.getByRole("row")).toHaveCount(21);

  await page.getByLabel("Поиск серверов").fill("Live Host");
  await expect(page.getByText("1 сервер")).toBeVisible();
  await expect(page.getByRole("row")).toHaveCount(2);

  await page.getByLabel("Поиск серверов").fill("no-such-server");
  await expect(
    page.getByText("Нет серверов, подходящих под поиск и фильтр по тегу."),
  ).toBeVisible();
});

test("host-key probe stops before publickey authentication", async ({ page }) => {
  await resetMock("stable");
  await login(page);

  const before = await mockState("stable");
  const response = await apiPost(page, "/api/servers/probe", {
    host: "127.0.0.1",
    port: 2301,
    username: "probe-only",
  });
  expect(response.status()).toBe(200);
  const body = (await response.json()) as { fingerprint?: string };
  expect(body.fingerprint).toMatch(/^SHA256:/);

  const after = await mockState("stable");
  expect(after.authAttempts).toBe(before.authAttempts);
  expect(after.fingerprint).toBe(body.fingerprint);
});

test("probe, confirm, scan and enable a discovered service", async ({ page }) => {
  await resetMock("stable");
  await login(page);
  await page.goto("/servers");

  await page.getByRole("button", { name: "Добавить сервер" }).click();
  await page.getByLabel("Имя").fill("E2E Scan Host");
  await page.getByLabel("Хост").fill("127.0.0.1");
  await page.getByLabel("Порт").fill("2301");
  await page.getByLabel("SSH-пользователь").fill("e2e");

  const beforeProbe = await mockState("stable");
  await page.getByRole("button", { name: "Проверить host key" }).click();
  await expect(page.getByText("Подтверждение SSH host key")).toBeVisible();
  await expect(page.getByText(beforeProbe.fingerprint).first()).toBeVisible();

  const afterProbe = await mockState("stable");
  expect(afterProbe.authAttempts).toBe(beforeProbe.authAttempts);

  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Подтвердить и сохранить" }).click();
  await expect(page.getByRole("link", { name: "E2E Scan Host", exact: true })).toBeVisible();

  const href = await page
    .getByRole("link", { name: "E2E Scan Host", exact: true })
    .getAttribute("href");
  expect(href).not.toBeNull();
  const serverId = String(href).split("/").pop() as string;

  await page.goto(`/servers/${serverId}`);
  await page.getByRole("button", { name: "Сканировать сервисы" }).click();
  await expect(page.getByText("Задание поставлено в очередь.")).toBeVisible();

  await expect
    .poll(
      async () => {
        const response = await page.request.get(
          `/api/jobs?serverId=${encodeURIComponent(serverId)}&kind=scan&pageSize=50`,
        );
        const body = (await response.json()) as { jobs?: Array<{ status?: string }> };
        return body.jobs?.[0]?.status;
      },
      { timeout: 30_000 },
    )
    .toBe("succeeded");

  await page.getByRole("link", { name: "Найдено", exact: true }).click();
  await expect(page.getByText("uptime-agent.service", { exact: true })).toBeVisible();

  await page
    .getByRole("row", { name: /uptime-agent\.service/ })
    .getByRole("link", { name: "Открыть сервис" })
    .click();
  await expect(page.getByRole("heading", { name: "uptime-agent.service" })).toBeVisible();

  await page.getByRole("button", { name: "Включить" }).click();
  await expect(page.getByText("Включён", { exact: true }).first()).toBeVisible();
});

test("adds a server with password authentication without echoing the password", async ({
  page,
}) => {
  await resetMock("stable");
  await login(page);
  await page.goto("/servers");

  await page.getByRole("button", { name: "Добавить сервер" }).click();
  await page.getByLabel("Имя").fill("E2E Password Host");
  await page.getByLabel("Хост").fill("127.0.0.1");
  await page.getByLabel("Порт").fill("2301");
  await page.getByLabel("SSH-пользователь").fill("e2e-pw");
  await page.getByLabel("Аутентификация").selectOption("password");

  const passwordInput = page.getByLabel("SSH-пароль");
  await expect(passwordInput).toHaveAttribute("type", "password");
  await passwordInput.fill("e2e-password");

  const beforeProbe = await mockState("stable");
  await page.getByRole("button", { name: "Проверить host key" }).click();
  await expect(page.getByText("Подтверждение SSH host key")).toBeVisible();
  const afterProbe = await mockState("stable");
  expect(afterProbe.authAttempts).toBe(beforeProbe.authAttempts);

  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Подтвердить и сохранить" }).click();
  await expect(page.getByRole("link", { name: "E2E Password Host", exact: true })).toBeVisible();

  const href = await page
    .getByRole("link", { name: "E2E Password Host", exact: true })
    .getAttribute("href");
  const serverId = String(href).split("/").pop() as string;
  const response = await apiGet(page, `/api/servers/${serverId}`);
  const bodyText = await response.text();
  expect(response.status()).toBe(200);
  expect(bodyText).toContain('"authMethod":"password"');
  expect(bodyText).toContain('"hasPassword":true');
  expect(bodyText).not.toContain("passwordEncrypted");
  expect(bodyText).not.toContain("e2e-password");

  await page.goto(`/servers/${serverId}?tab=settings`);
  await expect(page.getByText("Пароль", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Хранится в зашифрованном виде")).toBeVisible();
  await expect(page.locator("body")).not.toContainText("e2e-password");
});

test("host key mismatch blocks jobs and rotation requires a new confirmation", async ({ page }) => {
  await login(page);
  await page.goto(`/servers/${SEEDED.rotatingServerId}`);
  await expect(page.getByText("Host key подтверждён").first()).toBeVisible();

  await rotateMockHostKey("rotor");

  await page.getByRole("button", { name: "Сканировать сервисы" }).click();
  await expect
    .poll(
      async () => {
        const response = await page.request.get(
          `/api/jobs?serverId=${SEEDED.rotatingServerId}&kind=scan&pageSize=50`,
        );
        const body = (await response.json()) as {
          jobs?: Array<{ status?: string; errorCode?: string | null }>;
        };
        return `${body.jobs?.[0]?.status}:${body.jobs?.[0]?.errorCode}`;
      },
      { timeout: 30_000 },
    )
    .toBe("failed:HOST_KEY_MISMATCH");

  await page.reload();
  await expect(page.getByText("Несовпадение host key").first()).toBeVisible();
  await expect(
    page.getByText("Несовпадение host key блокирует подключения", { exact: false }),
  ).toBeVisible();

  await page.goto(`/servers/${SEEDED.rotatingServerId}?tab=settings`);
  await page.getByRole("button", { name: "Проверить или ротировать host key" }).click();
  await page.getByRole("button", { name: "Проверить host key" }).click();
  await expect(page.getByText("Подтверждение SSH host key")).toBeVisible();
  await expect(page.getByText("Ключ отличается от сохранённого.", { exact: false })).toBeVisible();

  await page.getByRole("checkbox").check();
  const confirmResponse = page.waitForResponse(
    (response) => response.url().endsWith("/confirm") && response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Подтвердить и сохранить" }).click();
  expect((await confirmResponse).ok()).toBe(true);
  await expect(page.getByText("Подтверждение SSH host key")).toBeHidden();

  await page.reload();
  await expect(page.getByText("Host key подтверждён").first()).toBeVisible();
  await expect(page.getByText("Несовпадение host key блокирует подключения")).toHaveCount(0);
});

test("server detail services filters keep their state in the URL", async ({ page }) => {
  await login(page);
  await page.goto(`/servers/${SEEDED.liveServerId}?tab=services`);

  await page.getByLabel("Состояние", { exact: true }).selectOption("enabled");
  await page.getByLabel("Тип", { exact: true }).selectOption("git");
  await page.getByRole("button", { name: "Применить фильтры" }).click();

  await expect(page).toHaveURL(/tab=services/);
  await expect(page).toHaveURL(/state=enabled/);
  await expect(page).toHaveURL(/type=git/);
  await expect(page.getByRole("row", { name: /bulk-git/ })).toBeVisible();
  await expect(page.getByRole("row", { name: /standalone/ })).toHaveCount(0);

  await page.goBack();
  await expect(page).toHaveURL(`/servers/${SEEDED.liveServerId}?tab=services`);
});

test("API probe rejects an unsafe host before opening a connection", async ({ page }) => {
  await login(page);
  const response = await apiPost(page, "/api/servers/probe", {
    host: "evil.example.com; rm -rf /",
    port: 22,
    username: "deploy",
  });
  expect(response.status()).toBe(400);
  expect(E2E_BASE_URL).toBe("http://127.0.0.1:3100");
});
