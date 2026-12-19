import type { FeedItemPayload } from "@ofp/shared";

/** Returns an http(s) URL or null; rejects other schemes (javascript:, data:, ...). */
export function normalizeHttpUrl(value: string | null | undefined): string | null {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed || trimmed.toLowerCase() === "about:blank") {
    return null;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/** Normalises every item's outbound link to a safe http(s) URL (or null). */
export function withOpenSourceLinks(items: FeedItemPayload[]): FeedItemPayload[] {
  return items.map((item) => ({ ...item, external_url: normalizeHttpUrl(item.external_url) }));
}
