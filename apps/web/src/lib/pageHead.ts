import { SITE_URL, pageMeta } from "./siteCatalog";

function headElement(selector: string, tag: "meta" | "link", name: string, value: string): Element {
  const existing = document.head.querySelector(selector);
  if (existing) {
    return existing;
  }
  const element = document.createElement(tag);
  element.setAttribute(name, value);
  document.head.append(element);
  return element;
}

/** Title, description, canonical address and robots rule for the page at `pathname`. */
export function applyPageMeta(pathname: string): void {
  const meta = pageMeta(pathname);
  document.title = meta.title;
  headElement('meta[name="description"]', "meta", "name", "description").setAttribute("content", meta.description);
  if (meta.canonicalPath === null) {
    document.head.querySelector('link[rel="canonical"]')?.remove();
    headElement('meta[name="robots"]', "meta", "name", "robots").setAttribute("content", "noindex");
  } else {
    document.head.querySelector('meta[name="robots"]')?.remove();
    headElement('link[rel="canonical"]', "link", "rel", "canonical").setAttribute("href", `${SITE_URL}${meta.canonicalPath}`);
  }
}
