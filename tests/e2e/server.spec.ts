import { expect, test } from "@playwright/test";

import { addServer, login, sshInfo, uniqueSuffix } from "./helpers";

test.describe.configure({ mode: "serial" });

test.beforeEach(async ({ page }) => {
  await login(page);
});

test("adds a server only after confirming the SSH fingerprint", async ({ page }) => {
  const suffix = uniqueSuffix();
  const name = `E2E ${suffix}`;
  const { port, fingerprint } = sshInfo();

  await addServer(page, {
    name,
    host: "127.0.0.1",
    port,
    username: `e2e${suffix}`,
  });

  await expect(page.getByRole("row", { name: new RegExp(name) })).toContainText(
    `127.0.0.1:${port}`,
  );

  await page.getByRole("link", { name, exact: true }).click();
  await page
    .getByRole("navigation", { name: "Вкладки сервера" })
    .getByRole("link", { name: "Настройки" })
    .click();

  await expect(page.getByText(fingerprint, { exact: true })).toBeVisible();
});

test("a mismatched host key blocks the scan connection", async ({ page, baseURL }) => {
  const suffix = uniqueSuffix();
  const { port } = sshInfo();

  const create = await page.request.post("/api/servers", {
    headers: { origin: baseURL ?? "" },
    data: {
      name: `Mismatch ${suffix}`,
      host: "127.0.0.1",
      port,
      username: `bad${suffix}`,
      keyFile: "e2e_id_ed25519",
      hostKeyFingerprint: `SHA256:${"A".repeat(43)}`,
    },
  });
  expect(create.status()).toBe(201);
  const created = (await create.json()) as { server: { id: string } };

  const scan = await page.request.post(`/api/servers/${created.server.id}/scan`, {
    headers: { origin: baseURL ?? "" },
  });
  expect(scan.status()).toBe(202);
  const scanBody = (await scan.json()) as { job: { id: string } };

  await expect
    .poll(
      async () => {
        const response = await page.request.get(`/api/jobs/${scanBody.job.id}`);
        const body = (await response.json()) as { job: { status: string } };
        return body.job.status;
      },
      { timeout: 30_000 },
    )
    .toBe("failed");

  const failed = await page.request.get(`/api/jobs/${scanBody.job.id}`);
  const failedBody = (await failed.json()) as { job: { errorCode: string | null } };
  expect(failedBody.job.errorCode).toBe("HOST_KEY_MISMATCH");
});
