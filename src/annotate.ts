import sharp from "sharp";
import type { ViewportSize } from "./types.js";
import {
  ANNOTATION_BOX_HEIGHT,
  ANNOTATION_BOX_WIDTH,
  ANNOTATION_STROKE,
} from "./config.js";

export interface AnnotateOptions {
  coords?: { x: number; y: number };
  viewport: ViewportSize;
  label: string;
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function buildOverlaySvg(opts: AnnotateOptions): Buffer {
  const { width, height } = opts.viewport;
  const stroke = ANNOTATION_STROKE;
  const safeLabel = escapeXml(opts.label);

  let rect = "";
  if (opts.coords) {
    const boxW = ANNOTATION_BOX_WIDTH;
    const boxH = ANNOTATION_BOX_HEIGHT;
    const x = Math.max(0, Math.round(opts.coords.x - boxW / 2));
    const y = Math.max(0, Math.round(opts.coords.y - boxH / 2));
    const clampedW = Math.min(boxW, width - x);
    const clampedH = Math.min(boxH, height - y);
    rect = `<rect x="${x}" y="${y}" width="${clampedW}" height="${clampedH}" fill="none" stroke="#FF0000" stroke-width="${stroke}" />`;
  } else {
    rect = `<rect x="${stroke / 2}" y="${stroke / 2}" width="${width - stroke}" height="${height - stroke}" fill="none" stroke="#FF0000" stroke-width="${stroke}" />`;
  }

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
  ${rect}
  <rect x="8" y="8" width="${Math.min(width - 16, Math.max(200, safeLabel.length * 7))}" height="28" fill="#FF0000" fill-opacity="0.85" rx="2" />
  <text x="14" y="27" font-family="sans-serif" font-size="14" fill="#FFFFFF">${safeLabel}</text>
</svg>`;

  return Buffer.from(svg);
}

export async function annotateFailure(
  png: Buffer,
  opts: AnnotateOptions,
): Promise<Buffer> {
  const overlay = buildOverlaySvg(opts);
  return sharp(png)
    .composite([{ input: overlay, top: 0, left: 0 }])
    .png()
    .toBuffer();
}
