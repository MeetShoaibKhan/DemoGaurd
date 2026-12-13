import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright";
import type {
  Goal,
  GoalResult,
  ResolveResult,
  Step,
  StepResult,
  StepStatus,
  ViewportSize,
} from "./types.js";
import {
  CLICK_SETTLE_MS,
  DOWNLOAD_TIMEOUT_MS,
  resolveExpectTimeoutMs,
  slugify,
} from "./config.js";
import { annotateFailure } from "./annotate.js";
import { hasVisualChange } from "./diff.js";
import { resolveElement, resolveViaVision } from "./resolver.js";
import { verifyVisibilityWithVlm } from "./vlm.js";

export interface StepExecutorContext {
  page: Page;
  outDir: string;
  visionEnabled: boolean;
  model: string;
  viewport: ViewportSize;
  goalName: string;
}

function extractFirstQuoted(description: string): string | undefined {
  const match = /'([^']+)'|"([^"]+)"/.exec(description);
  return match?.[1] ?? match?.[2];
}

async function sleep(page: Page, ms: number): Promise<void> {
  await page.waitForTimeout(ms);
}

function stepDescription(step: Step): string | undefined {
  if ("description" in step) return step.description;
  if ("text" in step) return step.text;
  if ("filename_contains" in step) return step.filename_contains;
  return undefined;
}

async function saveScreenshot(
  ctx: StepExecutorContext,
  stepIndex: number,
  action: string,
  status: StepStatus,
  png: Buffer,
  annotate?: { coords?: { x: number; y: number }; label: string },
): Promise<string> {
  const dir = join(ctx.outDir, "screenshots", slugify(ctx.goalName));
  mkdirSync(dir, { recursive: true });
  const fileStatus =
    status === "pass" ? "pass" : status === "skipped" ? "skipped" : "fail";
  const filename = `${String(stepIndex).padStart(2, "0")}-${action}-${fileStatus}.png`;
  const path = join(dir, filename);

  let output = png;
  if (annotate && fileStatus === "fail") {
    const annotateOpts: {
      coords?: { x: number; y: number };
      viewport: ViewportSize;
      label: string;
    } = {
      viewport: ctx.viewport,
      label: annotate.label,
    };
    if (annotate.coords !== undefined) {
      annotateOpts.coords = annotate.coords;
    }
    output = await annotateFailure(png, annotateOpts);
  }

  writeFileSync(path, output);
  return path;
}

type ResultFields = {
  status: StepStatus;
  resolution: StepResult["resolution"];
  error?: string | undefined;
  screenshotPath?: string | undefined;
  coords?: { x: number; y: number } | undefined;
};

function makeResult(step: Step, start: number, fields: ResultFields): StepResult {
  const result: StepResult = {
    action: step.action,
    status: fields.status,
    resolution: fields.resolution,
    durationMs: Date.now() - start,
  };
  const description = stepDescription(step);
  if (description !== undefined) {
    result.description = description;
  }
  if (fields.error !== undefined && fields.error !== "") {
    result.error = fields.error;
  }
  if (fields.screenshotPath !== undefined && fields.screenshotPath !== "") {
    result.screenshotPath = fields.screenshotPath;
  }
  if (fields.coords !== undefined) {
    result.coords = fields.coords;
  }
  return result;
}

async function captureFailureShot(
  ctx: StepExecutorContext,
  stepIndex: number,
  action: string,
  status: StepStatus,
  coords: { x: number; y: number } | undefined,
): Promise<string | undefined> {
  try {
    const png = await ctx.page.screenshot({ type: "png" });
    const annotate: { coords?: { x: number; y: number }; label: string } = {
      label: `${ctx.goalName} — step ${stepIndex} — ${action} — FAILED`,
    };
    if (coords !== undefined) {
      annotate.coords = coords;
    }
    return await saveScreenshot(
      ctx,
      stepIndex,
      action,
      status,
      png,
      annotate,
    );
  } catch (shotErr) {
    console.error(
      `demoguard: failed to capture failure screenshot: ${
        shotErr instanceof Error ? shotErr.message : String(shotErr)
      }`,
    );
    return undefined;
  }
}

