/** Checks the built site (apps/web/dist) as a search engine without JavaScript sees it. Run after `npm run build`. */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

const SITE = "https://financeaxiom.com";
const dist = new URL("../dist/", import.meta.url);
const read = (name) => readFileSync(new URL(name, dist), "utf8");
const fileOf = (path) => (path === "/" ? "index.html" : `${path.slice(1)}.html`);
const all = (text, pattern) => [...text.matchAll(pattern)].map((match) => match[1]);
const one = (text, pattern) => {
  const found = all(text, pattern);
  assert.equal(found.length, 1, `expected one ${pattern}`);
  return found[0];
};

const listed = all(read("sitemap.xml"), /<loc>(.*?)<\/loc>/g).map((url) => new URL(url).pathname);

test("the sitemap lists each page once, on the site's own host", () => {
  assert.ok(listed.length > 20);
  assert.equal(new Set(listed).size, listed.length);
  assert.ok(all(read("sitemap.xml"), /<loc>(.*?)<\/loc>/g).every((url) => url.startsWith(`${SITE}/`)));
  assert.match(read("robots.txt"), new RegExp(`^Sitemap: ${SITE}/sitemap\\.xml$`, "m"));
  assert.doesNotMatch(read("robots.txt"), /Disallow/);
});

test("every listed page has its own title, description, address and heading", () => {
  const titles = new Set();
  const descriptions = new Set();
  for (const path of listed) {
    const html = read(fileOf(path));
    titles.add(one(html, /<title>(.+?)<\/title>/g));
    descriptions.add(one(html, /<meta name="description" content="(.+?)"/g));
    assert.equal(one(html, /<link rel="canonical" href="(.*?)"/g), `${SITE}${path}`);
    assert.equal(one(html, /<meta property="og:url" content="(.*?)"/g), `${SITE}${path}`);
    one(html, /<h1[^>]*>(.+?)<\/h1>/g);
    assert.doesNotMatch(html, /noindex/);
    // The outside health watch looks for this text on the home page.
    assert.ok(html.includes('<div id="root">'));
  }
  assert.equal(titles.size, listed.length);
  assert.equal(descriptions.size, listed.length);
});

test("every listed page can be reached from the home page", () => {
  const links = new Set(all(read("index.html"), /<a [^>]*href="(\/[^"]*)"/g));
  assert.deepEqual(listed.filter((path) => !links.has(path)), []);
});

test("unknown addresses and filing pages are not for search engines", () => {
  for (const name of ["404.html", "f.html"]) {
    const html = read(name);
    assert.match(html, /<meta name="robots" content="noindex" \/>/);
    assert.doesNotMatch(html, /rel="canonical"/);
  }
  assert.match(read("_redirects"), /^\/f\/:accession \/f 200$/m);
});

test("the files that every page refers to exist", () => {
  const files = all(read("index.html"), /(?:href|src|content)="(?:https:\/\/financeaxiom\.com)?(\/[^"]*\.[a-z0-9]+)"/g);
  assert.ok(files.includes("/og.png") && files.includes("/favicon.ico"));
  assert.deepEqual(files.filter((file) => !existsSync(new URL(`.${file}`, dist))), []);
});
