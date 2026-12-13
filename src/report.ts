import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { GoalResult, RunReport, StepResult } from "./types.js";
import { VERSION } from "./config.js";

const ANSI_GREEN = "\u001b[32m";
const ANSI_RED = "\u001b[31m";
const ANSI_RESET = "\u001b[0m";

function colorEnabled(): boolean {
  return process.env.NO_COLOR === undefined || process.env.NO_COLOR === "";
}

function pad(text: string, width: number): string {
  if (text.length >= width) return text;
  return text + " ".repeat(width - text.length);
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function stripTechnicalJargon(error: string): string {
  let text = error;

  const locate = /^could not locate element:\s*(.+)$/i.exec(text);
  if (locate?.[1]) {
    const cleaned = locate[1]
      .replace(/'([^']+)'/g, "$1")
      .replace(/"([^"]+)"/g, "$1")
      .trim();
    return `the ${cleaned} was not found on the page`;
  }

  if (/click produced no visible change/i.test(text)) {
    return "clicking the element did not appear to change the page";
  }

  if (/goal timed out/i.test(text)) {
    return "the check did not complete in time";
  }

  if (/text not found:\s*(.+)/i.test(text)) {
    const m = /text not found:\s*(.+)/i.exec(text);
    return `the text "${m?.[1] ?? ""}" was not visible on the page`;
  }

  if (/element not visible:\s*(.+)/i.test(text)) {
    const m = /element not visible:\s*(.+)/i.exec(text);
    const cleaned = (m?.[1] ?? "")
      .replace(/'([^']+)'/g, "$1")
      .replace(/"([^"]+)"/g, "$1");
    return `${cleaned} was not visible on the page`;
  }

  if (/download timed out/i.test(text)) {
    return "the expected download did not start in time";
  }

  if (/download filename/i.test(text)) {
    return "the downloaded file did not match the expected name";
  }

  if (/filled value was not present/i.test(text)) {
    return "the entered value did not appear in the field";
  }

  if (/VLM could not locate/i.test(text)) {
    return "the element could not be found on the page";
  }

  // Strip paths, coords, null/undefined, stack-ish fragments
  text = text
    .replace(/\/[\w./-]+\.(png|json|md|ts|js)/gi, "")
    .replace(/\(\s*-?\d+\s*,\s*-?\d+\s*\)/g, "")
    .replace(/\bnull\b/gi, "")
    .replace(/\bundefined\b/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();

  if (text.length === 0) {
    return "the check did not succeed";
  }

  return text.charAt(0).toLowerCase() + text.slice(1);
}

