/* background.js - MV3 service worker */

const HISTORY_KEY = "captureHistory";
const SETTINGS_KEY = "captureSettings";

// Defaults: pattern and max capture size (in bytes)
const DEFAULT_SETTINGS = {
  pattern: "*details*",
  maxBytes: 10 * 1024 * 1024, // 10MB
};

chrome.runtime.onInstalled.addListener(async () => {
  const { [SETTINGS_KEY]: settings } = await chrome.storage.local.get(
    SETTINGS_KEY
  );
  if (!settings) {
    await chrome.storage.local.set({ [SETTINGS_KEY]: DEFAULT_SETTINGS });
    console.log(
      "[PathCapture] Installed with default settings:",
      DEFAULT_SETTINGS
    );
  }
});

/** Save a blob (provided as base64 string) to disk via data URL */
async function saveToDisk({ url, path, contentType, bodyBase64 }) {
  const now = new Date();
  const safeExt = extFromContentType(contentType) || extFromPath(path) || "bin";
  const fileName = buildFilename(path, safeExt, now);

  const dataUrl = `data:${
    contentType || "application/octet-stream"
  };base64,${bodyBase64}`;

  // kick off download
  const downloadId = await chrome.downloads.download({
    url: dataUrl,
    filename: `captures/${fileName}`,
    saveAs: false,
    conflictAction: "uniquify",
  });

  console.log("[PathCapture] Download started", { downloadId, fileName });

  // update history
  const entry = {
    ts: now.toISOString(),
    url,
    fileName,
  };
  await appendHistory(entry);
  return { downloadId, fileName };
}

function extFromContentType(ct) {
  if (!ct) return "";
  // minimal mapping; extend if needed
  if (ct.includes("application/json")) return "json";
  if (ct.includes("text/plain")) return "txt";
  if (ct.includes("text/html")) return "html";
  if (ct.includes("text/csv")) return "csv";
  if (ct.includes("application/xml") || ct.includes("text/xml")) return "xml";
  if (ct.includes("application/octet-stream")) return "bin";
  if (ct.includes("image/png")) return "png";
  if (ct.includes("image/jpeg")) return "jpg";
  if (ct.includes("application/pdf")) return "pdf";
  return "";
}

function extFromPath(path) {
  const m = (path || "").match(/\.([a-z0-9]+)(?:\?|#|$)/i);
  return m ? m[1] : "";
}

function buildFilename(path, ext, now) {
  const leaf = (path || "/").split("/").filter(Boolean).pop() || "response";
  const base = leaf.replace(/[^\w.\-]+/g, "_").slice(0, 60) || "response";
  const ts = now.toISOString().replace(/[:.]/g, "-");
  return `${base}--${ts}.${ext}`;
}

async function appendHistory(entry) {
  const { [HISTORY_KEY]: history = [] } = await chrome.storage.local.get(
    HISTORY_KEY
  );
  const MAX = 100;
  history.unshift(entry);
  if (history.length > MAX) history.length = MAX;
  await chrome.storage.local.set({ [HISTORY_KEY]: history });
}

/** Messages from content scripts */
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    if (msg?.type === "network-capture") {
      // quick guardrail logging
      console.log("[PathCapture] SW: capture message received", {
        from: sender?.url,
        target: msg?.url,
        sizeB64: msg?.bodyBase64?.length || 0,
      });

      // Enforce maxBytes in SW as well (content script already checks)
      const { [SETTINGS_KEY]: settings = DEFAULT_SETTINGS } =
        await chrome.storage.local.get(SETTINGS_KEY);
      const approxBytes = Math.floor(((msg.bodyBase64?.length || 0) * 3) / 4); // base64 estimate
      if (approxBytes > (settings?.maxBytes ?? DEFAULT_SETTINGS.maxBytes)) {
        console.warn("[PathCapture] SW: skip save: exceeds maxBytes", {
          approxBytes,
          maxBytes: settings?.maxBytes ?? DEFAULT_SETTINGS.maxBytes,
          url: msg?.url,
          path: msg?.path,
        });
        sendResponse({ ok: false, error: "too_large" });
        return;
      }

      try {
        const { downloadId, fileName } = await saveToDisk({
          url: msg.url,
          path: msg.path,
          contentType: msg.contentType,
          bodyBase64: msg.bodyBase64,
        });
        console.log("[PathCapture] SW: saved", { downloadId, fileName });
        sendResponse({ ok: true, downloadId, fileName });
      } catch (err) {
        console.error("[PathCapture] SW: saveToDisk error", err);
        sendResponse({ ok: false, error: String(err) });
      }
      return; // keep message channel open for async sendResponse
    }

    // Allow settings to be pushed from the page-injected bridge (same shape)
    if (msg?.type === "update-settings") {
      const next = { ...DEFAULT_SETTINGS, ...(msg.settings || {}) };
      await chrome.storage.local.set({ [SETTINGS_KEY]: next });
      console.log("[PathCapture] Settings updated (bridge):", next);
      sendResponse({ ok: true, settings: next });
      return;
    }

    if (msg?.type === "update-settings") {
      const next = { ...DEFAULT_SETTINGS, ...(msg.settings || {}) };
      await chrome.storage.local.set({ [SETTINGS_KEY]: next });
      console.log("[PathCapture] Settings updated:", next);
      sendResponse({ ok: true, settings: next });
      return;
    }

    if (msg?.type === "get-state") {
      const {
        [SETTINGS_KEY]: settings = DEFAULT_SETTINGS,
        [HISTORY_KEY]: history = [],
      } = await chrome.storage.local.get([SETTINGS_KEY, HISTORY_KEY]);
      sendResponse({ ok: true, settings, history });
      return;
    }

    sendResponse({ ok: false, error: "unknown_message" });
  })();

  // indicate async response
  return true;
});
