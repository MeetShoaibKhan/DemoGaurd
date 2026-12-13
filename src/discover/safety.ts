const DESTRUCTIVE_PATTERNS: RegExp[] = [
  /\blog\s*out\b/i,
  /\blogout\b/i,
  /\bsign\s*out\b/i,
  /\bdelete\b/i,
  /\bremove\b/i,
  /\bdestroy\b/i,
  /\buninstall\b/i,
  /\bpay\b/i,
  /\bpurchase\b/i,
  /\bcheckout\b/i,
  /\bcancel\s+subscription\b/i,
  /\bclose\s+account\b/i,
];

const NAV_NAME_PATTERN =
  /\b(settings|profile|dashboard|home|docs|documentation|account|billing|inbox|messages|reports|analytics|overview|users|team|projects|help|about|export|import)\b/i;

const TRACKING_PARAMS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "gclid",
  "fbclid",
  "mc_cid",
  "mc_eid",
]);

export function isDestructiveName(name: string): boolean {
  const trimmed = name.trim();
  if (trimmed.length === 0) return false;
  return DESTRUCTIVE_PATTERNS.some((re) => re.test(trimmed));
}

export function looksLikeNavName(name: string): boolean {
  return NAV_NAME_PATTERN.test(name);
}

export function normalizeUrl(raw: string, baseOrigin: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(raw, baseOrigin);
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }

  let base: URL;
  try {
    base = new URL(baseOrigin);
  } catch {
    return null;
  }

  if (parsed.origin !== base.origin) {
    return null;
  }

  parsed.hash = "";
  const params = parsed.searchParams;
  for (const key of [...params.keys()]) {
    if (TRACKING_PARAMS.has(key.toLowerCase())) {
      params.delete(key);
    }
  }
  const search = params.toString();
  parsed.search = search.length > 0 ? `?${search}` : "";

  return `${parsed.origin}${parsed.pathname}${parsed.search}`;
}

export function isSameOrigin(candidate: string, baseOrigin: string): boolean {
  return normalizeUrl(candidate, baseOrigin) !== null;
}
