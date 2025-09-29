## Path Capture — Save Matches (Chrome MV3 Extension)

Intercepts page-initiated `fetch` and `XMLHttpRequest` across all sites. When a request's `URL.pathname` matches a wildcard filter (default `*details*`), the response body is saved to disk via `chrome.downloads`. A compact history (timestamp, URL, saved file) is shown in the popup, where you can also update the filter quickly.

### Features

- **Capture page-initiated network calls**: `fetch` and `XMLHttpRequest` wrapped at `document_start`.
- **Wildcard path filter**: Simple `*` wildcard against `URL.pathname` (default `*details*`).
- **Save responses to disk**: Uses `chrome.downloads` with a generated filename including a timestamp.
- **Compact history**: Last 100 captures stored in `chrome.storage.local`, shown in the popup UI.
- **Size cap**: 10MB default to avoid thrashing; configurable.

### Limits

- **What it captures**: Only page JS-initiated requests (fetch/XHR). Does not capture browser-initiated static assets (images, CSS, etc.) or opaque responses (e.g., `mode: 'no-cors'`).
- **Bodies only when readable**: Opaque responses will fail when attempting to read body.

### File Structure

```
manifest.json
background.js           # Service worker
interceptor.js          # Content script
injected.js             # Page-context hooks (web accessible resource)
popup.html
popup.js
popup.css
icons/icon128.png       # Placeholder icon (optional)
```

### Install

1. Put these files in a folder.
2. Open `chrome://extensions`.
3. Toggle Developer mode.
4. Click "Load unpacked" and select the folder.

### Use

1. Click the extension icon. In the popup, set the path filter if desired (e.g., `*/api/*`, `*details*`).
2. Browse a site that performs network calls. For any response with a path that matches your filter, a download will start automatically.
3. The popup "Recent Saves" list shows timestamp, saved filename, and a link to the source URL.

### How It Works

- **Content script**: Wraps `window.fetch` and `XMLHttpRequest`. If `URL.pathname` matches the wildcard filter, it clones/reads the response body, encodes it to base64, and sends it to the background.
- **Injected script (page context)**: Hooks the real page `fetch`/XHR to ensure page-initiated requests are intercepted despite MV3 isolated worlds. Communicates via `window.postMessage` to the content script.
- **Background (service worker)**: Receives payloads, derives a filename from path + ISO timestamp, initiates `chrome.downloads.download`, and appends to a bounded history (100 entries).
- **Popup**: Reads current settings/history, displays them, and lets you update the path filter inline.

### Configuration

- **Path filter**: Stored in `chrome.storage.local` under `captureSettings.pattern`. Simple `*` wildcard is supported. Example: `*/api/*`.
- **Max bytes**: `captureSettings.maxBytes` (default 10MB). Increase if you expect large JSON.
- **Extension mappings**: Update `extFromContentType` in `background.js` to extend MIME → extension mapping.

### Tweaks

- Add per-domain settings (`host → pattern` map) and select appropriate filter at runtime.
- Filter by HTTP method/status by capturing `res.status`/`xhr.status` and adding guardrails.
- Capture request bodies for `fetch` where serializable (watch out for streams).

### Notes

If you need to capture static assets and all network traffic (including cross-origin opaque responses), consider a DevTools extension using the Chrome Debugger protocol (different architecture).
