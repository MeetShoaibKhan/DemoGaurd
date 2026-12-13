import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
} from "playwright";
import type { ViewportSize } from "./types.js";
import {
  NETWORK_IDLE_TIMEOUT_MS,
  resolveNavTimeoutMs,
} from "./config.js";

export class BrowserSetupError extends Error {
  override readonly name = "BrowserSetupError";

  constructor(message: string) {
    super(message);
  }
}

export interface BrowserSession {
  browser: Browser;
  context: BrowserContext;
  page: Page;
}

export async function launchBrowser(opts: {
  headed: boolean;
  viewport: ViewportSize;
}): Promise<BrowserSession> {
  let browser: Browser;
  try {
    browser = await chromium.launch({ headless: !opts.headed });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (
      /Executable doesn't exist|browserType\.launch|chromium/i.test(message)
    ) {
      throw new BrowserSetupError(
        "Chromium is not installed. Run: npx playwright install chromium",
      );
    }
    throw new BrowserSetupError(`Failed to launch Chromium: ${message}`);
  }

  const context = await browser.newContext({
    viewport: { width: opts.viewport.width, height: opts.viewport.height },
    deviceScaleFactor: 1,
    acceptDownloads: true,
  });
  const page = await context.newPage();
  return { browser, context, page };
}

export async function navigateToTarget(
  page: Page,
  url: string,
): Promise<Buffer> {
  const navTimeout = resolveNavTimeoutMs();
  try {
    await page.goto(url, {
      timeout: navTimeout,
      waitUntil: "domcontentloaded",
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new BrowserSetupError(
      `Could not reach ${url}. Is the app running? (${message})`,
    );
  }

  try {
    await page.waitForLoadState("networkidle", {
      timeout: NETWORK_IDLE_TIMEOUT_MS,
    });
  } catch {
    // Many SPAs never reach networkidle; swallow and continue.
  }

  return page.screenshot({ type: "png" });
}

export async function closeBrowser(session: BrowserSession): Promise<void> {
  try {
    await session.context.close();
  } catch (err) {
    console.error(
      `Warning: failed to close browser context: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
  try {
    await session.browser.close();
  } catch (err) {
    console.error(
      `Warning: failed to close browser: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
}
