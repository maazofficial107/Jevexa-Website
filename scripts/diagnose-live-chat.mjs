import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const targetUrl = "https://jevexaai.com/tools/ai-chatbot";
const chromePath = process.env.CHROME_PATH || "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe";

class CdpConnection {
  constructor(url) {
    this.url = url;
    this.nextId = 0;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async connect() {
    this.socket = new WebSocket(this.url);
    await new Promise((resolve, reject) => {
      this.socket.addEventListener("open", resolve, { once: true });
      this.socket.addEventListener("error", reject, { once: true });
    });
    this.socket.addEventListener("message", event => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }

      if (message.id) {
        const request = this.pending.get(message.id);
        if (!request) return;
        this.pending.delete(message.id);
        if (message.error) request.reject(new Error(message.error.message));
        else request.resolve(message.result);
        return;
      }

      for (const listener of this.listeners.get(message.method) || []) {
        try {
          listener(message.params);
        } catch {
          // Diagnostics should not interrupt the observed page.
        }
      }
    });
  }

  send(method, params = {}) {
    const id = ++this.nextId;
    this.socket.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  on(method, listener) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(listener);
  }

  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    }
    return result.result?.value;
  }

  async evaluateJson(expression) {
    const serialized = await this.evaluate(`JSON.stringify(${expression})`);
    if (typeof serialized !== "string") throw new Error("CDP returned no serialized page value.");
    return JSON.parse(serialized);
  }

  close() {
    this.socket?.close();
  }
}

