import type { FeedItemPayload } from "@ofp/shared";

/** The item's outbound link when it is a valid http(s) URL, otherwise null. */
export function resolveOpenSourceUrl(item: FeedItemPayload): string | null {
  const value = typeof item.external_url === "string" ? item.external_url.trim() : "";
  if (!value || value.toLowerCase() === "about:blank") {
    return null;
  }
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}
