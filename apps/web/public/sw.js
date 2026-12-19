/*
 * Retired service worker. It used to show Web Push notifications; push alerts
 * were removed. Browsers that still have it registered fetch this file on their
 * next update check, and it unregisters itself. Keep it served at /sw.js for a
 * while so those registrations go away.
 */
"use strict";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.registration.unregister());
});