async function performClick(
  page: Page,
  resolved: ResolveResult,
): Promise<{ coords?: { x: number; y: number } }> {
  if (resolved.method === "dom") {
    await resolved.element.click();
    return {};
  }
  if (resolved.method === "vision") {
    await page.mouse.click(resolved.coords.x, resolved.coords.y);
    return { coords: resolved.coords };
  }
  return {};
}

async function executeClick(
  ctx: StepExecutorContext,
  step: Extract<Step, { action: "click" }>,
  stepIndex: number,
): Promise<StepResult> {
  const start = Date.now();
  let resolution: StepResult["resolution"] = "none";
  let coords: { x: number; y: number } | undefined;

  try {
    let resolved = await resolveElement({
      page: ctx.page,
      description: step.description,
      intent: "click",
      visionEnabled: ctx.visionEnabled,
      model: ctx.model,
      viewport: ctx.viewport,
    });

    if (resolved.method === "none") {
      const screenshotPath = await captureFailureShot(
        ctx,
        stepIndex,
        step.action,
        "fail",
        undefined,
      );
      return makeResult(step, start, {
        status: "fail",
        resolution: "none",
        error: `could not locate element: ${step.description}`,
        screenshotPath,
      });
    }

    resolution = resolved.method;
    const before = await ctx.page.screenshot({ type: "png" });
    const clickMeta = await performClick(ctx.page, resolved);
    coords = clickMeta.coords;
    await sleep(ctx.page, CLICK_SETTLE_MS);
    const after = await ctx.page.screenshot({ type: "png" });

    let changed = await hasVisualChange(before, after);

    if (!changed && resolution === "dom" && ctx.visionEnabled) {
      console.error(
        `demoguard: click produced no visual change via DOM; retrying with vision — "${step.description}"`,
      );
      const visionResolved = await resolveViaVision({
        page: ctx.page,
        description: step.description,
        model: ctx.model,
        viewport: ctx.viewport,
      });

      if (visionResolved.method === "vision") {
        resolution = "vision";
        coords = visionResolved.coords;
        const before2 = await ctx.page.screenshot({ type: "png" });
        await ctx.page.mouse.click(
          visionResolved.coords.x,
          visionResolved.coords.y,
        );
        await sleep(ctx.page, CLICK_SETTLE_MS);
        const after2 = await ctx.page.screenshot({ type: "png" });
        changed = await hasVisualChange(before2, after2);
      }
    }

    if (!changed) {
      const screenshotPath = await captureFailureShot(
        ctx,
        stepIndex,
        step.action,
        "fail",
        coords,
      );
      return makeResult(step, start, {
        status: "fail",
        resolution,
        error: "click produced no visible change",
        screenshotPath,
        coords,
      });
    }

    const png = await ctx.page.screenshot({ type: "png" });
    const screenshotPath = await saveScreenshot(
      ctx,
      stepIndex,
      step.action,
      "pass",
      png,
    );
    return makeResult(step, start, {
      status: "pass",
      resolution,
      screenshotPath,
      coords,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`demoguard: click step error: ${message}`);
    const screenshotPath = await captureFailureShot(
      ctx,
      stepIndex,
      step.action,
      "fail",
      coords,
    );
    return makeResult(step, start, {
      status: "fail",
      resolution,
      error: message,
      screenshotPath,
      coords,
    });
  }
}

async function executeFill(
  ctx: StepExecutorContext,
  step: Extract<Step, { action: "fill" }>,
  stepIndex: number,
): Promise<StepResult> {
  const start = Date.now();
  let resolution: StepResult["resolution"] = "none";
  let coords: { x: number; y: number } | undefined;

  try {
    const resolved = await resolveElement({
      page: ctx.page,
      description: step.description,
      intent: "fill",
      visionEnabled: ctx.visionEnabled,
      model: ctx.model,
      viewport: ctx.viewport,
    });

    if (resolved.method === "none") {
      const screenshotPath = await captureFailureShot(
        ctx,
        stepIndex,
        step.action,
        "fail",
        undefined,
      );
      return makeResult(step, start, {
        status: "fail",
        resolution: "none",
        error: `could not locate element: ${step.description}`,
        screenshotPath,
      });
    }

    resolution = resolved.method;

    if (resolved.method === "dom") {
      await resolved.element.click({ timeout: 3000 }).catch(() => undefined);
      await resolved.element.fill(step.value);
      let verified = false;
      try {
        const current = await resolved.element.inputValue();
        verified = current.includes(step.value);
      } catch {
        verified = false;
      }

      if (!verified) {
        const screenshotPath = await captureFailureShot(
          ctx,
          stepIndex,
          step.action,
          "fail",
          undefined,
        );
        return makeResult(step, start, {
          status: "fail",
          resolution,
          error: `filled value was not present: ${step.value}`,
          screenshotPath,
        });
      }
    } else {
      coords = resolved.coords;
      await ctx.page.mouse.click(resolved.coords.x, resolved.coords.y);
      await ctx.page.keyboard.type(step.value, { delay: 10 });

      if (ctx.visionEnabled) {
        const png = await ctx.page.screenshot({ type: "png" });
        const imageBase64 = png.toString("base64");
        const visibility = await verifyVisibilityWithVlm({
          model: ctx.model,
          description: `the text "${step.value}"`,
          imageBase64,
        });
        if (!visibility.ok) {
          const screenshotPath = await saveScreenshot(
            ctx,
            stepIndex,
            step.action,
            "vision_failed",
            png,
            {
              coords,
              label: `${ctx.goalName} — step ${stepIndex} — fill — FAILED`,
            },
          );
          return makeResult(step, start, {
            status: "vision_failed",
            resolution,
            error: visibility.error,
            screenshotPath,
            coords,
          });
        }
        if (!visibility.visible) {
          const screenshotPath = await saveScreenshot(
            ctx,
            stepIndex,
            step.action,
            "fail",
            png,
            {
              coords,
              label: `${ctx.goalName} — step ${stepIndex} — fill — FAILED`,
            },
          );
          return makeResult(step, start, {
            status: "fail",
            resolution,
            error:
              visibility.reason ||
              `filled value was not present: ${step.value}`,
            screenshotPath,
            coords,
          });
        }
      }
    }

    const png = await ctx.page.screenshot({ type: "png" });
    const screenshotPath = await saveScreenshot(
      ctx,
      stepIndex,
      step.action,
      "pass",
      png,
    );
    return makeResult(step, start, {
      status: "pass",
      resolution,
      screenshotPath,
      coords,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`demoguard: fill step error: ${message}`);
    const screenshotPath = await captureFailureShot(
      ctx,
      stepIndex,
      step.action,
      "fail",
      coords,
    );
    return makeResult(step, start, {
      status: "fail",
      resolution,
      error: message,
      screenshotPath,
      coords,
    });
  }
}

async function executeExpectVisible(
  ctx: StepExecutorContext,
  step: Extract<Step, { action: "expect_visible" }>,
  stepIndex: number,
): Promise<StepResult> {
  const start = Date.now();

  try {
    const quoted = extractFirstQuoted(step.description);
    if (quoted) {
      try {
        // Prefer a currently visible match — .first() alone can stick on a hidden duplicate.
        await ctx.page
          .getByText(quoted, { exact: false })
          .filter({ visible: true })
          .first()
          .waitFor({ state: "visible", timeout: resolveExpectTimeoutMs() });
        const png = await ctx.page.screenshot({ type: "png" });
        const screenshotPath = await saveScreenshot(
          ctx,
          stepIndex,
          step.action,
          "pass",
          png,
        );
        return makeResult(step, start, {
          status: "pass",
          resolution: "dom",
          screenshotPath,
        });
      } catch {
        // fall through to vision / fail
      }
    }

    if (!ctx.visionEnabled) {
      const screenshotPath = await captureFailureShot(
        ctx,
        stepIndex,
        step.action,
        "fail",
        undefined,
      );
      return makeResult(step, start, {
        status: "fail",
        resolution: "none",
        error: `element not visible: ${step.description}`,
        screenshotPath,
      });
    }

    const png = await ctx.page.screenshot({ type: "png" });
    const imageBase64 = png.toString("base64");
    const visibility = await verifyVisibilityWithVlm({
      model: ctx.model,
      description: step.description,
      imageBase64,
    });

    if (!visibility.ok) {
      const screenshotPath = await saveScreenshot(
        ctx,
        stepIndex,
        step.action,
        "vision_failed",
        png,
        {
          label: `${ctx.goalName} — step ${stepIndex} — expect_visible — FAILED`,
        },
      );
      return makeResult(step, start, {
        status: "vision_failed",
        resolution: "vision",
        error: visibility.error,
        screenshotPath,
      });
    }

    const status: StepStatus = visibility.visible ? "pass" : "fail";
    const screenshotPath = await saveScreenshot(
      ctx,
      stepIndex,
      step.action,
      status,
      png,
      status === "fail"
        ? {
            label: `${ctx.goalName} — step ${stepIndex} — expect_visible — FAILED`,
          }
        : undefined,
    );

    const fields: {
      status: StepStatus;
      resolution: StepResult["resolution"];
      error?: string;
      screenshotPath?: string;
    } = {
      status,
      resolution: "vision",
      screenshotPath,
    };
    if (status === "fail") {
      fields.error = visibility.reason;
    }
    return makeResult(step, start, fields);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`demoguard: expect_visible step error: ${message}`);
    const screenshotPath = await captureFailureShot(
      ctx,
      stepIndex,
      step.action,
      "fail",
      undefined,
    );
    return makeResult(step, start, {
      status: "fail",
      resolution: "none",
      error: message,
      screenshotPath,
    });
  }
}

async function executeExpectText(
  ctx: StepExecutorContext,
  step: Extract<Step, { action: "expect_text" }>,
  stepIndex: number,
): Promise<StepResult> {
  const start = Date.now();

  try {
    let visible = false;
    try {
      await ctx.page
        .getByText(step.text, { exact: false })
        .filter({ visible: true })
        .first()
        .waitFor({ state: "visible", timeout: resolveExpectTimeoutMs() });
      visible = true;
    } catch {
      visible = false;
    }

    const status: StepStatus = visible ? "pass" : "fail";
    const png = await ctx.page.screenshot({ type: "png" });
    const screenshotPath = await saveScreenshot(
      ctx,
      stepIndex,
      step.action,
      status,
      png,
      status === "fail"
        ? {
            label: `${ctx.goalName} — step ${stepIndex} — expect_text — FAILED`,
          }
        : undefined,
    );

    const fields: {
      status: StepStatus;
      resolution: StepResult["resolution"];
      error?: string;
      screenshotPath?: string;
    } = {
      status,
      resolution: "dom",
      screenshotPath,
    };
    if (!visible) {
      fields.error = `text not found: ${step.text}`;
    }
    return makeResult(step, start, fields);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`demoguard: expect_text step error: ${message}`);
    const screenshotPath = await captureFailureShot(
      ctx,
      stepIndex,
      step.action,
      "fail",
      undefined,
    );
    return makeResult(step, start, {
      status: "fail",
      resolution: "dom",
      error: message,
      screenshotPath,
    });
  }
}

