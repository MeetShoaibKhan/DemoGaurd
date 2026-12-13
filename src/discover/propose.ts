import { z } from "zod";
import { GoalSchema, StepSchema, type Goal } from "../types.js";
import { chatJson } from "../vlm.js";
import type { PageInventory } from "./inventory.js";
import { isDestructiveName } from "./safety.js";
import type { RankedGoal } from "./templates.js";

const ProposedGoalSchema = z.object({
  name: z.string().min(1),
  confidence: z.number().min(0).max(1).optional(),
  steps: z.array(StepSchema).min(1),
});

const ProposeResponseSchema = z.object({
  goals: z.array(ProposedGoalSchema),
});

function extractQuoted(text: string): string[] {
  const out: string[] = [];
  const re = /'([^']+)'|"([^"]+)"/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const q = match[1] ?? match[2];
    if (q) out.push(q);
  }
  return out;
}

function isGrounded(goal: Goal, inventory: PageInventory): boolean {
  const names = inventory.controls.map((c) => c.name.toLowerCase());
  if (names.length === 0) return false;

  for (const step of goal.steps) {
    if (
      step.action === "click" ||
      step.action === "fill" ||
      step.action === "expect_visible"
    ) {
      const desc = step.description.toLowerCase();
      const quoted = extractQuoted(step.description).map((q) => q.toLowerCase());

      const hitQuoted = quoted.some((q) =>
        names.some((n) => n === q || n.includes(q) || q.includes(n)),
      );
      const hitSubstring = names.some((n) => desc.includes(n));

      if (!hitQuoted && !hitSubstring) {
        return false;
      }

      // Reject destructive click targets
      if (step.action === "click") {
        const label = quoted[0] ?? step.description;
        if (isDestructiveName(label)) return false;
      }

      // Fills must use TODO_VALUE
      if (step.action === "fill" && step.value !== "TODO_VALUE") {
        // Coerce later; treat as ungrounded if inventing secrets
        if (step.value.trim().length > 0 && step.value !== "TODO_VALUE") {
          return false;
        }
      }
    }
  }
  return true;
}

function buildPrompt(inventory: PageInventory): string {
  const compact = inventory.controls.map((c) => ({
    role: c.role,
    name: c.name,
  }));

  return `You are helping write smoke-test goals for a web app.
You are looking at a screenshot of the page at URL: ${inventory.url}
Page title: ${inventory.title || "(none)"}

Here is a compact inventory of visible interactive controls (JSON):
${JSON.stringify(compact, null, 2)}

Propose up to 3 short smoke-test goals for THIS page only.

Return ONLY a JSON object:
{
  "goals": [
    {
      "name": "<short goal name>",
      "confidence": <number 0 to 1>,
      "steps": [ ... ]
    }
  ]
}

Each step must use exactly one of these actions:
- { "action": "click", "description": "..." }
- { "action": "fill", "description": "...", "value": "TODO_VALUE" }
- { "action": "expect_visible", "description": "..." }
- { "action": "expect_text", "text": "..." }
- { "action": "expect_download", "filename_contains": "..." }

Rules:
- Only reference controls that appear in the inventory (use their names in quotes).
- Prefer 2-4 steps per goal.
- For fill steps, value MUST be exactly "TODO_VALUE".
- Do not propose logout, delete, pay, purchase, or other destructive actions.
- Do not invent controls that are not in the inventory.
- Do not include markdown or explanation outside the JSON object.`;
}

export async function proposeGoalsForPage(opts: {
  model: string;
  inventory: PageInventory;
  imageBase64: string;
}): Promise<RankedGoal[]> {
  const prompt = buildPrompt(opts.inventory);
  const chat = await chatJson({
    model: opts.model,
    prompt,
    imageBase64: opts.imageBase64,
  });

  if (!chat.ok) {
    console.error(`demoguard discover: VLM propose failed: ${chat.error}`);
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(chat.content);
  } catch {
    console.error(
      `demoguard discover: VLM propose non-JSON: ${chat.content.slice(0, 200)}`,
    );
    return [];
  }

  const validated = ProposeResponseSchema.safeParse(parsed);
  if (!validated.success) {
    console.error(
      `demoguard discover: VLM propose schema failed: ${validated.error.message}`,
    );
    return [];
  }

  const ranked: RankedGoal[] = [];
  for (const proposed of validated.data.goals) {
    // Normalize fill values to TODO_VALUE
    const steps = proposed.steps.map((step) => {
      if (step.action === "fill") {
        return { ...step, value: "TODO_VALUE" };
      }
      return step;
    });

    const goalParse = GoalSchema.safeParse({
      name: proposed.name,
      steps,
    });
    if (!goalParse.success) continue;

    const goal = goalParse.data;
    if (!isGrounded(goal, opts.inventory)) {
      console.error(
        `demoguard discover: dropping ungrounded VLM goal "${goal.name}"`,
      );
      continue;
    }

    ranked.push({
      goal,
      confidence: proposed.confidence ?? 0.6,
      source: "vlm",
    });
  }

  return ranked;
}
