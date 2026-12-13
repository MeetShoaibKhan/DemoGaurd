import type { ViewportSize } from "./types.js";

export const VERSION = "0.1.0";

export const DEFAULT_GOALS_PATH = "./demoguard.yaml";
export const DEFAULT_OUT_DIR = "./demoguard_artifacts";
export const DEFAULT_VIEWPORT = "1280x800";
/**
 * Default vision model. Prefer moondream on current Ollama (0.40.x):
 * qwen2.5vl:3b fails to load with "unknown model architecture: 'qwen25vl'".
 */
export const DEFAULT_VLM = "moondream";

/** Tried in order when the configured model is missing or fails to load. */
export const VLM_FALLBACKS = [
  "moondream",
  "moondream:latest",
  "llava-phi3",
  "llava:7b",
  "qwen2.5vl:3b",
] as const;
export const DEFAULT_DISCOVER_OUT = "./demoguard.discovered.yaml";
export const DEFAULT_MAX_PAGES = 12;
export const DEFAULT_MAX_GOALS = 10;
export const MAX_CONTROLS_PER_PAGE = 40;
export const DEFAULT_VLM_URL = "http://localhost:11434";
export const DEFAULT_VLM_TIMEOUT_MS = 30_000;
export const DEFAULT_GOAL_TIMEOUT_MS = 120_000;
export const DEFAULT_NAV_TIMEOUT_MS = 30_000;

/** Per Stage A locator attempt timeout (ms). */
export const DOM_LOCATOR_TIMEOUT_MS = 1_500;

/** Settle delay after click before pixel-diff (ms). */
export const CLICK_SETTLE_MS = 500;

/** Channel delta tolerance for pixel comparison. */
export const DIFF_CHANNEL_DELTA = 24;

/** Fraction of changed pixels below which a click is treated as no-op. */
export const DIFF_THRESHOLD = 0.001;

/** Download wait window for expect_download (ms). */
export const DOWNLOAD_TIMEOUT_MS = 15_000;

/** Soft networkidle wait after navigation (ms). */
export const NETWORK_IDLE_TIMEOUT_MS = 5_000;

/** Wait for expect_visible / expect_text assertions (ms). Override with DEMOGUARD_EXPECT_TIMEOUT_MS. */
export const DEFAULT_EXPECT_TIMEOUT_MS = 15_000;

export function resolveExpectTimeoutMs(): number {
  return envInt("DEMOGUARD_EXPECT_TIMEOUT_MS", DEFAULT_EXPECT_TIMEOUT_MS);
}

/** Annotation box size around failure coords. */
export const ANNOTATION_BOX_WIDTH = 120;
export const ANNOTATION_BOX_HEIGHT = 40;
export const ANNOTATION_STROKE = 3;

export function envString(name: string, fallback: string): string {
  const value = process.env[name];
  if (value === undefined || value.trim() === "") {
    return fallback;
  }
  return value;
}

export function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 0) {
    return fallback;
  }
  return n;
}

export function resolveVlmModel(cliOverride?: string): string {
  if (cliOverride !== undefined && cliOverride.trim() !== "") {
    return cliOverride;
  }
  return envString("DEMOGUARD_VLM", DEFAULT_VLM);
}

export function resolveVlmUrl(): string {
  return envString("DEMOGUARD_VLM_URL", DEFAULT_VLM_URL).replace(/\/$/, "");
}

export function resolveVlmTimeoutMs(): number {
  return envInt("DEMOGUARD_VLM_TIMEOUT_MS", DEFAULT_VLM_TIMEOUT_MS);
}

export function resolveGoalTimeoutMs(): number {
  return envInt("DEMOGUARD_GOAL_TIMEOUT_MS", DEFAULT_GOAL_TIMEOUT_MS);
}

export function resolveNavTimeoutMs(): number {
  return envInt("DEMOGUARD_NAV_TIMEOUT_MS", DEFAULT_NAV_TIMEOUT_MS);
}

export function parseViewport(input: string): ViewportSize {
  const match = /^(\d+)x(\d+)$/i.exec(input.trim());
  if (!match) {
    throw new Error(
      "Invalid --viewport. Expected <width>x<height>, e.g. 1280x800.",
    );
  }
  const width = Number.parseInt(match[1] ?? "", 10);
  const height = Number.parseInt(match[2] ?? "", 10);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
    throw new Error(
      "Invalid --viewport. Expected <width>x<height>, e.g. 1280x800.",
    );
  }
  return { width, height };
}

export function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.length > 0 ? slug : "goal";
}