function firstFailureReason(goal: GoalResult): string {
  const failed = goal.steps.find(
    (s) => s.status === "fail" || s.status === "vision_failed",
  );
  if (!failed?.error) {
    if (goal.steps.some((s) => s.error === "goal timed out")) {
      return "the check did not complete in time";
    }
    return "the check did not succeed";
  }
  return stripTechnicalJargon(failed.error);
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function buildClientSummaryMarkdown(report: RunReport): string {
  const passed = report.goals.filter((g) => g.status === "pass");
  const failed = report.goals.filter((g) => g.status === "fail");
  const lines: string[] = [];

  lines.push(`# Feature Verification — ${hostOf(report.targetUrl)}`);
  lines.push("");
  lines.push(`**Date:** ${formatDate(report.startedAt)}`);
  lines.push(`**Environment:** ${report.targetUrl}`);
  lines.push(
    `**Result:** ${report.totals.passed}/${report.totals.goals} checks passed`,
  );
  lines.push("");

  if (passed.length > 0) {
    lines.push("## ✅ Verified");
    lines.push("");
    for (const goal of passed) {
      lines.push(`- **${goal.name}** — verified successfully.`);
    }
    lines.push("");
  }

  if (failed.length > 0) {
    lines.push("## ❌ Needs attention");
    lines.push("");
    for (const goal of failed) {
      lines.push(`- **${goal.name}** — ${firstFailureReason(goal)}.`);
    }
    lines.push("");
  }

  lines.push("---");
  lines.push(
    "Verified automatically with demoguard. Screenshots available on request.",
  );
  lines.push("");
  return lines.join("\n");
}

export function writeReports(outDir: string, report: RunReport): void {
  mkdirSync(outDir, { recursive: true });
  const jsonPath = join(outDir, "demoguard_report.json");
  const mdPath = join(outDir, "demoguard_client_summary.md");
  writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  writeFileSync(mdPath, buildClientSummaryMarkdown(report), "utf8");
}

function stepPassCount(goal: GoalResult): { passed: number; total: number } {
  const total = goal.steps.length;
  const passed = goal.steps.filter((s) => s.status === "pass").length;
  return { passed, total };
}

export function printConsoleSummary(report: RunReport, outDir: string): void {
  const useColor = colorEnabled();
  console.log(`demoguard — ${report.targetUrl}`);
  console.log(
    `Model: ${report.model} | Viewport: ${report.viewport.width}x${report.viewport.height} | Vision: ${report.visionEnabled ? "on" : "off"}`,
  );
  console.log("");

  for (const goal of report.goals) {
    const ok = goal.status === "pass";
    const label = ok ? "PASS" : "FAIL";
    const colored = useColor
      ? `${ok ? ANSI_GREEN : ANSI_RED}${label}${ANSI_RESET}`
      : label;
    const counts = stepPassCount(goal);
    const nameCol = pad(goal.name, 24);
    const stepsCol = pad(`${counts.passed}/${counts.total} steps`, 12);
    console.log(
      `${colored}  ${nameCol} ${stepsCol} ${formatDuration(goal.durationMs)}`,
    );
  }

  console.log("");
  console.log(
    `${report.totals.passed}/${report.totals.goals} goals passed. Report: ${join(outDir, "demoguard_report.json")}`,
  );
}

export function printReportTable(dir: string): void {
  const jsonPath = join(dir, "demoguard_report.json");
  if (!existsSync(jsonPath)) {
    throw new Error(`Report not found: ${jsonPath}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(jsonPath, "utf8"));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Could not parse report JSON: ${message}`);
  }

  const report = parsed as RunReport;
  if (report.tool !== "demoguard" || !Array.isArray(report.goals)) {
    throw new Error(`Invalid demoguard report at ${jsonPath}`);
  }

  console.log(`demoguard report — ${report.targetUrl ?? "(unknown)"}`);
  console.log(
    `Started: ${report.startedAt ?? "?"}  Finished: ${report.finishedAt ?? "?"}`,
  );
  console.log("");
  console.log(
    `${pad("STATUS", 8)} ${pad("GOAL", 28)} ${pad("DURATION", 10)}`,
  );
  console.log("-".repeat(50));

  const useColor = colorEnabled();
  for (const goal of report.goals) {
    const ok = goal.status === "pass";
    const label = ok ? "PASS" : "FAIL";
    const colored = useColor
      ? `${ok ? ANSI_GREEN : ANSI_RED}${label}${ANSI_RESET}`
      : label;
    console.log(
      `${colored}   ${pad(goal.name, 28)} ${formatDuration(goal.durationMs)}`,
    );
  }

  console.log("");
  console.log(
    `${report.totals?.passed ?? 0}/${report.totals?.goals ?? report.goals.length} goals passed`,
  );
}

export function createEmptyReport( partial: {
  startedAt: string;
  targetUrl: string;
  model: string;
  viewport: { width: number; height: number };
  visionEnabled: boolean;
  setupError?: string;
}): RunReport {
  const report: RunReport = {
    tool: "demoguard",
    version: VERSION,
    startedAt: partial.startedAt,
    finishedAt: new Date().toISOString(),
    targetUrl: partial.targetUrl,
    model: partial.model,
    viewport: partial.viewport,
    visionEnabled: partial.visionEnabled,
    totals: { goals: 0, passed: 0, failed: 0 },
    goals: [],
  };
  if (partial.setupError !== undefined) {
    report.setupError = partial.setupError;
  }
  return report;
}

export function finalizeReport(
  report: RunReport,
  goals: GoalResult[],
): RunReport {
  const passed = goals.filter((g) => g.status === "pass").length;
  const failed = goals.length - passed;
  return {
    ...report,
    finishedAt: new Date().toISOString(),
    totals: { goals: goals.length, passed, failed },
    goals,
  };
}

export function describeStepForLog(step: StepResult): string {
  return `${step.action} [${step.status}] via ${step.resolution} (${step.durationMs}ms)`;
}
