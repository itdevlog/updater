import { expect } from "@playwright/test";
import { SEEDED } from "./runtime";
import {
  apiGet,
  apiPost,
  jobCount,
  login,
  resetMock,
  setScenario,
  test,
  waitForJob,
  waitForServiceJob,
} from "./support";

test("running job from the previous process becomes interrupted and is not retried", async ({
  page,
}) => {
  await login(page);

  const response = await page.request.get(`/api/jobs/${SEEDED.interruptedJobId}`);
  expect(response.ok()).toBe(true);
  const body = (await response.json()) as { job?: { status?: string } };
  expect(body.job?.status).toBe("interrupted");

  await page.goto("/jobs?status=interrupted");
  await expect(page.getByRole("row", { name: new RegExp(SEEDED.interruptedJobId) })).toBeVisible();
  await expect(
    page.getByRole("row", { name: new RegExp(SEEDED.interruptedJobId) }).getByText("Прервано"),
  ).toBeVisible();

  expect(await jobCount(page, { status: "running" })).toBe(0);
  expect(await jobCount(page, { status: "interrupted" })).toBe(1);
});

test("job filters use the URL and preserve batch context", async ({ page }) => {
  await login(page);

  await page.goto("/jobs?status=failed");
  await expect(page.getByRole("row", { name: /job-seed-failed/ })).toBeVisible();
  await expect(page.getByRole("row", { name: /job-seed-succeeded/ })).toHaveCount(0);

  await page.goto(`/jobs?batchId=${SEEDED.batchId}`);
  await expect(page).toHaveURL(new RegExp(`batchId=${SEEDED.batchId}`));
  await expect(page.getByRole("row", { name: /job-batch-a/ })).toBeVisible();
  await expect(page.getByRole("row", { name: /job-batch-b/ })).toBeVisible();
});

test("a queued apply can be cancelled while a running apply cannot", async ({ page }) => {
  await login(page);
  await resetMock("stable");
  await setScenario("stable", "slow-check");

  const checkResponse = await apiPost(page, `/api/services/${SEEDED.services.git}/check`);
  expect(checkResponse.ok()).toBe(true);
  const checkBody = (await checkResponse.json()) as { job?: { id?: string } };
  const checkId = checkBody.job?.id;
  expect(checkId).toBeTruthy();
  await waitForJob(page, String(checkId), ["running"]);

  const previewResponse = await apiGet(
    page,
    `/api/services/${SEEDED.services.bulkSystemd}/preview`,
  );
  expect(previewResponse.ok()).toBe(true);
  const preview = (await previewResponse.json()) as {
    serviceUpdatedAt?: number;
    commandPlanHash?: string;
  };

  const applyResponse = await apiPost(page, `/api/services/${SEEDED.services.bulkSystemd}/apply`, {
    serviceUpdatedAt: preview.serviceUpdatedAt,
    commandPlanHash: preview.commandPlanHash,
  });
  expect(applyResponse.ok()).toBe(true);
  const applyBody = (await applyResponse.json()) as {
    outcome?: string;
    job?: { id?: string };
  };
  expect(applyBody.outcome).toBe("created");
  const applyId = String(applyBody.job?.id);
  await waitForJob(page, applyId, ["queued"]);

  await page.goto("/jobs?status=queued");
  const row = page.getByRole("row", { name: new RegExp(applyId) });
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "Отменить" }).click();
  await waitForJob(page, applyId, ["cancelled"]);
  await page.goto("/jobs");
  await expect(
    page.getByRole("row", { name: new RegExp(applyId) }).getByText("Отменено"),
  ).toBeVisible();

  const terminalCancel = await apiPost(page, `/api/jobs/${applyId}/cancel`);
  expect(terminalCancel.status()).toBe(409);

  const checkCancel = await apiPost(page, `/api/jobs/${String(checkId)}/cancel`);
  expect(checkCancel.ok()).toBe(true);
  await waitForJob(page, String(checkId), ["cancelled", "failed", "succeeded"]);

  await setScenario("stable", "slow-apply");
  const runningPreview = await apiGet(page, `/api/services/${SEEDED.services.compose}/preview`);
  expect(runningPreview.ok()).toBe(true);
  const runningBody = (await runningPreview.json()) as {
    serviceUpdatedAt?: number;
    commandPlanHash?: string;
  };
  const runningApply = await apiPost(page, `/api/services/${SEEDED.services.compose}/apply`, {
    serviceUpdatedAt: runningBody.serviceUpdatedAt,
    commandPlanHash: runningBody.commandPlanHash,
  });
  expect(runningApply.ok()).toBe(true);
  const runningApplyBody = (await runningApply.json()) as { job?: { id?: string } };
  const runningApplyId = String(runningApplyBody.job?.id);
  await waitForJob(page, runningApplyId, ["running"]);

  const runningCancel = await apiPost(page, `/api/jobs/${runningApplyId}/cancel`);
  expect(runningCancel.status()).toBe(409);
  const runningError = (await runningCancel.json()) as { error?: { code?: string } };
  expect(runningError.error?.code).toBe("JOB_NOT_CANCELLABLE");
  await waitForJob(page, runningApplyId, ["succeeded"], 40_000);

  await setScenario("stable", "default");
  const applies = await jobCount(page, {
    serviceId: SEEDED.services.bulkSystemd,
    kind: "apply",
  });
  expect(applies).toBe(1);
  const cancelledCheck = await waitForServiceJob(page, SEEDED.services.git, "check", [
    "cancelled",
    "failed",
    "succeeded",
  ]);
  expect(cancelledCheck.id).toBeTruthy();
});
