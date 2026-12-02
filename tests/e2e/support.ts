import { expect, test as base, type APIResponse, type Page } from "@playwright/test";
import { E2E_ADMIN_PASSWORD, E2E_BASE_URL, MOCK_CONTROL_URL } from "./runtime";

export type MockScenarioName =
  "default" | "slow-check" | "slow-apply" | "fail-build" | "disconnect";

let ipCounter = 100;

function nextClientIp(): string {
  ipCounter += 1;
  const third = Math.floor(ipCounter / 250);
  const fourth = ipCounter % 250;
  return `10.${third}.${fourth}.10`;
}

/**
 * Every test gets its own synthetic client IP. The app runs with TRUST_PROXY
 * only inside E2E so the login/mutation/probe rate limiters are exercised
 * per-test instead of sharing one process-wide bucket.
 */
export const test = base.extend({
  context: async ({ context }, provide) => {
    await context.setExtraHTTPHeaders({ "x-forwarded-for": nextClientIp() });
    await provide(context);
  },
});

export interface MockState {
  fingerprint: string;
  authAttempts: number;
  scenario: string;
  commands: string[];
}

export async function login(page: Page, locale: "ru" | "en" = "ru"): Promise<void> {
  await page.context().addCookies([{ name: "updater_locale", value: locale, url: E2E_BASE_URL }]);
  await page.goto("/login");

  const passwordLabel = locale === "ru" ? "Пароль" : "Password";
  const submitLabel = locale === "ru" ? "Войти" : "Sign in";

  await page.getByLabel(passwordLabel).fill(E2E_ADMIN_PASSWORD);
  await page.getByRole("button", { name: submitLabel }).click();
  await expect(page).toHaveURL(new RegExp(`${escapeRegex(E2E_BASE_URL)}/?$`));
}

export async function setScenario(
  instance: "stable" | "rotor",
  scenario: MockScenarioName,
): Promise<void> {
  await control("/scenario", { instance, scenario });
}

export async function resetMock(instance: "stable" | "rotor" = "stable"): Promise<void> {
  await control("/reset", { instance });
}

export async function rotateMockHostKey(instance: "stable" | "rotor" = "rotor"): Promise<string> {
  const body = await control("/rotate", { instance });
  return String(body.fingerprint);
}

export async function mockState(instance: "stable" | "rotor" = "stable"): Promise<MockState> {
  const response = await fetch(`${MOCK_CONTROL_URL}/state?instance=${instance}`);
  if (!response.ok) {
    throw new Error(`Mock state failed: HTTP ${response.status}`);
  }
  return (await response.json()) as MockState;
}

export async function apiGet(page: Page, path: string): Promise<APIResponse> {
  return page.request.get(path);
}

export async function apiPost(page: Page, path: string, data?: unknown): Promise<APIResponse> {
  return page.request.post(path, {
    data,
    headers: { Origin: E2E_BASE_URL },
  });
}

export async function apiPatch(page: Page, path: string, data: unknown): Promise<APIResponse> {
  return page.request.patch(path, {
    data,
    headers: { Origin: E2E_BASE_URL },
  });
}

export async function waitForJob(
  page: Page,
  jobId: string,
  statuses: readonly string[],
  timeoutMs = 40_000,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  let last: Record<string, unknown> = {};

  while (Date.now() < deadline) {
    const response = await page.request.get(`/api/jobs/${encodeURIComponent(jobId)}`);
    if (response.ok()) {
      const body = (await response.json()) as { job?: Record<string, unknown> };
      last = body.job ?? {};
      if (statuses.includes(String(last.status))) {
        return last;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  throw new Error(
    `Job ${jobId} did not reach ${statuses.join("/")}; last state: ${JSON.stringify(last)}`,
  );
}

export async function waitForServiceJob(
  page: Page,
  serviceId: string,
  kind: string,
  statuses: readonly string[],
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + 30_000;
  let last: Record<string, unknown> = {};

  while (Date.now() < deadline) {
    const response = await page.request.get(
      `/api/jobs?kind=${encodeURIComponent(kind)}&pageSize=100`,
    );
    if (response.ok()) {
      const body = (await response.json()) as { jobs?: Array<Record<string, unknown>> };
      // The public job list filter intentionally does not expose serviceId;
      // filter the returned DTOs by the service that this test owns.
      const job = body.jobs?.find((entry) => entry.serviceId === serviceId);
      if (job !== undefined) {
        last = job;
        if (statuses.includes(String(job.status))) {
          return job;
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  throw new Error(
    `Service ${serviceId} ${kind} job did not reach ${statuses.join("/")}; last: ${JSON.stringify(last)}`,
  );
}

export async function jobCount(page: Page, query: Record<string, string>): Promise<number> {
  const { serviceId, ...serverQuery } = query;
  const params = new URLSearchParams({ ...serverQuery, pageSize: "100" });
  const response = await page.request.get(`/api/jobs?${params.toString()}`);
  if (!response.ok()) {
    throw new Error(`Job count failed: HTTP ${response.status()}`);
  }
  const body = (await response.json()) as {
    jobs?: Array<{ serviceId?: string | null }>;
    total?: number;
  };
  if (serviceId === undefined) {
    return Number(body.total ?? 0);
  }
  return (body.jobs ?? []).filter((job) => job.serviceId === serviceId).length;
}

async function control(
  path: string,
  data: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const response = await fetch(`${MOCK_CONTROL_URL}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const body = (await response.json()) as Record<string, unknown>;
  if (!response.ok) {
    throw new Error(`Mock control ${path} failed: HTTP ${response.status} ${JSON.stringify(body)}`);
  }
  return body;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
