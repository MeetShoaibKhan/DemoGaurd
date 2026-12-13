import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import yaml from "js-yaml";
import { ZodError } from "zod";
import { DemoguardConfigSchema, type DemoguardConfig } from "./types.js";

export class YamlLoadError extends Error {
  override readonly name = "YamlLoadError";

  constructor(message: string) {
    super(message);
  }
}

function formatZodError(err: ZodError): string {
  return err.issues
    .map((issue) => {
      const path =
        issue.path.length > 0 ? issue.path.map(String).join(".") : "(root)";
      return `${path}: ${issue.message}`;
    })
    .join("\n");
}

export function loadGoalsFile(path: string): DemoguardConfig {
  const absolute = resolve(path);
  if (!existsSync(absolute)) {
    throw new YamlLoadError(`Goals file not found: ${path}`);
  }

  let rawText: string;
  try {
    rawText = readFileSync(absolute, "utf8");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new YamlLoadError(`Could not read goals file: ${path} (${message})`);
  }

  let parsed: unknown;
  try {
    parsed = yaml.load(rawText);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new YamlLoadError(`YAML parse error in ${path}: ${message}`);
  }

  try {
    return DemoguardConfigSchema.parse(parsed);
  } catch (err) {
    if (err instanceof ZodError) {
      throw new YamlLoadError(
        `Goals validation failed in ${path}:\n${formatZodError(err)}`,
      );
    }
    throw err;
  }
}
