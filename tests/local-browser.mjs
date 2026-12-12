// The fixture server supplies the SDK, styles and app scripts on loopback.
// Keep third-party fonts and scripts out of the page-load timing for these tests.
export async function prepareLocalBrowser(cdp) {
  await cdp.send("Network.enable");
  await cdp.send("Network.setBlockedURLs", { urls: ["https://*"] });
  await cdp.send("Page.setLifecycleEventsEnabled", { enabled: true });
}

export async function navigateLocal(cdp, url, ready = "true") {
  const loaded = new Set();
  const onMessage = event => {
    const { method, params } = JSON.parse(event.data);
    if (method === "Page.lifecycleEvent" && params.name === "load") {
      loaded.add(params.loaderId);
    }
  };
  cdp.ws.addEventListener("message", onMessage);
  try {
    const { loaderId, errorText } = await cdp.send("Page.navigate", { url });
    if (errorText) throw new Error(`Navigation failed for ${url} (${errorText})`);
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      // Hash-only navigation keeps the current document and has no loader ID.
      if ((!loaderId || loaded.has(loaderId)) && await cdp.eval(`Boolean(${ready})`)) return;
      await new Promise(resolve => setTimeout(resolve, 35));
    }
    throw new Error(`Timed out at ${url} waiting for ${loaded.has(loaderId) ? ready : "document load"}`);
  } finally {
    cdp.ws.removeEventListener("message", onMessage);
  }
}
