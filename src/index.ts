#!/usr/bin/env node
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { Command } from "commander";
import type { Goal, GoalResult, RunReport, ViewportSize } from "./types.js";
import {
  DEFAULT_DISCOVER_OUT,
  DEFAULT_GOALS_PATH,
  DEFAULT_MAX_GOALS,
  DEFAULT_MAX_PAGES,
  DEFAULT_OUT_DIR,
  DEFAULT_VIEWPORT,
  VERSION,
  parseViewport,
  resolveGoalTimeoutMs,
  resolveVlmModel,
} from "./config.js";
import {
  BrowserSetupError,
  closeBrowser,
  launchBrowser,
  navigateToTarget,
} from "./browser.js";
import { YamlLoadError, loadGoalsFile } from "./yaml-loader.js";
import { preflightOllama } from "./vlm.js";
import { executeGoalWithTimeout } from "./steps.js";
import {
  createEmptyReport,
  finalizeReport,
  printConsoleSummary,
  printReportTable,
  writeReports,
} from "./report.js";
import { DiscoverError, runDiscover } from "./discover/index.js";

function exitSetup(message: string): never {
  console.error(message);
  process.exit(2);
}

function isLocalHost(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
  } catch {
    return false;
  }
}

interface RunOptions {
  url?: string;
  goals: string;
  out: string;
  headed: boolean;
  only?: string;
  vlm?: string;
  vision: boolean;
  viewport: string;
}

async function runCommand(opts: RunOptions): Promise<void> {
  let viewport: ViewportSize;
  try {
    viewport = parseViewport(opts.viewport);
  } catch (err) {
    exitSetup(err instanceof Error ? err.message : String(err));
  }

  let config;
  try {
    config = loadGoalsFile(opts.goals);
  } catch (err) {
    if (err instanceof YamlLoadError) {
      exitSetup(err.message);
    }
    exitSetup(err instanceof Error ? err.message : String(err));
  }

  const targetUrl = opts.url ?? config.base_url;
  if (!targetUrl || targetUrl.trim() === "") {
    exitSetup(
      "No target URL. Pass --url or set base_url in the goals file.",
    );
  }

  if (!isLocalHost(targetUrl)) {
    console.log(`Testing non-local URL: ${targetUrl}`);
  }

  let goals: Goal[] = config.goals;
  if (opts.only !== undefined) {
    const match = goals.filter((g) => g.name === opts.only);
    if (match.length === 0) {
      const available = goals.map((g) => g.name).join(", ");
      exitSetup(`No goal named "${opts.only}". Available: ${available}`);
    }
    goals = match;
  }

  let model = resolveVlmModel(opts.vlm);
  const visionEnabled = opts.vision;

  if (visionEnabled) {
    try {
      model = await preflightOllama(model);
    } catch (err) {
      exitSetup(err instanceof Error ? err.message : String(err));
    }
  }

  const outDir = resolve(opts.out);
  mkdirSync(outDir, { recursive: true });
  mkdirSync(resolve(outDir, "screenshots"), { recursive: true });

  const startedAt = new Date().toISOString();
  let session;
  try {
    session = await launchBrowser({ headed: opts.headed, viewport });
  } catch (err) {
    if (err instanceof BrowserSetupError) {
      exitSetup(err.message);
    }
    exitSetup(err instanceof Error ? err.message : String(err));
  }

  try {
    await navigateToTarget(session.page, targetUrl);
  } catch (err) {
    await closeBrowser(session);
    if (err instanceof BrowserSetupError) {
      exitSetup(err.message);
    }
    exitSetup(err instanceof Error ? err.message : String(err));
  }

  const goalTimeoutMs = resolveGoalTimeoutMs();
  const goalResults: GoalResult[] = [];

  try {
    for (const goal of goals) {
      const result = await executeGoalWithTimeout(
        {
          page: session.page,
          outDir,
          visionEnabled,
          model,
          viewport,
        },
        goal,
        goalTimeoutMs,
      );
      goalResults.push(result);
    }
  } finally {
    await closeBrowser(session);
  }

  let report: RunReport = createEmptyReport({
    startedAt,
    targetUrl,
    model,
    viewport,
    visionEnabled,
  });
  report = finalizeReport(report, goalResults);
  writeReports(outDir, report);
  printConsoleSummary(report, outDir);

  process.exit(report.totals.failed > 0 ? 1 : 0);
}

function reportCommand(opts: { dir: string }): void {
  try {
    printReportTable(opts.dir);
    process.exit(0);
  } catch (err) {
    exitSetup(err instanceof Error ? err.message : String(err));
  }
}

interface DiscoverCliOptions {
  url: string;
  out: string;
  seedGoals?: string;
  maxPages: number;
  maxGoals: number;
  headed: boolean;
  vlm?: string;
  vision: boolean;
  viewport: string;
  force: boolean;
}

