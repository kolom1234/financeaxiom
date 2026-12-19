import { describe, expect, it } from "vitest";
import { MemoryStore } from "../../src/services/store";
import type { InternalContentItem } from "../../src/types";

describe("memory store safeguards", () => {
  it("caps content items when fallback ingest appends continuously", () => {
    const store = MemoryStore.get();
    for (let index = 0; index < 700; index += 1) {
      const item: InternalContentItem = {
        item_id: `content-cap-${index}`,
        item_type: "sec_filing",
        event_time: new Date(Date.now() + index * 1000).toISOString(),
        headline_generated: `Synthetic headline ${index}`,
        summary_generated: "Synthetic summary",
        external_url: "https://www.sec.gov/",
        source_name: "SEC EDGAR",
        source_policy_url: "https://www.sec.gov/",
        license_code: "SEC_EDGAR",
        commercial_status: "allowed",
        attribution_text: "Source: SEC EDGAR (official).",
        disclaimer_text: "Publisher content is not hosted on this site.",
        entity_slugs: [],
        is_breaking: true,
        region: "GLOBAL",
        meta: { index }
      };
      store.appendContentItem(item);
    }

    expect(store.contentItems.length).toBeLessThanOrEqual(500);
  });
});
