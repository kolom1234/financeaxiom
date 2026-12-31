/**
 * Second half of `npm run build`: turns the built dist/index.html into one HTML file per page,
 * plus 404.html and sitemap.xml (src/prerender.tsx).
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = path.join(root, "dist");

const template = await readFile(path.join(dist, "index.html"), "utf8");
for (const mark of ["<!--page-head-->", '<div id="root"><!--page-body--></div>']) {
  if (!template.includes(mark)) {
    throw new Error(`dist/index.html has no ${mark}: run vite build first`);
  }
}

const vite = await createServer({
  root,
  appType: "custom",
  logLevel: "error",
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] }
});
try {
  const { buildSite } = await vite.ssrLoadModule("/src/prerender.tsx");
  const files = buildSite(template);
  for (const [name, content] of files) {
    const target = path.join(dist, name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  console.log(`prerendered ${files.size} files`);
} finally {
  await vite.close();
}