async function discoverCommand(opts: DiscoverCliOptions): Promise<void> {
  let viewport: ViewportSize;
  try {
    viewport = parseViewport(opts.viewport);
  } catch (err) {
    exitSetup(err instanceof Error ? err.message : String(err));
  }

  if (!opts.url || opts.url.trim() === "") {
    exitSetup("No target URL. Pass --url.");
  }

  if (!isLocalHost(opts.url)) {
    console.log(`Testing non-local URL: ${opts.url}`);
  }

  const discoverOpts: Parameters<typeof runDiscover>[0] = {
    url: opts.url,
    out: opts.out,
    maxPages: opts.maxPages,
    maxGoals: opts.maxGoals,
    headed: opts.headed,
    vision: opts.vision,
    viewport,
    force: opts.force,
  };
  if (opts.seedGoals !== undefined) {
    discoverOpts.seedGoals = opts.seedGoals;
  }
  if (opts.vlm !== undefined) {
    discoverOpts.vlm = opts.vlm;
  }

  try {
    const result = await runDiscover(discoverOpts);
    process.exit(result.exitCode);
  } catch (err) {
    if (err instanceof DiscoverError) {
      console.error(err.message);
      process.exit(err.exitCode);
    }
    if (err instanceof YamlLoadError) {
      exitSetup(err.message);
    }
    if (err instanceof BrowserSetupError) {
      exitSetup(err.message);
    }
    exitSetup(err instanceof Error ? err.message : String(err));
  }
}

async function main(): Promise<void> {
  const program = new Command();

  program
    .name("demoguard")
    .description(
      "Visual click-through smoke testing for any running web app",
    )
    .version(VERSION);

  program
    .command("run")
    .description("Run goals against a target URL")
    .option("--url <url>", "Target app URL (overrides base_url from YAML)")
    .option("--goals <path>", "Path to goals YAML file", DEFAULT_GOALS_PATH)
    .option(
      "--out <dir>",
      "Output directory for reports and screenshots",
      DEFAULT_OUT_DIR,
    )
    .option("--headed", "Run Chromium with a visible window", false)
    .option("--only <name>", "Run only the goal whose name matches exactly")
    .option("--vlm <model>", "Override the Ollama vision model")
    .option("--no-vision", "Disable Stage B vision fallback (DOM-only)")
    .option(
      "--viewport <WxH>",
      "Viewport size as <width>x<height>",
      DEFAULT_VIEWPORT,
    )
    .action(
      async (raw: {
        url?: string;
        goals: string;
        out: string;
        headed?: boolean;
        only?: string;
        vlm?: string;
        vision?: boolean;
        viewport: string;
      }) => {
        const runOpts: RunOptions = {
          goals: raw.goals,
          out: raw.out,
          headed: Boolean(raw.headed),
          vision: raw.vision !== false,
          viewport: raw.viewport,
        };
        if (raw.url !== undefined) {
          runOpts.url = raw.url;
        }
        if (raw.only !== undefined) {
          runOpts.only = raw.only;
        }
        if (raw.vlm !== undefined) {
          runOpts.vlm = raw.vlm;
        }
        await runCommand(runOpts);
      },
    );

  program
    .command("report")
    .description("Pretty-print a summary from demoguard_report.json")
    .option(
      "--dir <dir>",
      "Directory containing demoguard_report.json",
      DEFAULT_OUT_DIR,
    )
    .action((raw: { dir: string }) => {
      reportCommand({ dir: raw.dir });
    });

  program
    .command("discover")
    .description(
      "Crawl a URL and auto-generate a draft demoguard goals YAML",
    )
    .requiredOption("--url <url>", "Target app URL to crawl")
    .option(
      "--out <path>",
      "Path for the generated goals YAML",
      DEFAULT_DISCOVER_OUT,
    )
    .option(
      "--seed-goals <path>",
      "Optional goals YAML (e.g. login) to run before crawling",
    )
    .option(
      "--max-pages <n>",
      "Maximum unique pages to visit",
      String(DEFAULT_MAX_PAGES),
    )
    .option(
      "--max-goals <n>",
      "Maximum goals to emit",
      String(DEFAULT_MAX_GOALS),
    )
    .option("--headed", "Run Chromium with a visible window", false)
    .option("--vlm <model>", "Override the Ollama vision model")
    .option("--no-vision", "Disable VLM proposals (DOM templates only)")
    .option(
      "--viewport <WxH>",
      "Viewport size as <width>x<height>",
      DEFAULT_VIEWPORT,
    )
    .option("--force", "Overwrite --out if it already exists", false)
    .action(
      async (raw: {
        url: string;
        out: string;
        seedGoals?: string;
        maxPages: string;
        maxGoals: string;
        headed?: boolean;
        vlm?: string;
        vision?: boolean;
        viewport: string;
        force?: boolean;
      }) => {
        const maxPages = Number.parseInt(raw.maxPages, 10);
        const maxGoals = Number.parseInt(raw.maxGoals, 10);
        if (!Number.isFinite(maxPages) || maxPages < 1) {
          exitSetup("Invalid --max-pages. Expected a positive integer.");
        }
        if (!Number.isFinite(maxGoals) || maxGoals < 1) {
          exitSetup("Invalid --max-goals. Expected a positive integer.");
        }

        const discoverOpts: DiscoverCliOptions = {
          url: raw.url,
          out: raw.out,
          maxPages,
          maxGoals,
          headed: Boolean(raw.headed),
          vision: raw.vision !== false,
          viewport: raw.viewport,
          force: Boolean(raw.force),
        };
        if (raw.seedGoals !== undefined) {
          discoverOpts.seedGoals = raw.seedGoals;
        }
        if (raw.vlm !== undefined) {
          discoverOpts.vlm = raw.vlm;
        }
        await discoverCommand(discoverOpts);
      },
    );

  program.exitOverride();

  try {
    await program.parseAsync(process.argv);
  } catch (err) {
    if (
      err &&
      typeof err === "object" &&
      "code" in err &&
      ((err as { code: string }).code === "commander.helpDisplayed" ||
        (err as { code: string }).code === "commander.version")
    ) {
      process.exit(0);
    }
    const message = err instanceof Error ? err.message : String(err);
    exitSetup(message);
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(message);
  process.exit(2);
});
