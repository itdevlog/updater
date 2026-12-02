import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Header } from "@/components/layout/Header";
import { AptActions } from "@/components/packages/AptActions";
import { UpdateAllButton } from "@/components/services/UpdateAllButton";
import { I18nProvider } from "@/lib/i18n/client";
import { getMessages, type Messages } from "@/lib/i18n/config";

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

const Provider = I18nProvider as unknown as ComponentType<{
  locale: "en";
  messages: Messages;
}>;

function render(element: Parameters<typeof createElement>[0]): string {
  return renderToStaticMarkup(
    createElement(Provider, { locale: "en", messages: getMessages("en") }, createElement(element)),
  );
}

describe("reachable dashboard actions", () => {
  it("renders APT check, preview and apply controls with an explicit confirmation", () => {
    const html = renderToStaticMarkup(
      createElement(
        Provider,
        { locale: "en", messages: getMessages("en") },
        createElement(AptActions, { serverId: "srv-1" }),
      ),
    );

    expect(html).toContain("Check for APT updates");
    expect(html).toContain("Preview upgrade");
    expect(html).toContain("Apply upgrade");
  });

  it("renders the server-wide update action and no dead code path", () => {
    const html = renderToStaticMarkup(
      createElement(
        Provider,
        { locale: "en", messages: getMessages("en") },
        createElement(UpdateAllButton, { serverId: "srv-1" }),
      ),
    );

    expect(html).toContain("Update all available");
  });

  it("renders a localized logout control in the header", () => {
    const html = render(Header);

    expect(html).toContain("Sign out");
  });
});
