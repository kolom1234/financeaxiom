/** Build-time only: HTML files for Cloudflare Pages, written by scripts/prerender.mjs. */
import { renderToString } from "react-dom/server";
import { StaticRouter } from "react-router-dom";
import App from "./App";
import { FILING_META, NOT_FOUND_META, PAGES, SITE_NAME, SITE_URL, type PageMeta } from "./lib/siteCatalog";

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function headTags(meta: PageMeta): string {
  const title = escapeHtml(meta.title);
  const description = escapeHtml(meta.description);
  const tags = [`<title>${title}</title>`, `<meta name="description" content="${description}" />`];
  if (meta.canonicalPath === null) {
    return [...tags, '<meta name="robots" content="noindex" />'].join("\n    ");
  }
  const url = `${SITE_URL}${meta.canonicalPath}`;
  tags.push(
    `<link rel="canonical" href="${url}" />`,
    '<meta property="og:type" content="website" />',
    `<meta property="og:site_name" content="${SITE_NAME}" />`,
    `<meta property="og:title" content="${title}" />`,
    `<meta property="og:description" content="${description}" />`,
    `<meta property="og:url" content="${url}" />`,
    `<meta property="og:image" content="${SITE_URL}/og.png" />`,
    '<meta property="og:image:width" content="1200" />',
    '<meta property="og:image:height" content="630" />',
    '<meta name="twitter:card" content="summary_large_image" />'
  );
  if (meta.canonicalPath === "/") {
    // The site name shown in search results. A data block: script-src does not apply to it.
    const site = { "@context": "https://schema.org", "@type": "WebSite", name: SITE_NAME, url: `${SITE_URL}/` };
    tags.push(`<script type="application/ld+json">${JSON.stringify(site)}</script>`);
  }
  return tags.join("\n    ");
}

function fill(template: string, meta: PageMeta, body: string): string {
  return template.replace("<!--page-head-->", () => headTags(meta)).replace("<!--page-body-->", () => body);
}

/** File name -> content. Pages serves `i/X.html` at `/i/X`. */
export function buildSite(template: string): Map<string, string> {
  const files = new Map<string, string>();
  for (const [path, meta] of PAGES) {
    const body = renderToString(
      <StaticRouter location={path}>
        <App />
      </StaticRouter>
    );
    files.set(path === "/" ? "index.html" : `${path.slice(1)}.html`, fill(template, meta, body));
  }
  // Served with status 404 for every other address. The body stays empty because the app may still
  // know the address (a series by id, or a removed page that leads to the dashboard).
  files.set("404.html", fill(template, NOT_FOUND_META, ""));
  // Any filing: see public/_redirects.
  files.set("f.html", fill(template, FILING_META, ""));

  const urls = [...PAGES.keys()].map((path) => `  <url><loc>${SITE_URL}${path}</loc></url>`);
  files.set(
    "sitemap.xml",
    ['<?xml version="1.0" encoding="UTF-8"?>', '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">', ...urls, "</urlset>", ""].join("\n")
  );
  return files;
}
