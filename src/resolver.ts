import type { Locator, Page } from "playwright";
import type {
  ResolveResult,
  ViewportSize,
} from "./types.js";
import { DOM_LOCATOR_TIMEOUT_MS } from "./config.js";
import { locateWithVlm } from "./vlm.js";

const NOUN_KEYWORDS = [
  "button",
  "link",
  "input",
  "field",
  "textbox",
  "checkbox",
  "tab",
  "menu",
  "icon",
  "modal",
  "toast",
  "heading",
  "label",
] as const;

export type ResolveIntent = "click" | "fill";

function extractQuotedLabels(description: string): string[] {
  const labels: string[] = [];
  const re = /'([^']+)'|"([^"]+)"/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(description)) !== null) {
    const label = match[1] ?? match[2];
    if (label && label.trim().length > 0) {
      labels.push(label.trim());
    }
  }
  return labels;
}

function extractNoun(description: string): string | undefined {
  const lower = description.toLowerCase();
  for (const noun of NOUN_KEYWORDS) {
    if (lower.includes(noun)) {
      return noun;
    }
  }
  return undefined;
}

function extractTestId(description: string): string | undefined {
  const match =
    /data-testid[=:\s]+['"]?([A-Za-z0-9_-]+)/i.exec(description) ??
    /testid[=:\s]+['"]?([A-Za-z0-9_-]+)/i.exec(description);
  return match?.[1];
}

async function isActionable(el: Locator): Promise<boolean> {
  try {
    const visible = await el.isVisible();
    if (!visible) return false;
    const enabled = await el.isEnabled();
    if (!enabled) return false;
    const box = await el.boundingBox();
    if (!box || box.width <= 0 || box.height <= 0) return false;
    return true;
  } catch {
    return false;
  }
}

async function tryLocator(
  locator: Locator,
  timeoutMs: number,
): Promise<Locator | null> {
  try {
    const count = await locator.count();
    if (count === 0) {
      return null;
    }

    if (count > 1) {
      console.error(
        `demoguard debug: locator matched ${count} elements; preferring first visible`,
      );
    }

    const limit = Math.min(count, 8);
    for (let i = 0; i < limit; i++) {
      const candidate = locator.nth(i);
      try {
        await candidate.waitFor({ state: "visible", timeout: timeoutMs });
      } catch {
        continue;
      }
      if (await isActionable(candidate)) {
        return candidate;
      }
    }
    return null;
  } catch {
    return null;
  }
}

function buildClickCandidates(
  page: Page,
  description: string,
  labels: string[],
  noun: string | undefined,
): Locator[] {
  const candidates: Locator[] = [];
  const testId = extractTestId(description);

  for (const label of labels) {
    if (noun === "link") {
      candidates.push(page.getByRole("link", { name: label }));
      candidates.push(page.getByRole("button", { name: label }));
    } else if (noun === "tab") {
      candidates.push(page.getByRole("tab", { name: label }));
      candidates.push(page.getByRole("button", { name: label }));
    } else if (noun === "menu") {
      candidates.push(page.getByRole("menuitem", { name: label }));
      candidates.push(page.getByRole("button", { name: label }));
    } else {
      candidates.push(page.getByRole("button", { name: label }));
      candidates.push(page.getByRole("link", { name: label }));
      candidates.push(page.getByRole("tab", { name: label }));
      candidates.push(page.getByRole("menuitem", { name: label }));
    }
    candidates.push(page.getByText(label, { exact: false }));
    if (noun === "icon" || /icon/i.test(description)) {
      candidates.push(page.getByAltText(label));
      candidates.push(page.getByRole("img", { name: label }));
    }
  }

  if (testId) {
    candidates.push(page.getByTestId(testId));
  }

  if (labels.length === 0) {
    candidates.push(page.getByText(description, { exact: false }));
  }

  return candidates;
}

function buildFillCandidates(
  page: Page,
  description: string,
  labels: string[],
): Locator[] {
  const candidates: Locator[] = [];
  const testId = extractTestId(description);

  for (const label of labels) {
    candidates.push(page.getByLabel(label));
    candidates.push(page.getByPlaceholder(label, { exact: false }));
    candidates.push(page.getByRole("textbox", { name: label }));
  }

  if (testId) {
    candidates.push(page.getByTestId(testId));
  }

  if (labels.length > 0) {
    const label = labels[0] ?? "";
    candidates.push(
      page
        .locator('input[type="text"], input:not([type]), textarea')
        .filter({ has: page.getByText(label, { exact: false }) }),
    );
    candidates.push(
      page
        .locator("label")
        .filter({ hasText: label })
        .locator(
          'xpath=following::input[1] | following::textarea[1] | ..//input | ..//textarea',
        ),
    );
  }

  if (labels.length === 0) {
    candidates.push(page.getByRole("textbox"));
    candidates.push(page.getByText(description, { exact: false }));
  }

  return candidates;
}

export async function resolveDom(
  page: Page,
  description: string,
  intent: ResolveIntent,
): Promise<ResolveResult> {
  const labels = extractQuotedLabels(description);
  const noun = extractNoun(description);
  const candidates =
    intent === "fill"
      ? buildFillCandidates(page, description, labels)
      : buildClickCandidates(page, description, labels, noun);

  for (const candidate of candidates) {
    const el = await tryLocator(candidate, DOM_LOCATOR_TIMEOUT_MS);
    if (el) {
      console.error(`demoguard: resolved via dom — "${description}"`);
      return { method: "dom", element: el };
    }
  }

  return { method: "none" };
}

export async function resolveElement(opts: {
  page: Page;
  description: string;
  intent: ResolveIntent;
  visionEnabled: boolean;
  model: string;
  viewport: ViewportSize;
}): Promise<ResolveResult> {
  const dom = await resolveDom(opts.page, opts.description, opts.intent);
  if (dom.method === "dom") {
    return dom;
  }

  if (!opts.visionEnabled) {
    return { method: "none" };
  }

  return resolveViaVision(opts);
}

export async function resolveViaVision(opts: {
  page: Page;
  description: string;
  model: string;
  viewport: ViewportSize;
}): Promise<ResolveResult> {
  const buf = await opts.page.screenshot({ type: "png" });
  const imageBase64 = buf.toString("base64");
  const result = await locateWithVlm({
    model: opts.model,
    description: opts.description,
    imageBase64,
    viewport: opts.viewport,
  });

  if (!result.ok) {
    return { method: "none" };
  }

  console.error(
    `demoguard: resolved via vision — "${opts.description}" at (${result.coords.x}, ${result.coords.y})`,
  );
  return { method: "vision", coords: result.coords };
}
