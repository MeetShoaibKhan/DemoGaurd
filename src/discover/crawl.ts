import type { Page } from "playwright";
import { CLICK_SETTLE_MS } from "../config.js";
import {
  inventoryPage,
  waitForInteractiveContent,
  type PageInventory,
} from "./inventory.js";
import {
  isDestructiveName,
  looksLikeNavName,
  normalizeUrl,
} from "./safety.js";

export interface NavEdge {
  from: string;
  controlName: string;
  toUrl: string;
  toTitle: string;
}

export interface CrawlResult {
  pages: PageInventory[];
  edges: NavEdge[];
}

async function settle(page: Page): Promise<void> {
  await page.waitForTimeout(CLICK_SETTLE_MS);
  try {
    await page.waitForLoadState("domcontentloaded", { timeout: 5000 });
  } catch {
    // ignore
  }
  await waitForInteractiveContent(page);
}

function collectFrontierHrefs(
  inventory: PageInventory,
  origin: string,
  visited: Set<string>,
  queued: Set<string>,
): string[] {
  const next: string[] = [];
  for (const control of inventory.controls) {
    if (control.role !== "link" || !control.href) continue;
    if (isDestructiveName(control.name)) continue;
    const normalized = normalizeUrl(control.href, origin);
    if (!normalized) continue;
    if (visited.has(normalized) || queued.has(normalized)) continue;
    next.push(normalized);
  }
  return next;
}

function findClickableNavTargets(inventory: PageInventory): Array<{
  role: "button" | "tab" | "menuitem";
  name: string;
}> {
  const out: Array<{ role: "button" | "tab" | "menuitem"; name: string }> = [];
  for (const control of inventory.controls) {
    if (control.role !== "button" && control.role !== "tab" && control.role !== "menuitem") {
      continue;
    }
    if (isDestructiveName(control.name)) continue;
    if (control.role === "tab" || looksLikeNavName(control.name)) {
      out.push({ role: control.role, name: control.name });
    }
  }
  return out.slice(0, 5);
}

async function gotoNormalized(
  page: Page,
  url: string,
): Promise<boolean> {
  try {
    await page.goto(url, {
      waitUntil: "domcontentloaded",
      timeout: 30_000,
    });
    await settle(page);
    return true;
  } catch (err) {
    console.error(
      `demoguard discover: failed to navigate to ${url}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return false;
  }
}

export async function crawlSite(opts: {
  page: Page;
  startUrl: string;
  maxPages: number;
}): Promise<CrawlResult> {
  const origin = new URL(opts.startUrl).origin;
  const startNormalized =
    normalizeUrl(opts.startUrl, origin) ?? opts.startUrl;

  const visited = new Set<string>();
  const queued = new Set<string>([startNormalized]);
  const frontier: string[] = [startNormalized];
  const pages: PageInventory[] = [];
  const edges: NavEdge[] = [];

  while (frontier.length > 0 && pages.length < opts.maxPages) {
    const url = frontier.shift();
    if (!url) break;
    queued.delete(url);
    if (visited.has(url)) continue;

    const ok = await gotoNormalized(opts.page, url);
    if (!ok) {
      visited.add(url);
      continue;
    }

    const currentNormalized =
      normalizeUrl(opts.page.url(), origin) ?? url;
    if (visited.has(currentNormalized) && currentNormalized !== url) {
      // Redirected to an already-seen page
      visited.add(url);
      continue;
    }

    visited.add(url);
    visited.add(currentNormalized);

    const inventory = await inventoryPage(opts.page, currentNormalized);
    pages.push(inventory);

    // Enqueue same-origin link hrefs
    for (const href of collectFrontierHrefs(
      inventory,
      origin,
      visited,
      queued,
    )) {
      if (pages.length + frontier.length >= opts.maxPages * 3) break;
      queued.add(href);
      frontier.push(href);

      // Record prospective edge from this page via link name
      const link = inventory.controls.find(
        (c) => c.role === "link" && c.href && normalizeUrl(c.href, origin) === href,
      );
      if (link) {
        // Destination title filled after visit; placeholder for now, updated below when visited
        edges.push({
          from: currentNormalized,
          controlName: link.name,
          toUrl: href,
          toTitle: "",
        });
      }
    }

    // Limited safe clicks for tabs / nav-like buttons (SPA)
    const clickTargets = findClickableNavTargets(inventory);
    for (const target of clickTargets) {
      if (pages.length >= opts.maxPages) break;
      const beforeUrl = normalizeUrl(opts.page.url(), origin) ?? currentNormalized;
      try {
        const locator =
          target.role === "tab"
            ? opts.page.getByRole("tab", { name: target.name })
            : target.role === "menuitem"
              ? opts.page.getByRole("menuitem", { name: target.name })
              : opts.page.getByRole("button", { name: target.name });
        await locator.first().click({ timeout: 2000 });
        await settle(opts.page);
      } catch (err) {
        console.error(
          `demoguard discover: click skipped for "${target.name}": ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        continue;
      }

      const afterUrl =
        normalizeUrl(opts.page.url(), origin) ?? opts.page.url();
      if (afterUrl !== beforeUrl && !visited.has(afterUrl)) {
        const destInventory = await inventoryPage(opts.page, afterUrl);
        visited.add(afterUrl);
        pages.push(destInventory);
        edges.push({
          from: beforeUrl,
          controlName: target.name,
          toUrl: afterUrl,
          toTitle: destInventory.title,
        });
        // Return to the page we were exploring via explicit goto
        await gotoNormalized(opts.page, beforeUrl);
      } else if (afterUrl === beforeUrl) {
        // Same URL — modal/tab content change; do not re-queue
        // Stay on page; inventory already captured for URL key
      }
    }
  }

  // Fill edge titles from visited pages
  const titleByUrl = new Map(pages.map((p) => [p.url, p.title]));
  for (const edge of edges) {
    if (!edge.toTitle) {
      edge.toTitle = titleByUrl.get(edge.toUrl) ?? "";
    }
  }

  // Deduplicate edges by from+controlName+toUrl
  const edgeKeys = new Set<string>();
  const uniqueEdges: NavEdge[] = [];
  for (const edge of edges) {
    const key = `${edge.from}|${edge.controlName}|${edge.toUrl}`;
    if (edgeKeys.has(key)) continue;
    edgeKeys.add(key);
    uniqueEdges.push(edge);
  }

  return { pages, edges: uniqueEdges };
}
