/* injected.js - runs in the page context to hook real window.fetch/XMLHttpRequest
   Communicates with the content script via window.postMessage.
*/

(function () {
  try {
    const win = window;
    if (win.__pathCaptureInjected) return;
    win.__pathCaptureInjected = true;

    let currentSettings = {
      pattern: document.currentScript?.dataset?.pattern || "*details*",
      maxBytes: Number(
        document.currentScript?.dataset?.maxBytes || 10 * 1024 * 1024
      ),
    };

    function wildcardToRegex(pattern) {
      const esc = (s) => s.replace(/[-\/\\^$+?.()|[\]{}]/g, "\\$&");
      const rx = "^" + esc(pattern).replace(/\*/g, ".*") + "$";
      return new RegExp(rx);
    }

    function pathMatches(pathname, pattern) {
      if (!pattern) return false;
      try {
        const rx = wildcardToRegex(pattern);
        return rx.test(pathname || "/");
      } catch {
        return false;
      }
    }

    function abToBase64(buf) {
      let binary = "";
      const bytes = new Uint8Array(buf);
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
      }
      return btoa(binary);
    }

    // Receive settings updates from content script
    win.addEventListener("message", (event) => {
      if (event.source !== win) return;
      const data = event.data;
      if (!data || data.__pathCapture !== true) return;
      if (data.type === "update-settings" && data.settings) {
        currentSettings = { ...currentSettings, ...data.settings };
      }
    });

    // Wrap fetch in page context
    if (win.fetch && !win.fetch.__pathCaptureWrapped) {
      const origFetch = win.fetch;
      const wrapped = async function (...args) {
        const res = await origFetch.apply(this, args);
        try {
          const url = res.url || (args[0] && String(args[0]));
          const { pathname } = new URL(url, location.href);
          const pattern = currentSettings.pattern || "*details*";
          console.log("[PathCapture] page(fetch) seen", {
            url,
            pathname,
            pattern,
            status: res.status,
            ok: res.ok,
            type: res.type,
          });
          if (!pathMatches(pathname, pattern)) {
            console.log("[PathCapture] page(fetch) skip: pattern mismatch", {
              pathname,
              pattern,
            });
            return res;
          }
          const cloned = res.clone();
          const buf = await cloned.arrayBuffer();
          const approxBytes = buf.byteLength;
          if (approxBytes > (currentSettings.maxBytes ?? 10 * 1024 * 1024)) {
            console.log("[PathCapture] page(fetch) skip: over maxBytes", {
              approxBytes,
              maxBytes: currentSettings.maxBytes,
              url,
              pathname,
            });
            return res;
          }
          const contentType =
            cloned.headers.get("content-type") || "application/octet-stream";
          const bodyBase64 = abToBase64(buf);
          console.log("[PathCapture] page(fetch) save", {
            url,
            pathname,
            contentType,
            approxBytes,
          });
          win.postMessage(
            {
              __pathCapture: true,
              type: "network-capture",
              url,
              path: pathname,
              contentType,
              bodyBase64,
            },
            "*"
          );
        } catch (e) {
          console.warn("[PathCapture] page(fetch) skip: read/opaque/error", {
            error: String(e),
            arg0: args && args[0],
          });
        }
        return res;
      };
      wrapped.__pathCaptureWrapped = true;
      win.fetch = wrapped;
    }

    // Wrap XHR in page context
    const OrigXHR = win.XMLHttpRequest;
    if (OrigXHR && !OrigXHR.__pathCaptureWrapped) {
      function PatchedXHR() {
        const xhr = new OrigXHR();
        let requestUrl = "";
        xhr.addEventListener("load", () => {
          try {
            const url = requestUrl || xhr.responseURL;
            if (!url) return;
            const { pathname } = new URL(url, location.href);
            const pattern = currentSettings.pattern || "*details*";
            console.log("[PathCapture] page(XHR) load seen", {
              url,
              pathname,
              pattern,
              status: xhr.status,
              responseType: xhr.responseType,
            });
            if (!pathMatches(pathname, pattern)) {
              console.log("[PathCapture] page(XHR) skip: pattern mismatch", {
                pathname,
                pattern,
              });
              return;
            }
            let contentType =
              xhr.getResponseHeader("content-type") ||
              "application/octet-stream";
            if (
              xhr.responseType === "arraybuffer" &&
              xhr.response instanceof ArrayBuffer
            ) {
              const buf = xhr.response;
              if (
                buf.byteLength > (currentSettings.maxBytes ?? 10 * 1024 * 1024)
              ) {
                console.log("[PathCapture] page(XHR) skip: over maxBytes", {
                  approxBytes: buf.byteLength,
                  maxBytes: currentSettings.maxBytes,
                  url,
                  pathname,
                });
                return;
              }
              const bodyBase64 = abToBase64(buf);
              console.log("[PathCapture] page(XHR) save (arraybuffer)", {
                url,
                pathname,
                contentType,
                approxBytes: buf.byteLength,
              });
              win.postMessage(
                {
                  __pathCapture: true,
                  type: "network-capture",
                  url,
                  path: pathname,
                  contentType,
                  bodyBase64,
                },
                "*"
              );
              return;
            }
            const text = xhr.responseText ?? "";
            const enc = new TextEncoder();
            const buf = enc.encode(text).buffer;
            if (
              buf.byteLength > (currentSettings.maxBytes ?? 10 * 1024 * 1024)
            ) {
              console.log("[PathCapture] page(XHR) skip: over maxBytes", {
                approxBytes: buf.byteLength,
                maxBytes: currentSettings.maxBytes,
                url,
                pathname,
              });
              return;
            }
            const bodyBase64 = abToBase64(buf);
            if (!contentType || contentType === "application/octet-stream") {
              contentType = "text/plain; charset=utf-8";
            }
            console.log("[PathCapture] page(XHR) save (text)", {
              url,
              pathname,
              contentType,
              approxBytes: buf.byteLength,
            });
            win.postMessage(
              {
                __pathCapture: true,
                type: "network-capture",
                url,
                path: pathname,
                contentType,
                bodyBase64,
              },
              "*"
            );
          } catch (e) {
            console.warn("[PathCapture] page(XHR) skip: read/error", {
              error: String(e),
              url: requestUrl || xhr.responseURL,
            });
          }
        });
        const origOpen = xhr.open;
        xhr.open = function (m, url, ...rest) {
          requestUrl = String(url || "");
          try {
            console.log("[PathCapture] page(XHR.open)", {
              method: m,
              url: requestUrl,
            });
          } catch {}
          return origOpen.call(xhr, m, url, ...rest);
        };
        return xhr;
      }
      PatchedXHR.prototype = OrigXHR.prototype;
      PatchedXHR.__pathCaptureWrapped = true;
      win.XMLHttpRequest = PatchedXHR;
    }
  } catch {
    // swallow
  }
})();
