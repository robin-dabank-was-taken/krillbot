importScripts("scrape.js");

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

chrome.action.onClicked.addListener(() => {
  messageActiveTab("toggle");
});

chrome.commands.onCommand.addListener((command) => {
  if (command === "toggle-panel") messageActiveTab("toggle");
  if (command === "refresh-scrape") messageActiveTab("refresh");
});
