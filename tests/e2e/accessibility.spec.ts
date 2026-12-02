import { expect } from "@playwright/test";
import { login, test } from "./support";

test("keyboard-only users can open a dialog and toggle a table row", async ({ page }) => {
  await login(page);
  await page.goto("/servers");

  await page.getByRole("button", { name: "Добавить сервер" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByLabel("Имя")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();

  await page.goto(`/servers/srv-live?tab=services&pageSize=100`);
  const rowCheckbox = page.getByRole("checkbox", { name: /^Выбрать (?!все)/ }).first();
  await rowCheckbox.focus();
  await rowCheckbox.press("Space");
  await expect(page.getByText(/Выбрано 1 из 100/)).toBeVisible();
});

test("page does not scroll horizontally at 1280x720, 768x1024 or 200% zoom", async ({ page }) => {
  await login(page);

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/services");
  await expectNoPageOverflow(page);

  await page.setViewportSize({ width: 768, height: 1024 });
  await page.goto("/servers");
  await expectNoPageOverflow(page);

  const tableOverflow = await page.evaluate(() => {
    const element = document.querySelector("[data-slot='table-container']");
    return element === null ? null : getComputedStyle(element).overflowX;
  });
  expect(tableOverflow).toBe("auto");

  // Browser zoom at 200% halves the CSS viewport. Playwright cannot toggle the
  // native zoom level, so the equivalent 640x720 CSS viewport is used.
  await page.setViewportSize({ width: 640, height: 720 });
  await page.goto("/services");
  await expectNoPageOverflow(page);
});

test("visible text meets WCAG AA contrast in light and dark themes", async ({ page }) => {
  await login(page);
  await page.goto("/services");

  for (const theme of ["light", "dark"] as const) {
    await page.getByRole("button", { name: "Переключить тему" }).click();
    const option = page.getByRole("menuitemradio", {
      name: theme === "light" ? "Светлая" : "Тёмная",
    });
    await option.waitFor();
    // Menu items animate on open; dispatching the click avoids a stability race.
    await option.dispatchEvent("click");
    await expect(page.locator("html")).toHaveClass(theme === "dark" ? /dark/ : /^(?!.*dark)/);

    const failures = await page.evaluate(measureContrast);
    expect(failures, `contrast failures in ${theme} theme`).toEqual([]);
  }
});

test("skip link and navigation landmarks are present", async ({ page }) => {
  await login(page);
  await page.goto("/");

  await page.keyboard.press("Tab");
  const skipLink = page.getByRole("link", { name: "Перейти к содержимому" });
  await expect(skipLink).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#main-content$/);
  await expect(page.locator("main#main-content")).toBeFocused();

  await expect(page.getByRole("navigation", { name: "Основная навигация" })).toBeVisible();
});

async function expectNoPageOverflow(page: import("@playwright/test").Page): Promise<void> {
  const sizes = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(sizes.scrollWidth).toBeLessThanOrEqual(sizes.clientWidth + 1);
}

/**
 * Runs inside the browser. Colors may be rgb(), oklch() or color(), so a
 * canvas is used as the normalizer before WCAG relative luminance is computed.
 */
function measureContrast(): string[] {
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });

  if (context === null) {
    return ["canvas context unavailable"];
  }

  const toRgb = (color: string): [number, number, number, number] | null => {
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = "rgba(0,0,0,0)";
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    const pixel = context.getImageData(0, 0, 1, 1).data;
    return [pixel[0] ?? 0, pixel[1] ?? 0, pixel[2] ?? 0, (pixel[3] ?? 0) / 255];
  };

  const background = (element: Element): [number, number, number, number] | null => {
    let current: Element | null = element;
    while (current !== null) {
      const rgb = toRgb(getComputedStyle(current).backgroundColor);
      if (rgb !== null && rgb[3] > 0.5) {
        return rgb;
      }
      current = current.parentElement;
    }
    return null;
  };

  const channel = (value: number): number => {
    const normalized = value / 255;
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  };
  const luminance = ([r, g, b]: [number, number, number, number]): number =>
    0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);

  const failures: string[] = [];
  const elements = Array.from(document.querySelectorAll("h1, h2, p, td, th, label, a, span"));
  let checked = 0;

  for (const element of elements) {
    const text = (element.textContent ?? "").trim();
    if (text.length === 0 || element.children.length > 0) {
      continue;
    }

    const style = getComputedStyle(element);
    if (style.visibility === "hidden" || style.display === "none" || Number(style.opacity) === 0) {
      continue;
    }
    const box = element.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) {
      continue;
    }

    const foreground = toRgb(style.color);
    const behind = background(element);
    if (foreground === null || behind === null || foreground[3] < 0.5) {
      continue;
    }

    const lighter = Math.max(luminance(foreground), luminance(behind));
    const darker = Math.min(luminance(foreground), luminance(behind));
    const ratio = (lighter + 0.05) / (darker + 0.05);
    const size = Number.parseFloat(style.fontSize);
    const weight = Number.parseInt(style.fontWeight, 10);
    const large = size >= 24 || (size >= 18.66 && weight >= 700);
    const required = large ? 3 : 4.5;

    checked += 1;
    if (ratio + 0.01 < required) {
      failures.push(
        `${element.tagName}.${style.color} on ${String(behind)} ratio ${ratio.toFixed(2)}`,
      );
    }
    if (checked >= 120) {
      break;
    }
  }

  return failures;
}
