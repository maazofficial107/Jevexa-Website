// Shared helpers for the headless-browser suites. The fixture servers supply
// the SDK, styles and app scripts on loopback; keep third-party fonts and
// scripts out of the page-load timing for these tests.
import fs from "node:fs";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export async function prepareLocalBrowser(cdp) {
  await cdp.send("Network.enable");
  await cdp.send("Network.setBlockedURLs", { urls: ["https://*"] });
  await cdp.send("Page.setLifecycleEventsEnabled", { enabled: true });
}

// Screenshot output directory for a suite (P3-02). Never hardcode a
// developer-machine path: by default each suite gets a unique disposable
// folder under os.tmpdir() that is removed when the test finishes. Set
// JEVEXA_TEST_ARTIFACTS to a directory (e.g. a CI artifact folder) to retain
// screenshots there instead, one sub-folder per suite, with no cleanup.
export async function screenshotDirectory(t, suite) {
  const safeSuite = String(suite || "screenshots").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^\.+/, "") || "screenshots";
  const artifactsRoot = process.env.JEVEXA_TEST_ARTIFACTS;
  if (artifactsRoot) {
    const dir = path.join(path.resolve(artifactsRoot), safeSuite);
    await mkdir(dir, { recursive: true });
    return dir;
  }
  const dir = await mkdtemp(path.join(os.tmpdir(), `jevexa-${safeSuite}-`));
  if (t && typeof t.after === "function") {
    t.after(async () => {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    });
  }
  return dir;
}

async function frameLoaderId(cdp) {
  try {
    const { frameTree } = await cdp.send("Page.getFrameTree");
    return frameTree?.frame?.loaderId || null;
  } catch {
    return null;
  }
}

async function navigateOnce(cdp, url, ready, timeoutMs) {
  // Loader of the document being replaced. A same-URL reload (the flagship
  // mission/matrix suites navigate to the page they are already on) keeps
  // the old document alive until commit, and the ready expression is
  // already true in that old document, so "ready + complete" alone can
  // return before the reload happens or, if the load lifecycle event
  // carries a different loaderId than Page.navigate reported (redirect /
  // replaced loader), never match and time out on a fully loaded page.
  const previousLoaderId = await frameLoaderId(cdp);
  let loadSeen = false;
  let networkIdleSeen = false;
  const onMessage = event => {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    if (message.method !== "Page.lifecycleEvent") return;
    // Ignore lifecycle events from the document being replaced (its
    // network can go idle after navigation starts, before commit).
    if (previousLoaderId && message.params?.loaderId === previousLoaderId) return;
    if (message.params?.name === "load") loadSeen = true;
    if (message.params?.name === "networkIdle") networkIdleSeen = true;
  };
  cdp.ws.addEventListener("message", onMessage);
  try {
    const { loaderId, errorText } = await cdp.send("Page.navigate", { url });
    if (errorText) throw new Error(`Navigation failed for ${url} (${errorText})`);
    const deadline = Date.now() + timeoutMs;
    let lastState = null;
    while (Date.now() < deadline) {
      let state = null;
      try {
        state = await cdp.eval(`({
          ready: Boolean(${ready}),
          complete: document.readyState === "complete",
          href: location.href
        })`);
      } catch {
        // Execution context is destroyed/replaced mid-navigation; that is
        // "not ready yet", not a test failure.
        state = null;
      }
      if (state) {
        lastState = state;
        if (state.ready && state.complete) {
          // Hash-only navigation keeps the current document and has no
          // loader ID; it is ready as soon as the expression holds.
          if (!loaderId) return;
          if (loadSeen || networkIdleSeen) return;
          // No lifecycle event matched: accept only once the frame is
          // provably showing a different document than before navigation
          // (covers a missed/replaced-loader load event without ever
          // accepting the stale pre-reload document).
          const currentLoaderId = await frameLoaderId(cdp);
          if (currentLoaderId && currentLoaderId !== previousLoaderId) return;
          if (loadSeen || networkIdleSeen) return;
        }
      }
      await new Promise(resolve => setTimeout(resolve, 35));
    }
    const error = new Error(
      `Timed out at ${url} waiting for ${ready} ` +
      `(loadSeen=${loadSeen}, networkIdleSeen=${networkIdleSeen}, ` +
      `lastState=${JSON.stringify(lastState)})`
    );
    error.code = "JEVEXA_NAVIGATION_TIMEOUT";
    throw error;
  } finally {
    cdp.ws.removeEventListener("message", onMessage);
  }
}

export async function navigateLocal(cdp, url, ready = "true") {
  try {
    await navigateOnce(cdp, url, ready, 12000);
  } catch (error) {
    // One bounded retry for a transient reload stall. The retry must meet
    // the exact same load + ready conditions, so a genuinely broken page
    // still fails; nothing is skipped or weakened.
    if (error?.code !== "JEVEXA_NAVIGATION_TIMEOUT") throw error;
    await navigateOnce(cdp, url, ready, 12000);
  }
}

// Single shared browser finder for every headless E2E suite. Resolution
// order: explicit env (CHROME_PATH / CHROME_BIN / PUPPETEER_EXECUTABLE_PATH),
// standard install locations, PATH lookup, then Playwright browser caches
// (chromium / chromium_headless_shell) so a machine whose only browser is
// the Playwright download still runs the suites instead of skipping them.
export function findBrowserExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    process.env.CHROME_BIN,
    process.env.PUPPETEER_EXECUTABLE_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/snap/bin/chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  const pathDirs = String(process.env.PATH || "").split(process.platform === "win32" ? ";" : ":").filter(Boolean);
  for (const name of ["google-chrome-stable", "google-chrome", "chromium", "chromium-browser", "chrome"]) {
    for (const dir of pathDirs) {
      const full = dir + (process.platform === "win32" ? "\\" : "/") + name + (process.platform === "win32" ? ".exe" : "");
      if (fs.existsSync(full)) return full;
    }
  }
  const cacheRoots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    path.join(os.homedir(), ".cache", "ms-playwright"),
    path.join(os.homedir(), "Library", "Caches", "ms-playwright"),
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "ms-playwright") : null
  ].filter(Boolean);
  const relCandidates = [
    ["chrome-headless-shell-linux64", "chrome-headless-shell"],
    ["chrome-linux", "chrome"],
    ["chrome-linux64", "chrome"],
    ["chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"],
    ["chrome-win", "chrome.exe"]
  ];
  for (const cacheRoot of cacheRoots) {
    let entries = [];
    try { entries = fs.readdirSync(cacheRoot); } catch { continue; }
    const browserDirs = entries
      .filter(e => /^chromium(_headless_shell)?-\d+$/.test(e))
      .sort((a, b) => Number(b.split("-").pop()) - Number(a.split("-").pop()));
    for (const dir of browserDirs) {
      for (const rel of relCandidates) {
        const full = path.join(cacheRoot, dir, ...rel);
        if (fs.existsSync(full)) return full;
      }
    }
  }
  return null;
}
export const findChromeBinary = findBrowserExecutable;
