/* popup.js */

const HISTORY_KEY = "captureHistory";
const SETTINGS_KEY = "captureSettings";

const $pattern = document.getElementById("pattern");
const $save = document.getElementById("save");
const $history = document.getElementById("history");
const $clear = document.getElementById("clear");

function renderHistory(items = []) {
  $history.innerHTML = "";
  for (const item of items) {
    const li = document.createElement("li");

    const ts = new Date(item.ts);
    const tsSpan = document.createElement("span");
    tsSpan.className = "ts";
    tsSpan.textContent = ts.toLocaleString();

    const fileSpan = document.createElement("span");
    fileSpan.className = "file";
    fileSpan.textContent = item.fileName;

    const urlA = document.createElement("a");
    urlA.href = item.url;
    urlA.textContent = "open";
    urlA.target = "_blank";
    urlA.rel = "noopener noreferrer";
    urlA.style.marginLeft = "8px";

    li.appendChild(tsSpan);
    li.appendChild(fileSpan);
    li.appendChild(document.createTextNode(" — "));
    li.appendChild(urlA);
    $history.appendChild(li);
  }
}

async function loadState() {
  // Ask background for consolidated state
  const resp = await chrome.runtime.sendMessage({ type: "get-state" });
  if (!resp?.ok) {
    console.log("[PathCapture][popup] get-state failed", resp);
    return;
  }
  const { settings, history } = resp;
  $pattern.value = settings?.pattern || "*details*";
  renderHistory(history || []);
  console.log("[PathCapture][popup] loaded", {
    settings,
    historyCount: history?.length || 0,
  });
}

$save.addEventListener("click", async () => {
  const nextPattern = $pattern.value.trim() || "*details*";
  const resp = await chrome.runtime.sendMessage({
    type: "update-settings",
    settings: { pattern: nextPattern },
  });
  console.log("[PathCapture][popup] save settings response", resp);
});

$clear.addEventListener("click", async () => {
  await chrome.storage.local.set({ [HISTORY_KEY]: [] });
  renderHistory([]);
  console.log("[PathCapture][popup] history cleared");
});

loadState().catch((err) => console.error(err));
