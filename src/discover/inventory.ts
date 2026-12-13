import type { Locator, Page } from "playwright";
import { MAX_CONTROLS_PER_PAGE } from "../config.js";

export type ControlRole =
  | "button"
  | "link"
  | "textbox"
  | "tab"
  | "menuitem"
  | "checkbox";

export interface ControlRef {
  role: ControlRole;
  name: string;
  href?: string;
}

export interface PageInventory {
  url: string;
  title: string;
  controls: ControlRef[];
}

function trimName(name: string): string {
  const cleaned = name.replace(/\s+/g, " ").trim();
  if (cleaned.length <= 120) return cleaned;
  return cleaned.slice(0, 117) + "...";
}

async function isUsable(el: Locator): Promise<boolean> {
  try {
    if (!(await el.isVisible())) return false;
    if (!(await el.isEnabled())) return false;
    const box = await el.boundingBox();
    if (!box || box.width <= 0 || box.height <= 0) return false;
    return true;
  } catch {
    return false;
  }
}

async function resolveName(el: Locator, role: ControlRole): Promise<string> {
  const aria = (await el.getAttribute("aria-label").catch(() => null)) ?? "";
  if (aria.trim()) return trimName(aria);

  if (role === "textbox") {
    const placeholder =
      (await el.getAttribute("placeholder").catch(() => null)) ?? "";
    if (placeholder.trim()) return trimName(placeholder);
    const nameAttr = (await el.getAttribute("name").catch(() => null)) ?? "";
    if (nameAttr.trim()) return trimName(nameAttr);
  }

  const text = (await el.innerText().catch(() => "")) || "";
  if (text.trim()) return trimName(text);

  const title = (await el.getAttribute("title").catch(() => null)) ?? "";
  if (title.trim()) return trimName(title);

  const alt = (await el.getAttribute("alt").catch(() => null)) ?? "";
  if (alt.trim()) return trimName(alt);

  return "";
}

async function collectRole(
  page: Page,
  role: ControlRole,
  locator: Locator,
  seen: Set<string>,
  controls: ControlRef[],
): Promise<void> {
  const count = await locator.count().catch(() => 0);
  const limit = Math.min(count, 40);
  for (let i = 0; i < limit; i++) {
    if (controls.length >= MAX_CONTROLS_PER_PAGE) return;
    const el = locator.nth(i);
    if (!(await isUsable(el))) continue;
    const name = await resolveName(el, role);
    if (!name) continue;

    let href: string | undefined;
    if (role === "link") {
      const rawHref = (await el.getAttribute("href").catch(() => null)) ?? "";
      if (rawHref) {
        try {
          href = new URL(rawHref, page.url()).toString();
        } catch {
          href = rawHref;
        }
      }
    }

    const key = `${role}|${name.toLowerCase()}|${href ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const control: ControlRef = { role, name };
    if (href) {
      control.href = href;
    }
    controls.push(control);
  }
}

/**
 * Wait for a Vite/React (or similar) SPA to hydrate past an empty #root shell.
 */
export async function waitForInteractiveContent(
  page: Page,
  timeoutMs: number = 15_000,
): Promise<void> {
  try {
    await page
      .locator(
        'button, a[href], input, textarea, [role="button"], [role="link"], [role="textbox"]',
      )
      .first()
      .waitFor({ state: "visible", timeout: timeoutMs });
  } catch {
    // Proceed with whatever is on the page.
  }
  try {
    await page.waitForTimeout(500);
  } catch {
    // ignore
  }
}

export async function inventoryPage(
  page: Page,
  normalizedUrl: string,
): Promise<PageInventory> {
  await waitForInteractiveContent(page);

  const title = (await page.title().catch(() => "")) || "";
  const seen = new Set<string>();
  const controls: ControlRef[] = [];

  // Prefer Playwright semantic locators (works under NodeNext without DOM lib).
  await collectRole(page, "button", page.getByRole("button"), seen, controls);
  await collectRole(page, "link", page.getByRole("link"), seen, controls);
  await collectRole(page, "textbox", page.getByRole("textbox"), seen, controls);
  await collectRole(page, "tab", page.getByRole("tab"), seen, controls);
  await collectRole(
    page,
    "menuitem",
    page.getByRole("menuitem"),
    seen,
    controls,
  );
  await collectRole(
    page,
    "checkbox",
    page.getByRole("checkbox"),
    seen,
    controls,
  );

  // Catch email/password inputs that some a11y trees omit as textbox.
  await collectRole(
    page,
    "textbox",
    page.locator(
      'input[type="email"], input[type="password"], input[type="text"], input:not([type]), textarea',
    ),
    seen,
    controls,
  );

  // Catch submit buttons missed by role mapping.
  await collectRole(
    page,
    "button",
    page.locator('button, input[type="submit"], input[type="button"]'),
    seen,
    controls,
  );

  controls.sort((a, b) => {
    const rank = (r: ControlRole): number => {
      switch (r) {
        case "link":
          return 0;
        case "button":
          return 1;
        case "tab":
          return 2;
        case "menuitem":
          return 3;
        case "textbox":
          return 4;
        case "checkbox":
          return 5;
        default:
          return 9;
      }
    };
    return rank(a.role) - rank(b.role);
  });

  return {
    url: normalizedUrl,
    title: title.trim(),
    controls: controls.slice(0, MAX_CONTROLS_PER_PAGE),
  };
}
