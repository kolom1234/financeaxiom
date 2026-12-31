/**
 * Writes THIRD_PARTY_NOTICES.txt: the npm packages that the site and the Worker ship, with their
 * licenses. It has no versions, so that ordinary updates (Dependabot) do not make it stale; versions
 * are in package-lock.json. scripts/test/oss-notice-gate.js checks it.
 */
const fs = require("fs");
const path = require("path");

const rootDir = path.resolve(__dirname, "..", "..");
const noticesPath = path.join(rootDir, "THIRD_PARTY_NOTICES.txt");

/** Every npm package in the lockfile, except the ones of this repository. */
function installedPackages(lockfile) {
  return Object.entries(lockfile.packages)
    .filter(([location, meta]) => location.includes("node_modules/") && !meta.link)
    .map(([location, meta]) => ({ location, name: location.split("node_modules/").pop(), version: meta.version, license: meta.license || "UNKNOWN" }));
}

/** The packages reached from the "dependencies" of this repository's packages, as npm resolves them. */
function shippedPackages(lockfile) {
  const all = lockfile.packages;
  const resolve = (from, name) => {
    for (let base = from; ; base = base.includes("/") ? base.slice(0, base.lastIndexOf("/")) : "") {
      const location = `${base ? `${base}/` : ""}node_modules/${name}`;
      if (all[location]) return all[location].link ? all[location].resolved : location;
      if (!base) return null;
    }
  };
  const queue = Object.keys(all).filter((location) => !location.includes("node_modules/"));
  const seen = new Set(queue);
  for (const location of queue) {
    for (const name of Object.keys({ ...all[location].dependencies, ...all[location].optionalDependencies })) {
      const found = resolve(location, name);
      if (found && !seen.has(found)) {
        seen.add(found);
        queue.push(found);
      }
    }
  }
  return installedPackages(lockfile).filter((pkg) => seen.has(pkg.location));
}

function buildNotices(lockfile) {
  const lines = [...new Set(shippedPackages(lockfile).map((pkg) => `${pkg.name}: ${pkg.license}`))].sort();
  return [
    "THIRD_PARTY_NOTICES",
    "",
    "Third-party npm packages in the site and the Worker, with the license each one declares.",
    "Versions: package-lock.json. Written by `npm run gen:oss-notices`.",
    "",
    ...lines,
    ""
  ].join("\n");
}

const readLockfile = () => JSON.parse(fs.readFileSync(path.join(rootDir, "package-lock.json"), "utf8"));

if (require.main === module) {
  fs.writeFileSync(noticesPath, buildNotices(readLockfile()), "utf8");
  console.log(`[ok] wrote ${path.relative(rootDir, noticesPath)}`);
}

module.exports = { buildNotices, installedPackages, noticesPath, readLockfile, shippedPackages };
