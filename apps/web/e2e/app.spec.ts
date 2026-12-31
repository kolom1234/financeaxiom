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
              item_id: "itm-sec-1",
              item_type: "sec_filing",
              event_time: "2026-02-16T10:00:00Z",
              headline: "[Filing] NVIDIA 8-K filed",
              summary: "Filed recently. Open SEC.gov for the official document.",
              meta: { form_type: "8-K", accession: "0001045810-26-000010" },
              external_url: "https://www.sec.gov/Archives/edgar/data/1045810/000104581026000010/nvda-20260216x8k.htm",
              entities: [{ slug: "nvidia", name: "NVIDIA", primary_ticker: "NVDA" }],
              source: { name: "SEC EDGAR", policy_url: "https://www.sec.gov/search-filings/edgar-search-assistance/accessing-edgar-data" },
              license: {
                code: "SEC_EDGAR",
                commercial_status: "allowed",
                attribution_text: "Source: SEC EDGAR (official)."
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
  await expect(page.locator(".feed-list .feed-headline").first()).toHaveText("[Filing] NVIDIA 8-K filed");
  await expect(page.getByRole("button", { name: /Latest/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /News Index|Breaking/ })).toHaveCount(0);
});

test("links to removed features land on the dashboard", async ({ page }) => {
  for (const path of ["/login", "/alerts", "/source/gdelt"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole("heading", { name: "Market Pulse Feed" })).toBeVisible();
  }
  await expect(page.getByRole("link", { name: "Login" })).toHaveCount(0);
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

test("dashboard links lead to detail pages with their own title and address", async ({ page }) => {
  const seriesRequests: string[] = [];
  await page.route("**/api/series/**", async (route) => {
    seriesRequests.push(new URL(route.request().url()).search);
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        data: {
          series_id: "8a4c3f6e-1d2b-4c5d-9e8f-0a1b2c3d4e5f",
          title: "US CPI YoY",
          mode: "derived",
          units: "%",
          raw_locked: false,
          source: { name: "BLS" },
          license: { code: "BLS_PUBLIC", commercial_status: "allowed", attribution_text: "Source: BLS." },
          observations: [
            { obs_date: "2025-12-01", value_raw: "2.8", value_num: 2.8 },
            { obs_date: "2026-01-01", value_raw: "2.7", value_num: 2.7 }
          ]
        }
      })
    });
  });
  await page.route("**/api/entity/**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, data: { entity: { slug: "nvidia", name: "NVIDIA", primary_ticker: "NVDA" }, items: [] } })
    });
  });
  const canonical = page.locator('link[rel="canonical"]');

  await page.goto("/");
  await expect(page).toHaveTitle(/^Open Finance Pulse: /);
  await expect(canonical).toHaveAttribute("href", "https://financeaxiom.com/");

  // A calculated series is requested as such at once: the API has no raw version of it.
  await page.getByRole("link", { name: "US CPI YoY" }).click();
  await expect(page).toHaveTitle("US inflation rate (CPI YoY) | Open Finance Pulse");
  await expect(canonical).toHaveAttribute("href", "https://financeaxiom.com/i/US_CPI_YOY");
  await expect(page.getByText("-0.10 pp")).toBeVisible();
  expect(new Set(seriesRequests)).toEqual(new Set(["?mode=derived"]));
  expect(await page.evaluate(() => window.scrollY)).toBe(0);

  await page.goto("/");
  await page.locator(".entity-chip").getByRole("link", { name: "NVIDIA" }).click();
  await expect(page).toHaveTitle("NVIDIA (NVDA) SEC filings | Open Finance Pulse");
  await expect(canonical).toHaveAttribute("href", "https://financeaxiom.com/t/nvidia");
});

test("pages that do not exist ask search engines not to list them", async ({ page }) => {
  await page.goto("/nope");
  await expect(page.getByRole("heading", { name: "Not Found" })).toBeVisible();
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex");
  await expect(page.locator('link[rel="canonical"]')).toHaveCount(0);

  await page.getByRole("link", { name: "Return Home" }).click();
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", "https://financeaxiom.com/");
  await expect(page.locator('meta[name="robots"]')).toHaveCount(0);
});

test("new web works against the previous API's payloads (Pages can be deployed before the worker)", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  // Shapes recorded from the production API (old worker): no units/change/series_code,
  // period rendered as String(Date), numeric yoy.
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
