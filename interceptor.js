/* interceptor.js - wraps fetch & XHR to capture responses that match a path filter */

let settingsCache = {
  pattern: "*details*",
  maxBytes: 10 * 1024 * 1024,
};

// Initialize from storage and watch for changes
(async function initSettings() {
  const { captureSettings } = await chrome.storage.local.get("captureSettings");
  if (captureSettings) settingsCache = { ...settingsCache, ...captureSettings };
  console.log(
    "[PathCapture] Loaded settings in content script:",
    settingsCache
  );

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.captureSettings) {
      settingsCache = { ...settingsCache, ...changes.captureSettings.newValue };
      console.log(
        "[PathCapture] Settings updated in content script:",
        settingsCache
      );
    }
  });
})();

// ---- Inject page-context hooks and bridge messages ----
(function injectPageHook() {
  try {
    const script = document.createElement("script");
    script.src = chrome.runtime.getURL("injected.js");
    script.type = "text/javascript";
    // Pass initial settings via data- attributes as a fallback channel
    script.dataset.pattern = settingsCache.pattern || "*details*";
    script.dataset.maxBytes = String(
      settingsCache.maxBytes ?? 10 * 1024 * 1024
    );
    (document.documentElement || document.head || document.body).appendChild(
      script
    );
    script.remove();

    // Receive captures from the page and forward to background
    window.addEventListener("message", (event) => {
      if (event.source !== window) {
        return;
      }
      const data = event.data;
      if (!data) return;
      if (data.__pathCapture !== true) {
        return;
      }
      if (data.type === "network-capture") {
        try {
          console.log("[PathCapture] content: page->content capture received", {
            url: data.url,
            path: data.path,
            contentType: data.contentType,
            sizeB64: data.bodyBase64?.length || 0,
          });
        } catch {}
        chrome.runtime.sendMessage(
          {
            type: "network-capture",
            url: data.url,
            path: data.path,
            contentType: data.contentType,
            bodyBase64: data.bodyBase64,
          },
          (resp) => {
            try {
              console.log(
                "[PathCapture] content: forwarded to background",
                resp
              );
            } catch {}
          }
        );
      }
    });

    // Push initial settings to the page
    window.postMessage(
      { __pathCapture: true, type: "update-settings", settings: settingsCache },
      "*"
    );
    try {
      console.log(
        "[PathCapture] content: pushed initial settings to page",
        settingsCache
      );
    } catch {}

    // Push subsequent settings updates to the page
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes.captureSettings) {
        const next = changes.captureSettings.newValue || {};
        window.postMessage(
          { __pathCapture: true, type: "update-settings", settings: next },
          "*"
        );
        try {
          console.log(
            "[PathCapture] content: pushed updated settings to page",
            next
          );
        } catch {}
      }
    });
  } catch (e) {
    console.warn("[PathCapture] injectPageHook failed", e);
  }
})();

// -------- Path matching (simple '*' wildcard -> regex) --------
function wildcardToRegex(pattern) {
  const esc = (s) => s.replace(/[-/\\^$+?.()|[\]{}]/g, "\\$&");
  const rx = "^" + esc(pattern).replace(/\*/g, ".*") + "$";
  return new RegExp(rx);
}

function pathMatches(pathname, pattern) {
  // Empty pattern => never match
  if (!pattern) return false;
  try {
    const rx = wildcardToRegex(pattern);
    return rx.test(pathname || "/");
  } catch {
    return false;
  }
}

