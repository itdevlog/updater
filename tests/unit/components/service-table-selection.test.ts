import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ServiceTable } from "@/components/services/ServiceTable";
import { I18nProvider } from "@/lib/i18n/client";
import { getMessages, type Messages } from "@/lib/i18n/config";
import { DEFAULT_SERVER_DETAIL_QUERY } from "@/lib/views/server-detail-state";
import type { ServiceListRow } from "@/lib/views/server-detail";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));

const ROW: ServiceListRow = {
  id: "svc-1",
  serverId: "srv-1",
  type: "git",
  name: "repo",
  identifier: "/srv/repo",
  path: "/srv/repo",
  state: "enabled",
  previousState: null,
  status: "ok",
  currentVersion: "abc",
  availableVersion: null,
  updateAvailable: false,
  lastCheckedAt: 1_000,
  lastAppliedAt: null,
  lastError: null,
  createdAt: 1_000,
  updatedAt: 1_000,
};

describe("ServiceTable bulk selection UI", () => {
  it("renders reachable per-row, select-all and bulk action controls", () => {
    const Provider = I18nProvider as unknown as ComponentType<{
      locale: "en";
      messages: Messages;
    }>;
    const html = renderToStaticMarkup(
      createElement(
        Provider,
        { locale: "en", messages: getMessages("en") },
        createElement(ServiceTable, {
          serverId: "srv-1",
          serverName: "vps-1",
          rows: [ROW],
          total: 1,
          registryTotal: 1,
          page: 1,
          pageSize: 50,
          query: DEFAULT_SERVER_DETAIL_QUERY,
          timezone: "UTC",
        }),
      ),
    );

    expect(html).toContain("Bulk service selection");
    expect(html).toContain("Select all services on this page");
    expect(html).toContain("Select repo");
    expect(html).toContain("0 of 100 selected");
    expect(html).toContain("Check selected");
    expect(html).toContain("Apply selected");
  });
});
