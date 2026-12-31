/**
 * License gate for dependency updates. What is shipped must be under a permissive license and listed
 * in THIRD_PARTY_NOTICES.txt. Development tools may also use the licenses in TOOLS_ONLY, since they
 * are not distributed.
 */
const fs = require("fs");
const { buildNotices, installedPackages, noticesPath, readLockfile, shippedPackages } = require("../compliance/generate-third-party-notices");

const PERMISSIVE = ["MIT", "ISC", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "0BSD", "BlueOak-1.0.0", "CC0-1.0"];
const TOOLS_ONLY = ["LGPL-3.0-or-later", "MPL-2.0", "CC-BY-4.0"];

/** SPDX expression without parentheses: every AND part needs one accepted OR choice. */
const accepts = (license, accepted) => license.split(" AND ").every((part) => part.split(" OR ").some((id) => accepted.includes(id)));

const lockfile = readLockfile();
const shipped = shippedPackages(lockfile);
const shippedLocations = new Set(shipped.map((pkg) => pkg.location));
const refused = installedPackages(lockfile).filter(
  (pkg) => !accepts(pkg.license, shippedLocations.has(pkg.location) ? PERMISSIVE : [...PERMISSIVE, ...TOOLS_ONLY])
);
const problems = refused.map((pkg) => `${pkg.name}@${pkg.version} has the license "${pkg.license}": review it before accepting it here.`);

const notices = fs.existsSync(noticesPath) ? fs.readFileSync(noticesPath, "utf8").replace(/\r\n/g, "\n") : "";
if (notices !== buildNotices(lockfile)) {
  problems.push("THIRD_PARTY_NOTICES.txt does not match the shipped packages. Run `npm run gen:oss-notices`.");
}

if (problems.length > 0) {
  problems.forEach((problem) => console.error(`[FAIL] ${problem}`));
  process.exit(1);
}
console.log(`[PASS] Licenses accepted; notices list the ${shipped.length} shipped packages`);