// -------- Utilities --------
function abToBase64(buf) {
  // Avoid huge strings; this is fine up to ~10–20MB
  let binary = "";
  const bytes = new Uint8Array(buf);
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

// -------- fetch wrapper --------
(function wrapFetch() {
  if (!window.fetch) return;
  const origFetch = window.fetch;

  window.fetch = async function (...args) {
    const res = await origFetch.apply(this, args);

    try {
      const url = res.url || (args[0] && String(args[0]));
      const { pathname } = new URL(url, location.href);
      const pattern = settingsCache.pattern || "*details*";
      console.log("[PathCapture] content(fetch) seen", {
        url,
        pathname,
        pattern,
        status: res.status,
        ok: res.ok,
        type: res.type,
      });

      if (!pathMatches(pathname, pattern)) {
        console.log("[PathCapture] content(fetch) skip: pattern mismatch", {
          pathname,
          pattern,
        });
        return res;
      }

      const cloned = res.clone();

      // Some responses may be opaque and will throw here
      const buf = await cloned.arrayBuffer();
      const approxBytes = buf.byteLength;

      if (approxBytes > (settingsCache.maxBytes ?? 10 * 1024 * 1024)) {
        console.log("[PathCapture] content(fetch) skip: over maxBytes", {
          approxBytes,
          maxBytes: settingsCache.maxBytes,
          url,
          pathname,
        });
        return res;
      }

      const contentType =
        cloned.headers.get("content-type") || "application/octet-stream";
      const bodyBase64 = abToBase64(buf);

      console.log("[PathCapture] content(fetch) forwarding to background", {
        url,
        pathname,
        contentType,
        approxBytes,
      });
      chrome.runtime.sendMessage(
        {
          type: "network-capture",
          url,
          path: pathname,
          contentType,
          bodyBase64,
        },
        (resp) => {
          console.log(
            "[PathCapture] fetch capture -> background response:",
            resp
          );
        }
      );
    } catch (err) {
      console.warn("[PathCapture] content(fetch) skip: read/opaque/error", {
        error: String(err),
        arg0: args && args[0],
      });
    }

    return res;
  };

  console.log("[PathCapture] fetch wrapped");
})();

// -------- XHR wrapper --------
(function wrapXHR() {
  const OrigXHR = window.XMLHttpRequest;
  if (!OrigXHR) return;

  function PatchedXHR() {
    const xhr = new OrigXHR();
    let requestUrl = "";
    let method = "GET";

    xhr.addEventListener("load", () => {
      try {
        const url = requestUrl || xhr.responseURL;
        if (!url) return;

        const { pathname } = new URL(url, location.href);
        const pattern = settingsCache.pattern || "*details*";
        console.log("[PathCapture] content(XHR) load seen", {
          url,
          pathname,
          pattern,
          status: xhr.status,
          responseType: xhr.responseType,
        });
        if (!pathMatches(pathname, pattern)) {
          console.log("[PathCapture] content(XHR) skip: pattern mismatch", {
            pathname,
            pattern,
          });
          return;
        }

        // Strategy: try to read as text; if responseType is 'arraybuffer', use that.
        let contentType =
          xhr.getResponseHeader("content-type") || "application/octet-stream";

        if (
          xhr.responseType === "arraybuffer" &&
          xhr.response instanceof ArrayBuffer
        ) {
          const buf = xhr.response;
          if (buf.byteLength > (settingsCache.maxBytes ?? 10 * 1024 * 1024)) {
            console.log("[PathCapture] content(XHR) skip: over maxBytes", {
              approxBytes: buf.byteLength,
              maxBytes: settingsCache.maxBytes,
              url,
              pathname,
            });
            return;
          }
          const bodyBase64 = abToBase64(buf);
          console.log("[PathCapture] content(XHR) forwarding (arraybuffer)", {
            url,
            pathname,
            contentType,
            approxBytes: buf.byteLength,
          });
          chrome.runtime.sendMessage(
            {
              type: "network-capture",
              url,
              path: pathname,
              contentType,
              bodyBase64,
            },
            (resp) =>
              console.log(
                "[PathCapture] XHR(arraybuffer) capture -> background:",
                resp
              )
          );
          return;
        }

        // Fallback to text
        const text = xhr.responseText ?? "";
        const enc = new TextEncoder();
        const buf = enc.encode(text).buffer;
        if (buf.byteLength > (settingsCache.maxBytes ?? 10 * 1024 * 1024)) {
          console.log("[PathCapture] content(XHR) skip: over maxBytes", {
            approxBytes: buf.byteLength,
            maxBytes: settingsCache.maxBytes,
            url,
            pathname,
          });
          return;
        }
        const bodyBase64 = abToBase64(buf);
        // If no explicit type, call it text/plain
        if (!contentType || contentType === "application/octet-stream") {
          contentType = "text/plain; charset=utf-8";
        }
        console.log("[PathCapture] content(XHR) forwarding (text)", {
          url,
          pathname,
          contentType,
          approxBytes: buf.byteLength,
        });
        chrome.runtime.sendMessage(
          {
            type: "network-capture",
            url,
            path: pathname,
            contentType,
            bodyBase64,
          },
          (resp) =>
            console.log("[PathCapture] XHR(text) capture -> background:", resp)
        );
      } catch (err) {
        console.warn("[PathCapture] content(XHR) skip: read/error", {
          error: String(err),
          url: requestUrl || xhr.responseURL,
        });
      }
    });

    const origOpen = xhr.open;
    xhr.open = function (m, url, ...rest) {
      method = m;
      requestUrl = String(url || "");
      try {
        console.log("[PathCapture] content(XHR.open)", {
          method: m,
          url: requestUrl,
        });
      } catch {}
      return origOpen.call(xhr, m, url, ...rest);
    };

    return xhr;
  }

  PatchedXHR.prototype = OrigXHR.prototype;
  window.XMLHttpRequest = PatchedXHR;

  console.log("[PathCapture] XHR wrapped");
})();
