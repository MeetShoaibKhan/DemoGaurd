import { Ollama } from "ollama";
import {
  VlmCoordinateResponseSchema,
  VlmVisibilityResponseSchema,
  type ViewportSize,
  type VlmLocateResult,
  type VlmVisibilityResult,
} from "./types.js";
import {
  VLM_FALLBACKS,
  resolveVlmTimeoutMs,
  resolveVlmUrl,
} from "./config.js";

function createClient(): Ollama {
  return new Ollama({ host: resolveVlmUrl() });
}

function locatePrompt(
  description: string,
  viewport: ViewportSize,
): string {
  const width = viewport.width;
  const height = viewport.height;
  return `You are looking at a screenshot of a web page.
Viewport size: ${width}x${height} pixels.

Find the UI element described as: "${description}"

Return ONLY a JSON object with these exact keys:
{ "x": <integer>, "y": <integer> }

Rules:
- x and y are the centre point of the element in screenshot pixels.
- 0,0 is the top-left corner.
- x must be between 0 and ${width - 1}. y must be between 0 and ${height - 1}.
- If the element is not visible or you cannot find it, return { "x": -1, "y": -1 }.
- Do not include any other text, explanation, or markdown.`;
}

function visibilityPrompt(description: string): string {
  return `You are looking at a screenshot of a web page.

Question: Is the following visible on this page?
"${description}"

Return ONLY a JSON object:
{ "visible": <true|false>, "reason": "<one short sentence>" }`;
}

export type ChatJsonResult =
  | { ok: true; content: string }
  | { ok: false; error: string };

export async function chatJson(opts: {
  model: string;
  prompt: string;
  imageBase64: string;
}): Promise<ChatJsonResult> {
  const timeoutMs = resolveVlmTimeoutMs();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const client = createClient();

  try {
    const chatPromise = client.chat({
      model: opts.model,
      messages: [
        {
          role: "user",
          content: opts.prompt,
          images: [opts.imageBase64],
        },
      ],
      format: "json",
      options: { temperature: 0 },
    });

    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      controller.signal.addEventListener("abort", () => {
        reject(new Error(`VLM call timed out after ${timeoutMs}ms`));
      });
    });

    const response = await Promise.race([chatPromise, timeoutPromise]);

    const content =
      typeof response.message?.content === "string"
        ? response.message.content
        : "";
    return { ok: true, content };
  } catch (err) {
    if (
      err instanceof Error &&
      (err.name === "AbortError" || /timed out|aborted|timeout/i.test(err.message))
    ) {
      return {
        ok: false,
        error: `VLM call timed out after ${timeoutMs}ms`,
      };
    }
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `VLM call failed: ${message}` };
  } finally {
    clearTimeout(timer);
  }
}

export async function locateWithVlm(opts: {
  model: string;
  description: string;
  imageBase64: string;
  viewport: ViewportSize;
}): Promise<VlmLocateResult> {
  const prompt = locatePrompt(opts.description, opts.viewport);
  const chat = await chatJson({
    model: opts.model,
    prompt,
    imageBase64: opts.imageBase64,
  });

  if (!chat.ok) {
    console.error(`demoguard: ${chat.error}`);
    return { ok: false, error: chat.error };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(chat.content);
  } catch {
    console.error(`demoguard: VLM returned non-JSON: ${chat.content}`);
    return {
      ok: false,
      error: `VLM returned non-JSON: ${chat.content.slice(0, 200)}`,
    };
  }

  const validated = VlmCoordinateResponseSchema.safeParse(parsed);
  if (!validated.success) {
    console.error(`demoguard: VLM coordinate schema failed: ${chat.content}`);
    return {
      ok: false,
      error: `VLM response failed validation: ${validated.error.message}`,
    };
  }

  const { x, y } = validated.data;
  if (x < 0 || y < 0) {
    return {
      ok: false,
      error: `VLM could not locate: ${opts.description}`,
    };
  }

  if (x >= opts.viewport.width || y >= opts.viewport.height) {
    console.error(
      `demoguard: VLM coords out of bounds: (${x}, ${y}) for viewport ${opts.viewport.width}x${opts.viewport.height}`,
    );
    return {
      ok: false,
      error: `VLM returned out-of-bounds coordinates: (${x}, ${y})`,
    };
  }

  return { ok: true, coords: { x, y } };
}

