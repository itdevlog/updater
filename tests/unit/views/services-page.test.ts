import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import ServicesPage from "@/app/(dashboard)/services/page";
import { ServiceTable } from "@/components/services/ServiceTable";
import { getDb, type Database } from "@/lib/db";
import { createServer } from "@/lib/db/repositories/servers";
import { updateServiceCheck, upsertDiscoveredService } from "@/lib/db/repositories/services";
import type { ServiceCandidate } from "@/lib/domain/service";
import { getMessages } from "@/lib/i18n/config";
import { I18nProvider } from "@/lib/i18n/client";

const SECRET = "s".repeat(32);
const MIGRATIONS_DIR = path.resolve(process.cwd(), "drizzle");
const CONFIRMED = `SHA256:${"a".repeat(43)}`;

const state = vi.hoisted(() => ({
  cookies: new Map<string, string>(),
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      state.cookies.has(name) ? { name, value: state.cookies.get(name) } : undefined,
    set: (name: string, value: string) => {
      state.cookies.set(name, value);
    },
  }),
  headers: async () => new Headers(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));

vi.mock("next/link", async () => {
  const react = await import("react");
  return {
    default: ({
      href,
      children,
      ...props
    }: {
      href: string | { pathname?: string };
      children?: React.ReactNode;
    }) =>
      react.createElement(
        "a",
        { href: typeof href === "string" ? href : String(href), ...props },
        children,
      ),
  };
});

const gitCandidate = (name: string, repoPath: string): ServiceCandidate => ({
  type: "git",
  name,
  identifier: repoPath,
  path: repoPath,
  config: {
    repoPath,
    branch: "main",
    remote: "origin",
    buildCommand: null,
    restartCommand: null,
    restartKind: null,
    systemdUnit: null,
    composeProject: null,
  },
});

let dataDir: string;
let db: Database;

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "updater-services-page-"));
  const keysDir = path.join(dataDir, "keys");
  fs.mkdirSync(keysDir, { mode: 0o700 });

  process.env.ADMIN_PASSWORD = "admin-password-123";
  process.env.SESSION_SECRET = SECRET;
  process.env.DATABASE_PATH = path.join(dataDir, "updater.db");
  process.env.KEYS_DIR = keysDir;
  process.env.MIGRATIONS_DIR = MIGRATIONS_DIR;
  process.env.TRUST_PROXY = "false";
  process.env.COOKIE_SECURE = "false";

  db = getDb();
  const server = createServer(db, {
    name: "page-server",
    host: "192.0.2.50",
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: CONFIRMED,
  });
  const service = upsertDiscoveredService(
    db,
    server.id,
    gitCandidate("page-service", "/srv/page-service"),
    1_000,
  ).service;
  updateServiceCheck(
    db,
    service.id,
    {
      status: "update_available",
      currentVersion: "old",
      availableVersion: "new",
      updateAvailable: true,
      details: {},
    },
    2_000,
  );
});

beforeEach(() => {
  state.cookies.clear();
  state.cookies.set("updater_locale", "en");
});

afterAll(() => {
  try {
    db.$client.close();
  } catch {
    // The shared connection may already be closed by a failing test.
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function findElement(
  node: unknown,
  type: unknown,
): React.ReactElement<Record<string, unknown>> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, type);
      if (found !== null) return found;
    }
    return null;
  }
  if (!React.isValidElement(node)) {
    return null;
  }
  if (node.type === type) {
    return node as React.ReactElement<Record<string, unknown>>;
  }

  return findElement((node.props as { children?: unknown }).children, type);
}

function containsFunction(value: unknown): boolean {
  if (typeof value === "function") return true;
  if (Array.isArray(value)) return value.some(containsFunction);
  if (value !== null && typeof value === "object") {
    return Object.values(value as Record<string, unknown>).some(containsFunction);
  }

  return false;
}

async function pageTree(searchParams: Record<string, string>) {
  return ServicesPage({ searchParams: Promise.resolve(searchParams) });
}

describe("global services page boundary", () => {
  it("passes only serializable data to the client ServiceTable", async () => {
    const tree = await pageTree({
      updateStatus: "update_available",
      sort: "service",
      page: "1",
      pageSize: "100",
    });
    const table = findElement(tree, ServiceTable);

    expect(table).not.toBeNull();
    expect(containsFunction(table?.props)).toBe(false);
    expect(table?.props.global).not.toHaveProperty("hrefFor");
    expect(table?.props.global).toMatchObject({
      query: {
        updateStatus: "update_available",
        sort: "service",
        page: 1,
        pageSize: 100,
      },
      resetHref: "/services",
    });
    expect(table?.props.pageSize).toBe(100);
  });

  it("renders an out-of-range page as a page-empty state, not a misleading page label", async () => {
    const tree = await pageTree({ page: "999", pageSize: "50" });
    const table = findElement(tree, ServiceTable);
    expect(table).not.toBeNull();

    const tableProps = table?.props as unknown as React.ComponentProps<typeof ServiceTable>;
    const providerProps = {
      locale: "en",
      messages: getMessages("en"),
    } as React.ComponentProps<typeof I18nProvider>;
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        providerProps,
        React.createElement(ServiceTable, tableProps),
      ),
    );

    expect(html).toContain("Page 999 is out of range");
    expect(html).not.toContain("Page 999 of 1");
  });
});
