import { describe, expect, it } from "vitest";
import { normalizeHttpUrl, withOpenSourceLinks } from "../../src/services/links";

describe("normalizeHttpUrl", () => {
  it("returns valid http(s) links", () => {
    expect(normalizeHttpUrl("https://www.sec.gov/Archives/edgar/data/1045810/x.htm")).toBe("https://www.sec.gov/Archives/edgar/data/1045810/x.htm");
    expect(normalizeHttpUrl("  http://example.com/path  ")).toBe("http://example.com/path");
  });

  it("rejects empty values, about:blank and non-http schemes", () => {
    for (const value of [null, undefined, "", "   ", "about:blank", "javascript:alert(1)", "data:text/html,x", "ftp://example.com/", "not a url"]) {
      expect(normalizeHttpUrl(value)).toBeNull();
    }
  });
});

describe("withOpenSourceLinks", () => {
  it("normalises every item's outbound link", () => {
    const base = {
      item_type: "sec_filing" as const,
      event_time: "2026-12-01T00:00:00Z",
      headline: "Filing",
      entities: [],
      source: { name: "SEC EDGAR", policy_url: "" },
      license: { code: "SEC_EDGAR", commercial_status: "allowed" as const, attribution_text: "" }
    };
    const items = withOpenSourceLinks([
      { ...base, item_id: "a", external_url: "https://www.sec.gov/x" },
      { ...base, item_id: "b", external_url: "javascript:alert(1)" }
    ]);
    expect(items.map((item) => item.external_url)).toEqual(["https://www.sec.gov/x", null]);
  });
});