async function executeExpectDownload(
  ctx: StepExecutorContext,
  step: Extract<Step, { action: "expect_download" }>,
  stepIndex: number,
): Promise<StepResult> {
  const start = Date.now();

  try {
    const downloadPromise = ctx.page.waitForEvent("download", {
      timeout: DOWNLOAD_TIMEOUT_MS,
    });

    let download;
    try {
      download = await downloadPromise;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const screenshotPath = await captureFailureShot(
        ctx,
        stepIndex,
        step.action,
        "fail",
        undefined,
      );
      return makeResult(step, start, {
        status: "fail",
        resolution: "none",
        error: `download timed out or failed: ${message}`,
        screenshotPath,
      });
    }

    const filename = download.suggestedFilename();
    const matched = filename.includes(step.filename_contains);
    const status: StepStatus = matched ? "pass" : "fail";
    const png = await ctx.page.screenshot({ type: "png" });
    const screenshotPath = await saveScreenshot(
      ctx,
      stepIndex,
      step.action,
      status,
      png,
      status === "fail"
        ? {
            label: `${ctx.goalName} — step ${stepIndex} — expect_download — FAILED`,
          }
        : undefined,
    );

    const fields: {
      status: StepStatus;
      resolution: StepResult["resolution"];
      error?: string;
      screenshotPath?: string;
    } = {
      status,
      resolution: "none",
      screenshotPath,
    };
    if (!matched) {
      fields.error = `download filename "${filename}" does not contain "${step.filename_contains}"`;
    }
    return makeResult(step, start, fields);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`demoguard: expect_download step error: ${message}`);
    const screenshotPath = await captureFailureShot(
      ctx,
      stepIndex,
      step.action,
      "fail",
      undefined,
    );
    return makeResult(step, start, {
      status: "fail",
      resolution: "none",
      error: message,
      screenshotPath,
    });
  }
}

