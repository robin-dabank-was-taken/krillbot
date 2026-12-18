importScripts("library.js", "scrape.js");

async function localUp(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(400) });
    return response.ok;
  } catch {
    return false;
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message) return;
  if (message.type === "locals") {
    Promise.all([
      localUp("http://127.0.0.1:11434/api/tags"),
      localUp("http://127.0.0.1:8080/health"),
    ]).then(([ollama, strata]) => sendResponse({ ollama, strata }));
    return true;
  }
  if (message.type !== "scrape") return;
  chrome.storage.local
    .get("mahora")
    .then((stored) => {
      const saved = stored.mahora || {};
      return scrapePrompt(message.prompt, !!message.force, {
        gemini: saved.geminiKey,
        groq: saved.groqKey,
        mistral: saved.mistralKey,
        openai: saved.openaiKey,
        local: saved.local,
        engine: message.engine || "",
      }, message.phase || "fast", message.avoid || []);
    })
    .then((pack) => sendResponse(pack))
    .catch((error) => sendResponse({ ok: false, error: String(error && error.message || error) }));
  return true;
});

async function messageActiveTab(type) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url || !tab.url.startsWith("https://krillion.io/")) return;
  chrome.tabs.sendMessage(tab.id, { type }).catch(() => {});
}

function onKrillion(url) {
  return typeof url === "string" && url.startsWith("https://krillion.io/");
}

function syncPopup(tabId, url) {
  if (!tabId) return;
  chrome.action.setPopup({ tabId, popup: onKrillion(url) ? "" : "popup.html" });
}

function syncOpenTabs() {
  chrome.tabs.query({}).then((tabs) => {
    for (const tab of tabs) syncPopup(tab.id, tab.url);
  }).catch(() => {});
}

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.url || tab.url) syncPopup(tabId, info.url || tab.url);
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  chrome.tabs.get(tabId).then((tab) => syncPopup(tabId, tab.url)).catch(() => {});
});

chrome.runtime.onInstalled.addListener(syncOpenTabs);
chrome.runtime.onStartup.addListener(syncOpenTabs);
syncOpenTabs();

chrome.action.onClicked.addListener(() => {
  messageActiveTab("toggle");
});

chrome.commands.onCommand.addListener((command) => {
  if (command === "toggle-panel") messageActiveTab("toggle");
  if (command === "refresh-scrape") messageActiveTab("refresh");
});
