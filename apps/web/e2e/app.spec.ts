import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.route("**/api/feed**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        data: {
          items: [
            {
              item_id: "itm-gdelt-1",
              item_type: "gdelt_link",
              event_time: "2026-02-16T10:00:00Z",
              headline: "NVIDIA index activity (10-minute): 84 mentions",
              summary: "Detected via index metadata. Open original sources for full coverage.",
              meta: { query: "NVIDIA", mention_count: 84, source_count: 3 },
              external_url: "https://api.gdeltproject.org/api/v2/doc/doc?query=NVIDIA&mode=artlist&format=html&sort=datedesc&maxrecords=5",
              entities: [{ slug: "nvidia", name: "NVIDIA", primary_ticker: "NVDA" }],
              source: { name: "GDELT", policy_url: "https://www.gdeltproject.org/about.html" },
              license: {
                code: "GDELT",
                commercial_status: "allowed",
                attribution_text: "Index data: GDELT (citation + link)."
              }
            }
          ],
          next_cursor: null
        },
        meta: {
          generated_at: "2026-02-16T00:00:00Z",
          cursor: null,
          cache: { hit: false, ttl: 60 }
        }
      })
    });
  });

  await page.route("**/api/indicators/key", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        data: {
          cards: [
            {
              series_id: "8a4c3f6e-1d2b-4c5d-9e8f-0a1b2c3d4e5f",
              series_code: "US_CPI_YOY",
              title: "US CPI YoY",
              units: "%",
              is_derived: true,
              latest_value: 2.7,
              period: "2026-01-01",
              yoy: null,
              change: -0.1,
              change_unit: "pp",
              sparkline: [2.5, 2.4, 2.6, 2.8, 2.7],
              source: { name: "BLS", policy_url: "https://www.bls.gov/developers/" },
              license: {
                code: "BLS_PUBLIC",
                commercial_status: "allowed",
                attribution_text: "Source: BLS."
              }
            }
          ]
        },
        meta: { generated_at: "2026-02-16T00:00:00Z", cursor: null, cache: { hit: false, ttl: 120 } }
      })
    });
  });
});

test("home renders feed and right panel indicators", async ({ page }) => {

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Market Pulse Feed" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Key Indicators" })).toBeVisible();
  await expect(page.locator(".feed-list .feed-headline").first()).toHaveText("NVIDIA Index Signal");
});

test("external links are safe", async ({ page }) => {

  await page.goto("/");
  const link = page.locator("a.external-link").first();
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
});

test("indicator cards show a percentage-point change for % series instead of a fake YoY", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("-0.10 pp").first()).toBeVisible();
});

test("API failure shows an unavailable state, never fabricated items", async ({ page }) => {
  await page.unroute("**/api/feed**");
  await page.route("**/api/feed**", async (route) => {
    await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ ok: false, error: { message: "store down" } }) });
  });
  await page.goto("/");
  await expect(page.getByText(/Live data is temporarily unavailable/)).toBeVisible();
  await expect(page.locator(".feed-list .feed-headline")).toHaveCount(0);
});

test("unknown entity shows not found instead of another company's news", async ({ page }) => {
  await page.route("**/api/entity/**", async (route) => {
    await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ ok: false, error: { message: "Entity not found." } }) });
  });
  await page.goto("/t/apple");
  await expect(page.getByText("Entity not found.")).toBeVisible();
  await expect(page.locator(".feed-list .feed-card")).toHaveCount(0);
});

test("new web works against the previous API's payloads (Pages can be deployed before the worker)", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  // Shapes recorded from the production API (old worker): no units/change/series_code,
  // period rendered as String(Date), numeric yoy, GDELT meta without counts.
  await page.unroute("**/api/indicators/key");
  await page.route("**/api/indicators/key", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        data: {
          cards: [
            {
              series_id: "fe24ffd5-0000-4000-8000-000000000001",
              title: "US 10Y Treasury Yield",
              latest_value: 5.01,
              period: "Tue Dec 08 2026 00:00:00 GMT+0000 (Coordinated Universal Time)",
              yoy: 0,
              sparkline: [4.9, 4.95, 5.01],
              source: { name: "Federal Reserve Board", policy_url: "https://www.federalreserve.gov/data.htm" },
              license: { code: "FRB_PUBLIC", commercial_status: "allowed", attribution_text: "Source: Federal Reserve Board." }
            }
          ]
        },
        meta: { generated_at: "2026-12-10T00:00:00Z", cursor: null, cache: { hit: false, ttl: 120 } }
      })
    });
  });

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Key Indicators" })).toBeVisible();
  await expect(page.getByText("2026-12-08").first()).toBeVisible();
  expect(pageErrors).toEqual([]);
});