export async function executeStep(
  ctx: StepExecutorContext,
  step: Step,
  stepIndex: number,
): Promise<StepResult> {
  switch (step.action) {
    case "click":
      return executeClick(ctx, step, stepIndex);
    case "fill":
      return executeFill(ctx, step, stepIndex);
    case "expect_visible":
      return executeExpectVisible(ctx, step, stepIndex);
    case "expect_text":
      return executeExpectText(ctx, step, stepIndex);
    case "expect_download":
      return executeExpectDownload(ctx, step, stepIndex);
    default: {
      const _never: never = step;
      void _never;
      return {
        action: "unknown",
        status: "fail",
        resolution: "none",
        durationMs: 0,
        error: "unhandled step action",
      };
    }
  }
}

function skippedStep(step: Step): StepResult {
  const result: StepResult = {
    action: step.action,
    status: "skipped",
    resolution: "none",
    durationMs: 0,
    error: "goal timed out",
  };
  const description = stepDescription(step);
  if (description !== undefined) {
    result.description = description;
  }
  return result;
}

/**
 * Execute a goal under a hard timeout. On timeout, mark remaining steps skipped
 * with error "goal timed out" and return a failed GoalResult.
 */
export async function executeGoalWithTimeout(
  ctx: Omit<StepExecutorContext, "goalName">,
  goal: Goal,
  goalTimeoutMs: number,
): Promise<GoalResult> {
  const start = Date.now();
  const stepCtx: StepExecutorContext = { ...ctx, goalName: goal.name };
  const steps: StepResult[] = [];
  let timedOut = false;
  let abort = false;

  const timer = setTimeout(() => {
    timedOut = true;
    abort = true;
  }, goalTimeoutMs);

  try {
    console.log(`→ goal: ${goal.name}`);
    for (let i = 0; i < goal.steps.length; i++) {
      if (abort) {
        break;
      }
      const step = goal.steps[i];
      if (!step) continue;

      const label = stepDescription(step) ?? step.action;
      console.log(`  … step ${i + 1}/${goal.steps.length}: ${step.action} — ${label}`);

      const resultPromise = executeStep(stepCtx, step, i + 1);
      const result = await Promise.race([
        resultPromise,
        new Promise<null>((resolve) => {
          const check = setInterval(() => {
            if (abort) {
              clearInterval(check);
              resolve(null);
            }
          }, 100);
        }),
      ]);

      if (result === null) {
        // Step still running when timeout fired; wait briefly then mark skipped.
        void resultPromise.catch((err: unknown) => {
          console.error(
            `demoguard: step error after goal timeout: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        });
        steps.push(skippedStep(step));
        break;
      }

      console.log(
        `  ${result.status === "pass" ? "✓" : "✗"} ${result.status} (${result.durationMs}ms)${
          result.error ? ` — ${result.error}` : ""
        }`,
      );
      steps.push(result);
    }

    if (timedOut) {
      for (let i = steps.length; i < goal.steps.length; i++) {
        const step = goal.steps[i];
        if (!step) continue;
        steps.push(skippedStep(step));
      }
    }
  } finally {
    clearTimeout(timer);
  }

  if (timedOut && steps.length === 0) {
    steps.push({
      action: "timeout",
      status: "fail",
      resolution: "none",
      durationMs: Date.now() - start,
      error: "goal timed out",
    });
  }

  const failed =
    timedOut ||
    steps.some((s) => s.status === "fail" || s.status === "vision_failed");

  return {
    name: goal.name,
    status: failed ? "fail" : "pass",
    durationMs: Date.now() - start,
    steps,
  };
}
