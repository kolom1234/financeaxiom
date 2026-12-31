# OSS Notices Process

This repository includes third-party open-source dependencies.
This document defines the minimum process for notice/license compliance in builds and releases.

## Scope

- Applies to all packages resolved through `package-lock.json`.
- Applies to production bundles, worker deployments, container images, and any redistributed artifacts.

## Required Checks Per Release

The license gate (`npm run test:oss-notice-gate`, part of the release gate in CI) checks every
package in `package-lock.json`:

1. Packages that are shipped (reached from the `dependencies` of `apps/*` and `packages/*`) must
   have a permissive license and be listed in `THIRD_PARTY_NOTICES.txt`.
2. Development tools are not distributed. They may also use the LGPL, MPL or CC-BY licenses listed
   in `scripts/test/oss-notice-gate.js`.
3. A missing or any other license fails. Review it, then add it to the list in that file.

When the shipped packages change, run `npm run gen:oss-notices` and commit the result. Updates of
versions alone do not change the file.

## Current Notable Licenses

- `@img/sharp-*` (LGPL) comes with `wrangler` and is used on developer machines and in CI only.

## Ownership

- Engineering owns automated inventory generation.
- Release owner confirms notice bundle inclusion before deployment.
