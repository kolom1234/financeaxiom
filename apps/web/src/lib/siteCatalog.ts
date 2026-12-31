/**
 * Every page search engines should know, with its title and description.
 * `npm run build` writes one HTML file per page and the sitemap from this list
 * (scripts/prerender.mjs); `applyPageMeta` keeps the head right on in-app navigation.
 *
 * The lists must match what the worker collects: apps/worker/test/unit/site-catalog.test.ts.
 */
export const SITE_URL = "https://financeaxiom.com";
export const SITE_NAME = "Open Finance Pulse";

export interface IndicatorPageInfo {
  code: string;
  /** Computed by this site from the official values, so the API serves it as `mode=derived`. */
  derived: boolean;
  name: string;
  description: string;
}

export interface CompanyPageInfo {
  slug: string;
  name: string;
  ticker: string;
}

export const INDICATORS: readonly IndicatorPageInfo[] = [
  {
    code: "US_CPI_YOY",
    derived: true,
    name: "US inflation rate (CPI YoY)",
    description:
      "Monthly US inflation: the 12-month percent change in the Consumer Price Index (CPI-U, all items, not seasonally adjusted), calculated from BLS data."
  },
  {
    code: "US_UNEMPLOYMENT_RATE",
    derived: false,
    name: "US unemployment rate",
    description: "Monthly US unemployment rate in percent, seasonally adjusted, as published by the Bureau of Labor Statistics (BLS)."
  },
  {
    code: "US_NONFARM_PAYROLLS",
    derived: false,
    name: "US nonfarm payrolls",
    description: "Monthly number of employees on US nonfarm payrolls in thousands, seasonally adjusted, as published by the Bureau of Labor Statistics (BLS)."
  },
  {
    code: "US_AVG_HOURLY_EARNINGS",
    derived: false,
    name: "US average hourly earnings",
    description:
      "Monthly average hourly earnings of all US private-sector employees in dollars, seasonally adjusted, as published by the Bureau of Labor Statistics (BLS)."
  },
  {
    code: "US_REAL_GDP_GROWTH_SAAR",
    derived: false,
    name: "US real GDP growth",
    description:
      "Quarterly percent change in US real gross domestic product at a seasonally adjusted annual rate, as published by the Bureau of Economic Analysis (BEA)."
  },
  {
    code: "US_FEDFUNDS",
    derived: false,
    name: "US effective federal funds rate",
    description: "Daily effective federal funds rate in percent, from the H.15 release of the Federal Reserve Board."
  },
  {
    code: "US_TREASURY_10Y",
    derived: false,
    name: "US 10-year Treasury yield",
    description: "Daily 10-year US Treasury constant maturity yield in percent, from the H.15 release of the Federal Reserve Board."
  },
  {
    code: "US_EIA_CRUDE_STOCKS",
    derived: false,
    name: "US crude oil stocks (excluding SPR)",
    description:
      "Weekly US crude oil stocks in thousand barrels, excluding the Strategic Petroleum Reserve, as published by the Energy Information Administration (EIA)."
  },
  {
    code: "EU_HICP_YOY",
    derived: true,
    name: "Euro area inflation rate (HICP YoY)",
    description:
      "Monthly euro area inflation: the 12-month percent change in the Harmonised Index of Consumer Prices (HICP, all items), calculated from ECB data."
  }
];

export const COMPANIES: readonly CompanyPageInfo[] = [
  { slug: "alphabet", name: "Alphabet", ticker: "GOOGL" },
  { slug: "amazon", name: "Amazon", ticker: "AMZN" },
  { slug: "apple", name: "Apple", ticker: "AAPL" },
  { slug: "broadcom", name: "Broadcom", ticker: "AVGO" },
  { slug: "costco", name: "Costco", ticker: "COST" },
  { slug: "meta", name: "Meta", ticker: "META" },
  { slug: "microsoft", name: "Microsoft", ticker: "MSFT" },
  { slug: "netflix", name: "Netflix", ticker: "NFLX" },
  { slug: "nvidia", name: "NVIDIA", ticker: "NVDA" },
  { slug: "tesla", name: "Tesla", ticker: "TSLA" }
];

export function findIndicator(code: string): IndicatorPageInfo | undefined {
  return INDICATORS.find((entry) => entry.code === code);
}

export function findCompany(slug: string): CompanyPageInfo | undefined {
  return COMPANIES.find((entry) => entry.slug === slug);
}

export function companyDescription(company: CompanyPageInfo): string {
  return `Recent SEC filings by ${company.name} (${company.ticker}), with form types, dates and links to the official documents on SEC.gov.`;
}

export interface PageMeta {
  title: string;
  description: string;
  /** Path of the page's one address, or null for pages that search engines should not list. */
  canonicalPath: string | null;
}

/** The pages to list, by path. */
export const PAGES: ReadonlyMap<string, PageMeta> = new Map(
  [
    {
      canonicalPath: "/",
      title: `${SITE_NAME}: US economic indicators and SEC filings`,
      description:
        "Free dashboard of official statistics and SEC filings: US and euro area inflation, jobs, GDP, interest rates, crude oil stocks and filings by 10 large US companies."
    },
    ...INDICATORS.map((entry) => ({
      canonicalPath: `/i/${entry.code}`,
      title: `${entry.name} | ${SITE_NAME}`,
      description: entry.description
    })),
    ...COMPANIES.map((entry) => ({
      canonicalPath: `/t/${entry.slug}`,
      title: `${entry.name} (${entry.ticker}) SEC filings | ${SITE_NAME}`,
      description: companyDescription(entry)
    })),
    {
      canonicalPath: "/legal",
      title: `Data sources and licenses | ${SITE_NAME}`,
      description: `Official data sources used by ${SITE_NAME}, with their licenses and attribution terms.`
    },
    {
      canonicalPath: "/privacy",
      title: `Privacy | ${SITE_NAME}`,
      description: `How ${SITE_NAME} handles request data: no accounts, no cookies, no advertising or tracking scripts.`
    },
    {
      canonicalPath: "/terms",
      title: `Terms | ${SITE_NAME}`,
      description: `Terms of use of ${SITE_NAME}, a public dashboard of official statistics and SEC filing metadata.`
    }
  ].map((page) => [page.canonicalPath, page])
);

/**
 * SEC filing pages are not listed: they only repeat a few fields of the SEC.gov page they link to.
 */
export const FILING_META: PageMeta = {
  title: `SEC filing | ${SITE_NAME}`,
  description: "Metadata of a filing on SEC EDGAR, with a link to the official document.",
  canonicalPath: null
};

export const NOT_FOUND_META: PageMeta = {
  title: `Page not found | ${SITE_NAME}`,
  description: `This page does not exist on ${SITE_NAME}.`,
  canonicalPath: null
};

/** A series or entity outside the lists above (such as a series by id): it may well work, so it is not called missing. */
const UNLISTED_META: PageMeta = { ...NOT_FOUND_META, title: SITE_NAME, description: `Official statistics and SEC filings on ${SITE_NAME}.` };

export function pageMeta(pathname: string): PageMeta {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  const listed = PAGES.get(path);
  if (listed) {
    return listed;
  }
  if (path.startsWith("/f/")) {
    return FILING_META;
  }
  return /^\/[it]\//.test(path) ? UNLISTED_META : NOT_FOUND_META;
}