export async function verifyVisibilityWithVlm(opts: {
  model: string;
  description: string;
  imageBase64: string;
}): Promise<VlmVisibilityResult> {
  const prompt = visibilityPrompt(opts.description);
  const chat = await chatJson({
    model: opts.model,
    prompt,
    imageBase64: opts.imageBase64,
  });

  if (!chat.ok) {
    console.error(`demoguard: ${chat.error}`);
    return { ok: false, error: chat.error };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(chat.content);
  } catch {
    console.error(`demoguard: VLM returned non-JSON: ${chat.content}`);
    return {
      ok: false,
      error: `VLM returned non-JSON: ${chat.content.slice(0, 200)}`,
    };
  }

  const validated = VlmVisibilityResponseSchema.safeParse(parsed);
  if (!validated.success) {
    console.error(`demoguard: VLM visibility schema failed: ${chat.content}`);
    return {
      ok: false,
      error: `VLM response failed validation: ${validated.error.message}`,
    };
  }

  return {
    ok: true,
    visible: validated.data.visible,
    reason: validated.data.reason,
  };
}

export interface OllamaTagsResponse {
  models?: Array<{ name?: string; model?: string }>;
}

function listModelNames(tags: OllamaTagsResponse): string[] {
  return (tags.models ?? [])
    .map((m) => m.name ?? m.model ?? "")
    .filter((n) => n.length > 0);
}

function modelIsListed(names: string[], model: string): boolean {
  return names.some(
    (n) =>
      n === model ||
      n.startsWith(`${model}:`) ||
      n.startsWith(`${model}-`),
  );
}

function formatLoadError(model: string, detail: string): string {
  if (/qwen25vl|unknown model architecture/i.test(detail)) {
    return [
      `Vision model "${model}" cannot load on this Ollama build (${detail.slice(0, 120)}…).`,
      `qwen2.5vl is currently broken on Ollama 0.40.x.`,
      `Fix: ollama pull moondream && rerun, or pass --vlm moondream`,
      `Or use --no-vision for DOM-only mode.`,
    ].join(" ");
  }
  return `Vision model "${model}" failed to load: ${detail}`;
}

/** 1x1 PNG — enough to exercise the multimodal path without heavy I/O. */
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

async function probeModelLoad(model: string): Promise<
  { ok: true } | { ok: false; error: string }
> {
  const chat = await chatJson({
    model,
    prompt:
      'Return ONLY JSON: { "x": -1, "y": -1 }. Do not include any other text.',
    imageBase64: TINY_PNG_BASE64,
  });
  if (!chat.ok) {
    return { ok: false, error: chat.error };
  }
  return { ok: true };
}

/**
 * Ensure Ollama is up, pick a working vision model (requested or fallback),
 * and smoke-test that it can accept an image.
 */
export async function preflightOllama(requestedModel: string): Promise<string> {
  const base = resolveVlmUrl();
  let response: Response;
  try {
    response = await fetch(`${base}/api/tags`);
  } catch {
    throw new Error("Ollama is not running. Start it with: ollama serve");
  }

  if (!response.ok) {
    throw new Error("Ollama is not running. Start it with: ollama serve");
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error("Ollama is not running. Start it with: ollama serve");
  }

  const tags = body as OllamaTagsResponse;
  const names = listModelNames(tags);

  const candidates: string[] = [];
  const add = (m: string): void => {
    if (!candidates.includes(m)) candidates.push(m);
  };
  add(requestedModel);
  for (const fb of VLM_FALLBACKS) {
    add(fb);
  }

  const listed = candidates.filter((m) => modelIsListed(names, m));
  if (listed.length === 0) {
    throw new Error(
      `No usable vision model found. Pull one with: ollama pull moondream`,
    );
  }

  const errors: string[] = [];
  for (const model of listed) {
    console.error(`demoguard: probing vision model "${model}"…`);
    const probe = await probeModelLoad(model);
    if (probe.ok) {
      if (model !== requestedModel) {
        console.error(
          `demoguard: requested "${requestedModel}" is unavailable/broken; using "${model}"`,
        );
      } else {
        console.error(`demoguard: vision model ready — ${model}`);
      }
      return model;
    }
    errors.push(`${model}: ${probe.error}`);
    console.error(`demoguard: probe failed for ${model}: ${probe.error}`);
  }

  const detail = errors.join(" | ");
  throw new Error(formatLoadError(requestedModel, detail));
}
