import { z } from "zod";

export const ClickStepSchema = z.object({
  action: z.literal("click"),
  description: z.string().min(1),
});

export const FillStepSchema = z.object({
  action: z.literal("fill"),
  description: z.string().min(1),
  value: z.string(),
});

export const ExpectVisibleStepSchema = z.object({
  action: z.literal("expect_visible"),
  description: z.string().min(1),
});

export const ExpectTextStepSchema = z.object({
  action: z.literal("expect_text"),
  text: z.string().min(1),
});

export const ExpectDownloadStepSchema = z.object({
  action: z.literal("expect_download"),
  filename_contains: z.string().min(1),
});

export const StepSchema = z.discriminatedUnion("action", [
  ClickStepSchema,
  FillStepSchema,
  ExpectVisibleStepSchema,
  ExpectTextStepSchema,
  ExpectDownloadStepSchema,
]);

export const GoalSchema = z.object({
  name: z.string().min(1),
  steps: z.array(StepSchema).min(1),
});

export const DemoguardConfigSchema = z
  .object({
    base_url: z.string().url().optional(),
    goals: z.array(GoalSchema).min(1),
  })
  .superRefine((config, ctx) => {
    const seen = new Set<string>();
    for (let i = 0; i < config.goals.length; i++) {
      const goal = config.goals[i];
      if (!goal) continue;
      if (seen.has(goal.name)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Duplicate goal name "${goal.name}"`,
          path: ["goals", i, "name"],
        });
      }
      seen.add(goal.name);
    }
  });

export const VlmCoordinateResponseSchema = z.object({
  x: z.number().int(),
  y: z.number().int(),
});

export const VlmVisibilityResponseSchema = z.object({
  visible: z.boolean(),
  reason: z.string(),
});

export type Step = z.infer<typeof StepSchema>;
export type Goal = z.infer<typeof GoalSchema>;
export type DemoguardConfig = z.infer<typeof DemoguardConfigSchema>;
export type ClickStep = z.infer<typeof ClickStepSchema>;
export type FillStep = z.infer<typeof FillStepSchema>;
export type ExpectVisibleStep = z.infer<typeof ExpectVisibleStepSchema>;
export type ExpectTextStep = z.infer<typeof ExpectTextStepSchema>;
export type ExpectDownloadStep = z.infer<typeof ExpectDownloadStepSchema>;
export type VlmCoordinateResponse = z.infer<typeof VlmCoordinateResponseSchema>;
export type VlmVisibilityResponse = z.infer<typeof VlmVisibilityResponseSchema>;

export type StepStatus = "pass" | "fail" | "vision_failed" | "skipped";
export type ResolutionMethod = "dom" | "vision" | "none";

export interface StepResult {
  action: string;
  description?: string;
  status: StepStatus;
  resolution: ResolutionMethod;
  durationMs: number;
  error?: string;
  screenshotPath?: string;
  coords?: { x: number; y: number };
}

export interface GoalResult {
  name: string;
  status: "pass" | "fail";
  durationMs: number;
  steps: StepResult[];
}

export interface RunReport {
  tool: "demoguard";
  version: string;
  startedAt: string;
  finishedAt: string;
  targetUrl: string;
  model: string;
  viewport: { width: number; height: number };
  visionEnabled: boolean;
  totals: { goals: number; passed: number; failed: number };
  goals: GoalResult[];
  setupError?: string;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export interface ResolveSuccessDom {
  method: "dom";
  element: import("playwright").Locator;
}

export interface ResolveSuccessVision {
  method: "vision";
  coords: { x: number; y: number };
}

export interface ResolveNone {
  method: "none";
}

export type ResolveResult =
  | ResolveSuccessDom
  | ResolveSuccessVision
  | ResolveNone;

export interface VlmLocateSuccess {
  ok: true;
  coords: { x: number; y: number };
}

export interface VlmLocateFailure {
  ok: false;
  error: string;
}

export type VlmLocateResult = VlmLocateSuccess | VlmLocateFailure;

export interface VlmVisibilitySuccess {
  ok: true;
  visible: boolean;
  reason: string;
}

export interface VlmVisibilityFailure {
  ok: false;
  error: string;
}

export type VlmVisibilityResult = VlmVisibilitySuccess | VlmVisibilityFailure;
