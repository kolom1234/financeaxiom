import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TRACKED_COMPANIES } from "../../src/ingest/trackedCompanies";
import { COMPANIES, INDICATORS } from "../../../web/src/lib/siteCatalog";

/** Collected but not a page of its own: the index behind EU_HICP_YOY. */
const WITHOUT_PAGE = ["EU_HICP_RAW"];

describe("the web app's page list", () => {
  it("has a page for every company whose filings are collected", () => {
    const tracked = TRACKED_COMPANIES.filter((entry) => entry.secFilings).map(({ slug, entity, ticker }) => ({ slug, name: entity, ticker }));
    const bySlug = (left: { slug: string }, right: { slug: string }): number => left.slug.localeCompare(right.slug);
    expect([...COMPANIES].sort(bySlug)).toEqual(tracked.sort(bySlug));
  });

  it("has a page for every series that is collected", () => {
    const folder = new URL("../../src/ingest/sources/", import.meta.url);
    const source = readdirSync(folder)
      .map((name) => readFileSync(new URL(name, folder), "utf8"))
      .join("\n");
    const collected = new Set([...source.matchAll(/seriesCode: "([A-Z0-9_]+)"/g)].map((match) => match[1]));
    expect(new Set([...INDICATORS.map((entry) => entry.code), ...WITHOUT_PAGE])).toEqual(collected);

    const derived = new Set([...source.matchAll(/seriesCode: "([A-Z0-9_]+)"[^}]*?isDerived: true/g)].map((match) => match[1]));
    expect(new Set(INDICATORS.filter((entry) => entry.derived).map((entry) => entry.code))).toEqual(derived);
  });
});
