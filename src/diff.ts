import sharp from "sharp";
import { DIFF_CHANNEL_DELTA, DIFF_THRESHOLD } from "./config.js";

async function toRawRgb(
  png: Buffer,
): Promise<{ data: Buffer; width: number; height: number }> {
  const image = sharp(png);
  const meta = await image.metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (width < 1 || height < 1) {
    throw new Error("Screenshot has invalid dimensions for pixel diff");
  }
  const { data } = await image
    .ensureAlpha(0)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width, height };
}

export async function computeDiffFraction(
  before: Buffer,
  after: Buffer,
): Promise<number> {
  const a = await toRawRgb(before);
  const b = await toRawRgb(after);

  if (a.width !== b.width || a.height !== b.height) {
    throw new Error(
      `Screenshot size mismatch for diff: ${a.width}x${a.height} vs ${b.width}x${b.height}`,
    );
  }

  const totalPixels = a.width * a.height;
  if (totalPixels === 0) {
    return 0;
  }

  let changed = 0;
  const len = Math.min(a.data.length, b.data.length);
  for (let i = 0; i + 2 < len; i += 3) {
    const dr = Math.abs((a.data[i] ?? 0) - (b.data[i] ?? 0));
    const dg = Math.abs((a.data[i + 1] ?? 0) - (b.data[i + 1] ?? 0));
    const db = Math.abs((a.data[i + 2] ?? 0) - (b.data[i + 2] ?? 0));
    if (
      dr > DIFF_CHANNEL_DELTA ||
      dg > DIFF_CHANNEL_DELTA ||
      db > DIFF_CHANNEL_DELTA
    ) {
      changed += 1;
    }
  }

  return changed / totalPixels;
}

export async function hasVisualChange(
  before: Buffer,
  after: Buffer,
  threshold: number = DIFF_THRESHOLD,
): Promise<boolean> {
  const fraction = await computeDiffFraction(before, after);
  return fraction >= threshold;
}
