import type { Site } from "./sites.ts";

/**
 * MV3 service worker. Session 0 skeleton. It stops after about 30 s idle, so it keeps no
 * state in globals: the per-user token lives in chrome.storage.session. No API key ever
 * ships in the extension; spec 06 adds the per-site content scripts and the API calls.
 */
chrome.runtime.onInstalled.addListener(() => {
  const enabledSites: Site[] = [];
  void chrome.storage.local.set({ enabledSites });
});