function waitForBrowserWebSocket(chrome) {
  return new Promise((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => reject(new Error("Timed out waiting for Chrome DevTools.")), 15000);
    chrome.stderr.on("data", chunk => {
      output += chunk.toString();
      const match = output.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (!match) return;
      clearTimeout(timer);
      resolve(match[1]);
    });
    chrome.once("exit", code => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited before DevTools started (${code}).`));
    });
  });
}

function safeUrl(value) {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

async function main() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "jevexa-live-chat-"));
  const chrome = spawn(chromePath, [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--remote-debugging-port=0",
    `--user-data-dir=${profile}`,
    "--window-size=1440,900",
    "about:blank"
  ], { stdio: ["ignore", "ignore", "pipe"] });

  let page;
  let browser;
  try {
    const browserUrl = await waitForBrowserWebSocket(chrome);
    const targetsUrl = browserUrl
      .replace(/^ws:/, "http:")
      .replace(/\/devtools\/browser\/[^/]+$/, "/json/list");
    const targets = await (await fetch(targetsUrl)).json();
    const pageTarget = targets.find(target => target.type === "page");
    if (!pageTarget) throw new Error("Chrome did not expose a page target.");

    page = new CdpConnection(pageTarget.webSocketDebuggerUrl);
    browser = new CdpConnection(browserUrl);
    await Promise.all([page.connect(), browser.connect()]);

    const apiRequests = [];
    const turnstileRequests = [];
    const consoleErrors = [];
    const pageErrors = [];
    const challengeFrames = [];
    const requests = new Map();
    const timestamp = () => new Date().toISOString();
    const isChatApi = pathname => pathname.includes("/api/chat") || pathname.includes("/api/guest/chat");
    const isTurnstile = url => url.hostname.includes("challenges.cloudflare.com") || url.pathname.includes("turnstile");

    page.on("Network.requestWillBeSent", event => {
      const url = safeUrl(event.request.url);
      if (!url) return;
      requests.set(event.requestId, { url: `${url.origin}${url.pathname}`, mimeType: "", gotChunk: false });
      if (isChatApi(url.pathname)) {
        apiRequests.push({ kind: "request", method: event.request.method, path: url.pathname, at: timestamp() });
      }
      if (isTurnstile(url)) {
        turnstileRequests.push({ kind: "request", host: url.hostname, path: url.pathname, at: timestamp() });
      }
    });

    page.on("Network.responseReceived", event => {
      const request = requests.get(event.requestId);
      const url = safeUrl(request?.url);
      if (!request || !url) return;
      request.mimeType = event.response.mimeType;
      const row = { kind: "response", path: url.pathname, status: event.response.status, mimeType: request.mimeType, at: timestamp() };
      if (isChatApi(url.pathname)) apiRequests.push(row);
      if (isTurnstile(url)) turnstileRequests.push(row);
    });

    page.on("Network.dataReceived", event => {
      const request = requests.get(event.requestId);
      const url = safeUrl(request?.url);
      if (!request || request.gotChunk || !url || !isChatApi(url.pathname)) return;
      request.gotChunk = true;
      apiRequests.push({
        kind: "first-response-chunk",
        path: url.pathname,
        mimeType: request.mimeType,
        bytes: event.encodedDataLength,
        at: timestamp()
      });
    });

    page.on("Network.loadingFailed", event => {
      const request = requests.get(event.requestId);
      const url = safeUrl(request?.url);
      if (url && isChatApi(url.pathname)) {
        apiRequests.push({ kind: "network-failure", path: url.pathname, error: event.errorText, at: timestamp() });
      }
    });
    page.on("Runtime.consoleAPICalled", event => {
      if (event.type === "error") {
        consoleErrors.push((event.args || []).map(arg => arg.value || arg.description || "").join(" ").slice(0, 300));
      }
    });
    page.on("Runtime.exceptionThrown", event => {
      pageErrors.push(event.exceptionDetails?.exception?.description || event.exceptionDetails?.text || "Unknown page exception");
    });
    page.on("Page.frameNavigated", event => {
      const url = safeUrl(event.frame?.url || "");
      if (url && isTurnstile(url)) challengeFrames.push(`${url.origin}${url.pathname}`);
    });

    await page.send("Page.enable");
    await page.send("Runtime.enable");
    await page.send("Network.enable");
    await page.send("Page.navigate", { url: targetUrl });

    const pageLoadDeadline = Date.now() + 45000;
    let pageState;
    while (Date.now() < pageLoadDeadline) {
      pageState = await page.evaluateJson(`({
        url: location.href,
        readyState: document.readyState,
        hasInput: Boolean(document.getElementById('chatInput')),
        workspaceOpen: Boolean(document.getElementById('chatbotWindow')?.classList.contains('open'))
      })`);
      if (pageState.hasInput && pageState.workspaceOpen) break;
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    if (!pageState?.hasInput || !pageState.workspaceOpen) {
      throw new Error(`Chat workspace did not become ready: ${JSON.stringify(pageState)}`);
    }

    await page.evaluate(`(() => {
      window.__liveDiagnostic = { events: [], fetches: [] };
      const mark = (event, details = {}) => {
        window.__liveDiagnostic.events.push({ event, at: new Date().toISOString(), ms: performance.now(), ...details });
      };
      window.__liveDiagnostic.mark = mark;
      const originalFetch = window.fetch;
      window.fetch = function(input, init) {
        const url = String(input?.url || input || '');
        const isChat = url.includes('/api/chat') || url.includes('/api/guest/chat');
        if (isChat) {
          const event = { kind: 'fetch-start', at: new Date().toISOString(), ms: performance.now(), url };
          window.__liveDiagnostic.fetches.push(event);
          mark('fetch-start', { url });
        }
        return originalFetch.call(this, input, init).then(response => {
          if (isChat) {
            const event = { kind: 'fetch-response', at: new Date().toISOString(), ms: performance.now(), url, status: response.status };
            window.__liveDiagnostic.fetches.push(event);
            mark('fetch-response', { url, status: response.status });
          }
          return response;
        });
      };
      let previousBubble = '';
      let previousStatus = '';
      let previousDialogOpen = false;
      const observe = () => {
        const bubbles = [...document.querySelectorAll('#chatMessages .message.user')];
        const bubble = bubbles.at(-1);
        const text = bubble?.innerText?.trim() || '';
        const bubbleStatus = bubble?.dataset?.sendStatus || '';
        if (text && (text !== previousBubble || bubbleStatus !== window.__lastBubbleStatus)) {
          previousBubble = text;
          window.__lastBubbleStatus = bubbleStatus;
          mark('user-bubble', { text: text.slice(0, 100), status: bubbleStatus });
        }
        const status = document.getElementById('chatCreditStatus')?.textContent?.trim() || '';
        if (status && status !== previousStatus) {
          previousStatus = status;
          mark('chat-status', { text: status });
        }
        const dialogOpen = Boolean(document.getElementById('jevexaTurnstileDialog')?.open);
        if (dialogOpen !== previousDialogOpen) {
          previousDialogOpen = dialogOpen;
          mark('turnstile-dialog', { open: dialogOpen });
        }
      };
      new MutationObserver(observe).observe(document.documentElement, {
        subtree: true, childList: true, characterData: true, attributes: true
      });
      mark('diagnostic-ready');
    })()`);

    const focusAt = Date.now();
    await page.evaluate(`(() => {
      const input = document.getElementById('chatInput');
      input.focus();
      input.value = 'Reply exactly: live diagnostic.';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await new Promise(resolve => setTimeout(resolve, 2500));

    const prewarm = await page.evaluateJson(`({
      moduleRequests: performance.getEntriesByType('resource')
        .filter(entry => entry.name.includes('turnstile.min.js'))
        .map(entry => ({ url: entry.name, completeMs: Math.round(entry.responseEnd) })),
      challengeScripts: performance.getEntriesByType('resource')
        .filter(entry => entry.name.includes('challenges.cloudflare.com/turnstile/v0/api.js'))
        .map(entry => ({ url: entry.name, completeMs: Math.round(entry.responseEnd) })),
      turnstileEnabled: window.JEVEXA_SUPABASE_CONFIG?.turnstileEnabled === true,
      prewarmAvailable: typeof window.JEVEXA_PREWARM_TURNSTILE === 'function',
      turnstileActive: window.JEVEXA_IS_TURNSTILE_ACTIVE?.() || false,
      activeElement: document.activeElement?.id || document.activeElement?.tagName || '',
      inputValue: document.getElementById('chatInput')?.value || '',
      sendDisabled: Boolean(document.getElementById('chatSend')?.disabled),
      sendClass: document.getElementById('chatSend')?.className || '',
      status: document.getElementById('chatCreditStatus')?.textContent?.trim() || ''
    })`);

    const clickAt = Date.now();
    const clickSnapshot = await page.evaluateJson(`(() => {
      const started = performance.now();
      const before = document.querySelectorAll('#chatMessages .message.user').length;
      window.__liveDiagnostic.mark('send-click');
      document.getElementById('chatSend').click();
      const bubbles = [...document.querySelectorAll('#chatMessages .message.user')];
      const last = bubbles.at(-1);
      return {
        bubbleSyncMs: Number((performance.now() - started).toFixed(2)),
        bubbleAddedSynchronously: bubbles.length - before,
        bubbleStatus: last?.dataset?.sendStatus || '',
        bubbleText: last?.innerText?.trim() || '',
        inputValue: document.getElementById('chatInput')?.value || '',
        sendDisabled: Boolean(document.getElementById('chatSend')?.disabled),
        sendClass: document.getElementById('chatSend')?.className || ''
      };
    })()`);

    const observationDeadline = Date.now() + 15000;
    let finalState;
    while (Date.now() < observationDeadline) {
      finalState = await page.evaluateJson(`(() => {
        const bubbles = [...document.querySelectorAll('#chatMessages .message.user')];
        const last = bubbles.at(-1);
        const dialog = document.getElementById('jevexaTurnstileDialog');
        const notice = document.getElementById('chatTurnstileNotice');
        return {
          bubbleStatus: last?.dataset?.sendStatus || '',
          chatStatus: document.getElementById('chatCreditStatus')?.textContent?.trim() || '',
          dialogOpen: Boolean(dialog?.open),
          noticeVisible: Boolean(notice && !notice.hidden),
          assistantText: [...document.querySelectorAll('#chatMessages .message.bot .msg-body')]
            .map(node => node.textContent.trim()).filter(Boolean).at(-1) || ''
        };
      })()`);
      if (finalState.dialogOpen || finalState.noticeVisible || finalState.bubbleStatus === "failed" ||
          finalState.assistantText || apiRequests.length > 0) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }

    const browserEvents = await page.evaluateJson("window.__liveDiagnostic.events");
    const pageFetches = await page.evaluateJson("window.__liveDiagnostic.fetches");
    const clickEvent = browserEvents.find(item => item.event === "send-click");
    const clickTo = predicate => {
      const found = browserEvents.find(item => item.ms >= clickEvent.ms && predicate(item));
      return found ? Math.round(found.ms - clickEvent.ms) : null;
    };
    console.log(JSON.stringify({
      url: targetUrl,
      pageState,
      focusToSendMs: clickAt - focusAt,
      prewarm,
      send: {
        clickedAt: new Date(clickAt).toISOString(),
        ...clickSnapshot,
        observedAfterMs: Date.now() - clickAt,
        clickToPreparingMs: clickTo(item => item.event === "user-bubble" && item.text.includes("Preparing")),
        clickToWaitingMs: clickTo(item => item.event === "chat-status" && item.text.includes("Waiting for security")),
        clickToDialogMs: clickTo(item => item.event === "turnstile-dialog" && item.open),
        finalState,
        events: browserEvents,
        fetches: pageFetches
      },
      requests: { chat: apiRequests, turnstile: turnstileRequests.slice(0, 25), challengeFrames },
      errors: { console: consoleErrors, page: pageErrors }
    }, null, 2));
  } finally {
    page?.close();
    if (browser) {
      await browser.send("Browser.close").catch(() => {});
      browser.close();
    }
    if (chrome.exitCode === null) {
      await Promise.race([
        new Promise(resolve => chrome.once("exit", resolve)),
        new Promise(resolve => setTimeout(resolve, 3000))
      ]);
      if (chrome.exitCode === null) chrome.kill();
    }
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error.stack || error.message || String(error));
  process.exitCode = 1;
});
