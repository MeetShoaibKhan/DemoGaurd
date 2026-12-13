import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright";
import type { ViewportSize } from "../types.js";
import { resolveGoalTimeoutMs, resolveVlmModel } from "../config.js";
import {
  BrowserSetupError,
  closeBrowser,
  launchBrowser,
  navigateToTarget,
} from "../browser.js";
import { loadGoalsFile } from "../yaml-loader.js";
import { preflightOllama } from "../vlm.js";
import { executeGoalWithTimeout } from "../steps.js";
import { crawlSite } from "./crawl.js";
import { emitDiscoveredYaml, goalsContainingTodoValue } from "./emit-yaml.js";
import { proposeGoalsForPage } from "./propose.js";
import {
  goalsFromEdges,
  goalsFromStartPage,
  mergeAndCapGoals,
  type RankedGoal,
} from "./templates.js";

export class DiscoverError extends Error {
  override readonly name = "DiscoverError";
  readonly exitCode: number;

  constructor(message: string, exitCode: number = 2) {
    super(message);
    this.exitCode = exitCode;
  }
}

export interface DiscoverOptions {
  url: string;
  out: string;
  seedGoals?: string;
  maxPages: number;
  maxGoals: number;
  headed: boolean;
  vlm?: string;
  vision: boolean;
  viewport: ViewportSize;
  force: boolean;
}

export interface DiscoverResult {
  outPath: string;
  pageCount: number;
  goalCount: number;
  todoGoals: string[];
  exitCode: number;
}

async function runSeedGoals(
  page: Page,
  seedPath: string,
  opts: {
    visionEnabled: boolean;
    model: string;
    viewport: ViewportSize;
  },
): Promise<void> {
  const config = loadGoalsFile(seedPath);
  const tmpOut = mkdtempSync(join(tmpdir(), "demoguard-seed-"));
  const goalTimeoutMs = resolveGoalTimeoutMs();

  try {
    for (const goal of config.goals) {
      const result = await executeGoalWithTimeout(
        {
          page,
          outDir: tmpOut,
          visionEnabled: opts.visionEnabled,
          model: opts.model,
          viewport: opts.viewport,
        },
        goal,
        goalTimeoutMs,
      );
      if (result.status === "fail") {
        const firstErr =
          result.steps.find((s) => s.error)?.error ?? "seed goal failed";
        throw new DiscoverError(
          `Seed goals failed ("${goal.name}"): ${firstErr}. Aborting discover.`,
          2,
        );
      }
    }
  } finally {
    try {
      rmSync(tmpOut, { recursive: true, force: true });
    } catch (err) {
      console.error(
        `demoguard discover: failed to clean seed artifacts: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}

export async function runDiscover(
  opts: DiscoverOptions,
): Promise<DiscoverResult> {
  let model = resolveVlmModel(opts.vlm);

  if (opts.vision) {
    try {
      model = await preflightOllama(model);
    } catch (err) {
      throw new DiscoverError(
        err instanceof Error ? err.message : String(err),
        2,
      );
    }
  }

  let session;
  try {
    session = await launchBrowser({
      headed: opts.headed,
      viewport: opts.viewport,
    });
  } catch (err) {
    if (err instanceof BrowserSetupError) {
      throw new DiscoverError(err.message, 2);
    }
    throw new DiscoverError(
      err instanceof Error ? err.message : String(err),
      2,
    );
  }

  try {
    try {
      await navigateToTarget(session.page, opts.url);
    } catch (err) {
      if (err instanceof BrowserSetupError) {
        throw new DiscoverError(err.message, 2);
      }
      throw new DiscoverError(
        err instanceof Error ? err.message : String(err),
        2,
      );
    }

    if (opts.seedGoals !== undefined) {
      await runSeedGoals(session.page, opts.seedGoals, {
        visionEnabled: opts.vision,
        model,
        viewport: opts.viewport,
      });
    }

    const crawl = await crawlSite({
      page: session.page,
      startUrl: opts.url,
      maxPages: opts.maxPages,
    });

    const templateGoals: RankedGoal[] = [
      ...goalsFromEdges(crawl.edges),
      ...(crawl.pages[0] ? goalsFromStartPage(crawl.pages[0]) : []),
    ];

    const vlmGoals: RankedGoal[] = [];
    if (opts.vision) {
      for (const pageInv of crawl.pages) {
        try {
          await session.page.goto(pageInv.url, {
            waitUntil: "domcontentloaded",
            timeout: 30_000,
          });
          const png = await session.page.screenshot({ type: "png" });
          const imageBase64 = png.toString("base64");
          const proposed = await proposeGoalsForPage({
            model,
            inventory: pageInv,
            imageBase64,
          });
          vlmGoals.push(...proposed);
        } catch (err) {
          console.error(
            `demoguard discover: VLM page propose skipped for ${pageInv.url}: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }
    }

    const goals = mergeAndCapGoals(templateGoals, vlmGoals, opts.maxGoals);

    let emitted;
    try {
      emitted = emitDiscoveredYaml({
        outPath: opts.out,
        baseUrl: opts.url,
        goals,
        model,
        pageCount: crawl.pages.length,
        force: opts.force,
      });
    } catch (err) {
      throw new DiscoverError(
        err instanceof Error ? err.message : String(err),
        2,
      );
    }

    const todoGoals = goalsContainingTodoValue(emitted.config.goals);

    console.log("");
    console.log(`demoguard discover — ${opts.url}`);
    console.log(
      `Pages: ${crawl.pages.length} | Goals: ${emitted.config.goals.length} | Vision: ${opts.vision ? "on" : "off"}`,
    );
    console.log(`Wrote: ${opts.out}`);
    if (todoGoals.length > 0) {
      console.log(
        `Warning: replace TODO_VALUE in: ${todoGoals.join(", ")}`,
      );
    }
    console.log(
      `Next: node dist/index.js run --url ${opts.url} --goals ${opts.out}`,
    );

    // Exit 1 when draft needs human edits (TODO_VALUE) or crawl found almost nothing useful.
    const needsReview =
      todoGoals.length > 0 || crawl.pages.length === 0;

    return {
      outPath: emitted.path,
      pageCount: crawl.pages.length,
      goalCount: emitted.config.goals.length,
      todoGoals,
      exitCode: needsReview ? 1 : 0,
    };
  } finally {
    await closeBrowser(session);
  }
}
