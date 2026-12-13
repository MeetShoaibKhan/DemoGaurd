import type { Goal } from "../types.js";
import type { NavEdge } from "./crawl.js";
import type { PageInventory } from "./inventory.js";
import { isDestructiveName } from "./safety.js";

export interface RankedGoal {
  goal: Goal;
  confidence: number;
  source: "template" | "vlm";
}

function roleWord(role: string): string {
  switch (role) {
    case "link":
      return "link";
    case "button":
      return "button";
    case "tab":
      return "tab";
    case "menuitem":
      return "menu item";
    case "textbox":
      return "input";
    case "checkbox":
      return "checkbox";
    default:
      return "element";
  }
}

export function goalsFromEdges(edges: NavEdge[]): RankedGoal[] {
  const ranked: RankedGoal[] = [];

  for (const edge of edges) {
    if (isDestructiveName(edge.controlName)) continue;

    const name = `Open ${edge.controlName}`;
    const clickDescription = `the '${edge.controlName}' link`;

    const steps: Goal["steps"] = [
      { action: "click", description: clickDescription },
    ];

    if (edge.toTitle.trim().length > 0) {
      steps.push({
        action: "expect_visible",
        description: `the page titled '${edge.toTitle}'`,
      });
    } else {
      steps.push({
        action: "expect_text",
        text: edge.controlName,
      });
    }

    ranked.push({
      goal: { name, steps },
      confidence: 0.7,
      source: "template",
    });
  }

  return ranked;
}

export function goalsFromStartPage(inventory: PageInventory): RankedGoal[] {
  const ranked: RankedGoal[] = [];

  for (const control of inventory.controls) {
    if (isDestructiveName(control.name)) continue;

    if (control.role === "textbox") {
      ranked.push({
        goal: {
          name: `Fill ${control.name}`,
          steps: [
            {
              action: "fill",
              description: `the '${control.name}' input`,
              value: "TODO_VALUE",
            },
            {
              action: "expect_visible",
              description: `the '${control.name}' input`,
            },
          ],
        },
        confidence: 0.4,
        source: "template",
      });
      continue;
    }

    if (
      control.role === "button" ||
      control.role === "tab" ||
      control.role === "menuitem"
    ) {
      // Skip buttons already covered as nav edges when possible; still propose visibility smoke
      ranked.push({
        goal: {
          name: `Click ${control.name}`,
          steps: [
            {
              action: "click",
              description: `the '${control.name}' ${roleWord(control.role)}`,
            },
          ],
        },
        confidence: 0.45,
        source: "template",
      });
    }
  }

  return ranked;
}

export function uniqueGoalNames(goals: RankedGoal[]): RankedGoal[] {
  const used = new Map<string, number>();
  const out: RankedGoal[] = [];

  for (const item of goals) {
    let name = item.goal.name;
    const base = name;
    const count = used.get(base) ?? 0;
    if (count > 0) {
      name = `${base} (${count + 1})`;
    }
    used.set(base, count + 1);
    out.push({
      ...item,
      goal: { ...item.goal, name },
    });
  }

  return out;
}

export function mergeAndCapGoals(
  templateGoals: RankedGoal[],
  vlmGoals: RankedGoal[],
  maxGoals: number,
): Goal[] {
  const combined = [...vlmGoals, ...templateGoals].sort(
    (a, b) => b.confidence - a.confidence,
  );

  // Dedupe by normalized step signatures
  const seen = new Set<string>();
  const selected: RankedGoal[] = [];

  for (const item of combined) {
    const sig = item.goal.steps
      .map((s) => {
        if (s.action === "click" || s.action === "fill" || s.action === "expect_visible") {
          return `${s.action}:${"description" in s ? s.description.toLowerCase() : ""}`;
        }
        if (s.action === "expect_text") {
          return `expect_text:${s.text.toLowerCase()}`;
        }
        return `expect_download:${s.filename_contains.toLowerCase()}`;
      })
      .join("|");
    if (seen.has(sig)) continue;
    seen.add(sig);
    selected.push(item);
    if (selected.length >= maxGoals) break;
  }

  return uniqueGoalNames(selected).map((r) => r.goal);
}
