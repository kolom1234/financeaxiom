import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../../src/index";
import { createMockEnv } from "../helpers/mockEnv";
import { MemoryStore } from "../../src/services/store";

async function responseJson(response: Response): Promise<any> {
  return response.json();
}

describe("worker API routes", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns feed with license payload", async () => {
    const response = await worker.fetch(new Request("http://localhost/api/feed?tab=latest"), createMockEnv());
    expect(response.status).toBe(200);
    const payload = await responseJson(response);
    expect(payload.ok).toBe(true);
    expect(payload.data.items[0].license).toBeDefined();
  });

  it("supports feed search by entity ticker", async () => {
    const response = await worker.fetch(
      new Request("http://localhost/api/feed?tab=latest&query=nvda"),
      createMockEnv()
    );
    expect(response.status).toBe(200);
    const payload = await responseJson(response);
    expect(payload.ok).toBe(true);
    expect(payload.data.items.length).toBeGreaterThan(0);
    const hasNvidiaEntity = payload.data.items.some((item: any) =>
      (item.entities ?? []).some(
        (entity: any) => entity?.name?.toLowerCase?.().includes("nvidia") || entity?.primary_ticker === "NVDA"
      )
    );
    expect(hasNvidiaEntity).toBe(true);
  });

  it("blocks conditional-license series from public series endpoint", async () => {
    const env = createMockEnv();
    const store = MemoryStore.get();
    const blockedSeriesId = `blocked-series-${Date.now()}`;

    store.series.push({
      series_id: blockedSeriesId,
      title: "Blocked Conditional Series",
      source: {
        name: "OECD",
        policy_url: "https://www.oecd.org/en/about/terms-conditions.html"
      },
      license: {
        code: "OECD_CONDITIONAL",
        commercial_status: "conditional",
        attribution_text: "Source: OECD (license review required)."
      },
      units: "%",
      is_derived: false,
      raw_locked: false,
      observations: [{ obs_date: "2026-01-01", value_raw: "6.1", value_num: 6.1 }]
    });

    try {
      const response = await worker.fetch(
        new Request(`http://localhost/api/series/${encodeURIComponent(blockedSeriesId)}?mode=raw`),
        env
      );
      const payload = await responseJson(response);

      expect(response.status).toBe(404);
      expect(payload.ok).toBe(false);
      expect(payload.error.message).toMatch(/Series not found/);
    } finally {
      const index = store.series.findIndex((entry) => entry.series_id === blockedSeriesId);
      if (index >= 0) {
        store.series.splice(index, 1);
      }
    }
  });

  it("filters conditional-license items from public entity endpoint", async () => {
    const env = createMockEnv();
    const store = MemoryStore.get();
    const blockedItemId = `itm-blocked-${Date.now()}`;

    store.contentItems.push({
      item_id: blockedItemId,
      item_type: "analysis",
      event_time: new Date().toISOString(),
      headline_generated: "OECD labor dataset queued for policy clearance",
      summary_generated: "Conditional-license dataset pending review.",
      external_url: "https://www.oecd.org/",
      source_name: "OECD",
      source_policy_url: "https://www.oecd.org/en/about/terms-conditions.html",
      license_code: "OECD_CONDITIONAL",
      commercial_status: "conditional",
      attribution_text: "Source: OECD (license review required).",
      disclaimer_text: "Blocked from production unless cleared.",
      entity_slugs: ["nvidia"],
      is_breaking: false,
      region: "GLOBAL",
      meta: { status: "quarantine" }
    });

    try {
      const response = await worker.fetch(new Request("http://localhost/api/entity/nvidia"), env);
      const payload = await responseJson(response);

      expect(response.status).toBe(200);
      expect(payload.ok).toBe(true);
      expect(payload.data.items.some((item: any) => item.item_id === blockedItemId)).toBe(false);
      expect(payload.data.items.every((item: any) => item.license?.commercial_status === "allowed")).toBe(true);
    } finally {
      const index = store.contentItems.findIndex((entry) => entry.item_id === blockedItemId);
      if (index >= 0) {
        store.contentItems.splice(index, 1);
      }
    }
  });


  it("no longer serves the removed account, alert, push and stream routes", async () => {
    const env = createMockEnv();
    const requests = [
      new Request("http://localhost/api/alerts/rules"),
      new Request("http://localhost/api/stream?tab=filings"),
      new Request("http://localhost/api/push/config"),
      new Request("http://localhost/api/account/audit"),
      new Request("http://localhost/api/auth/login", { method: "POST", body: "{}" }),
      new Request("http://localhost/api/push/subscribe", { method: "POST", body: "{}" }),
      new Request("http://localhost/api/account/delete", { method: "POST", body: "{}" }),
      new Request("http://localhost/api/alerts/rules/00000000-0000-4000-8000-000000000001", { method: "DELETE" })
    ];
    for (const request of requests) {
      const response = await worker.fetch(request, env);
      expect(response.status, `${request.method} ${new URL(request.url).pathname}`).toBe(404);
    }
  });

  it("rejects the removed feed tabs and serves only dashboard item types", async () => {
    const env = createMockEnv();
    for (const tab of ["breaking", "newsindex"]) {
      const response = await worker.fetch(new Request(`http://localhost/api/feed?tab=${tab}`), env);
      expect(response.status).toBe(400);
    }
    for (const tab of ["latest", "filings", "macro"]) {
      const payload = await responseJson(await worker.fetch(new Request(`http://localhost/api/feed?tab=${tab}`), env));
      expect(payload.data.items.every((item: { item_type: string }) => ["sec_filing", "macro_update", "fact_flash"].includes(item.item_type))).toBe(true);
    }
  });

  it("drops unsafe outbound links from feed responses", async () => {
    const env = createMockEnv();
    MemoryStore.get().appendContentItem({
      item_id: "00000000-0000-4000-8000-00000000abcd",
      item_type: "sec_filing",
      event_time: new Date(Date.now() + 60_000).toISOString(),
      headline_generated: "[Filing] Example 8-K filed",
      summary_generated: null,
      external_url: "javascript:alert(1)",
      source_name: "SEC EDGAR",
      source_policy_url: "",
      license_code: "SEC_EDGAR",
      commercial_status: "allowed",
      attribution_text: "Source: SEC EDGAR (official).",
      entity_slugs: [],
      is_breaking: false,
      region: "US",
      meta: {}
    });

    const response = await worker.fetch(new Request("http://localhost/api/feed?tab=filings"), env);
    expect(response.status).toBe(200);
    const payload = await responseJson(response);
    const item = payload.data.items.find((entry: { item_id: string }) => entry.item_id === "00000000-0000-4000-8000-00000000abcd");
    expect(item.external_url).toBeNull();
  });
});
