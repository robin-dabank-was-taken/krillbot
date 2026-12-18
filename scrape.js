/* Mahorabot scraper.
   Gemini proposes answers in five tiers when a key is saved.
   Otherwise a keyless web model does. A search for "<topic> krillion"
   adds extra ideas and can override a tier when a page prints a score.
   Wikipedia only fills a tier that is still thin. */

const MAHORA_TIERS = ["plankton", "schooler", "rare", "deepcut", "krillion"];

const STOP = new Set(
  "a an the of in on for and or to with from by at as into over name something thing things kind type types list lists answer answers category categories wikipedia wiki krillion puffer party edit citation retrieved read more search images videos maps news shopping".split(
    " "
  )
);

const BLOCK_HOST =
  /porn|xxx|xvideos|xhamster|redtube|youporn|tube|casino|bet365|draftkings/i;

const cache = new Map();
const inflight = new Map();

function emptyTiers() {
  return { plankton: [], schooler: [], rare: [], deepcut: [], krillion: [] };
}

function decodeHtml(value) {
  return String(value || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, " ")
    .trim();
}

function norm(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function topicOf(prompt) {
  return String(prompt || "")
    .replace(/^(?:name|list|give me|give|think of)\s+/i, "")
    .replace(/^(?:a|an|some|something|the|me)\s+/i, "")
    .replace(/\b(?:whose name|that)\s+(?=(?:start|begin|end))/gi, " ")
    .replace(/\b(?:start(?:s|ing)?|begin(?:s|ning)?)\s+with\b[^.(]*/gi, " ")
    .replace(/\bend(?:s|ing)?\s+(?:with|in)\b[^.(]*/gi, " ")
    .replace(/\bcontain(?:s|ing)?\b[^.(]*/gi, " ")
    .replace(/\b\d+\s*[- ]\s*letters?\b/gi, " ")
    .replace(/[?.!]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function goodName(name) {
  const text = decodeHtml(name)
    .replace(/^["']|["']$/g, "")
    .replace(/\s*\[[\sa-z]{2,8}\]\s*$/i, "")
    .trim();
  if (text.includes(":")) return "";
  if (text.length < 2 || text.length > 40) return "";
  if (!/[a-z]/i.test(text)) return "";
  if (/\d/.test(text) && !/^[A-Z]{2,}\d/.test(text)) {
    if ((text.match(/\d/g) || []).length > 1) return "";
  }
  const key = norm(text);
  if (!key || STOP.has(key)) return "";
  const words = key.split(" ");
  if (words.every((word) => STOP.has(word))) return "";
  if (/^(list of|history of|flag of|geography of|economy of|demographics of|culture of)\b/.test(key)) return "";
  if (/\b(krillion|wikipedia|puffer party|citation needed|placeholder|obscure cheese)\b/.test(key)) return "";
  if (/\b(example|some obscure)\b/.test(key)) return "";
  return text;
}

function uniquePush(list, seen, name) {
  const clean = goodName(name);
  if (!clean) return;
  const key = norm(clean);
  if (seen.has(key)) return;
  seen.add(key);
  list.push(clean);
}

async function fetchText(url, headers, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms || 9000);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      redirect: "follow",
      headers: headers || {},
    });
    if (!response.ok) throw new Error(response.status + " " + url);
    return await response.text();
  } finally {
    clearTimeout(timer);
  }
}

async function wiki(params) {
  const query = new URLSearchParams({ ...params, format: "json" });
  const headers = {
    "Api-User-Agent": "Mahorabot/1.0 (personal puffer party helper)",
    Accept: "application/json",
  };
  let lastError;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch("https://en.wikipedia.org/w/api.php?" + query, { headers });
      const text = await response.text();
      if (response.status === 429 || /too many requests/i.test(text)) {
        throw new Error("Wikipedia is rate limiting. Wait a minute, then let the category show again.");
      }
      if (!response.ok) throw new Error(response.status + " from Wikipedia");
      return JSON.parse(text);
    } catch (error) {
      lastError = error;
      if (/rate limiting/i.test(String(error.message))) throw error;
      await new Promise((resolve) => setTimeout(resolve, 700));
    }
  }
  throw lastError;
}

function mentions(hay, word) {
  if (hay.includes(word)) return true;
  if (word.length > 4 && hay.includes(word.slice(0, -1))) return true;
  return false;
}

function scoreCategory(title, topic) {
  const hay = title.toLowerCase().replace(/^category:/, "");
  const words = norm(topic)
    .split(" ")
    .filter((word) => word.length > 2 && !STOP.has(word));
  let score = 0;
  for (const word of words) score += mentions(hay, word) ? word.length : -2;
  if (/\bby\b|former|history|template|stub|disambiguation|articles|class\b|pages/i.test(hay)) score -= 8;
  return score;
}

async function categoryNames(topic) {
  const search = await wiki({
    action: "query",
    list: "search",
    srsearch: topic,
    srnamespace: "14",
    srlimit: "6",
  });
  const hits = ((search.query && search.query.search) || [])
    .map((hit) => ({ title: hit.title, score: scoreCategory(hit.title, topic) }))
    .filter((hit) => hit.score >= 4)
    .sort((a, b) => b.score - a.score);
  for (const hit of hits) {
    const names = [];
    const seen = new Set();
    for (const letter of ["a", "e", "i", "m", "q", "u"]) {
      const members = await wiki({
        action: "query",
        list: "categorymembers",
        cmtitle: hit.title,
        cmlimit: "12",
        cmtype: "page",
        cmstartsortkeyprefix: letter,
      });
      for (const member of (members.query && members.query.categorymembers) || []) {
        uniquePush(names, seen, member.title.replace(/_/g, " "));
      }
    }
    if (names.length >= 8) return { title: hit.title, names: acrossAlphabet(names) };
  }
  return { title: "", names: [] };
}

function namesFromWikiHtml(html) {
  const cut = String(html).split(/id="(?:See_also|References|Notes|External_links)"/i)[0];
  const tables = cut.match(/<table[^>]*wikitable[^>]*>[\s\S]*?<\/table>/gi) || [];
  const names = [];
  const seen = new Set();
  for (const table of tables) {
    const rows = table.match(/<tr[\s\S]*?<\/tr>/gi) || [];
    const headers = [...(rows[0] || "").matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((cell) =>
      decodeHtml(cell[1]).toLowerCase()
    );
    let nameCol = headers.findIndex((header) => /\b(name|cheese|title)\b/.test(header));
    if (nameCol < 0) nameCol = 0;
    for (const row of rows.slice(1)) {
      const cells = [...row.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)];
      const cell = (cells[nameCol] || cells[0] || [])[1] || "";
      const titled = cell.match(/<a [^>]*href="\/wiki\/(?![^"]*:)[^"]+"[^>]*title="([^"]+)"/i);
      const linked = cell.match(/<a [^>]*href="\/wiki\/(?![^"]*:)[^"]+"[^>]*>([^<]+)<\/a>/i);
      const before = names.length;
      uniquePush(names, seen, titled ? titled[1] : linked ? linked[1] : "");
      if (names.length === before) uniquePush(names, seen, decodeHtml(cell).split(",")[0]);
    }
  }
  return names;
}

function sampleNames(list) {
  return acrossAlphabet(list, 60);
}

async function proseNames(topic) {
  const search = await wiki({ action: "query", list: "search", srsearch: topic, srlimit: "1" });
  const title = search.query && search.query.search && search.query.search[0] && search.query.search[0].title;
  if (!title) return [];
  const data = await wiki({
    action: "query",
    prop: "extracts",
    exintro: "1",
    explaintext: "1",
    titles: title,
  });
  const pages = (data.query && data.query.pages) || {};
  const page = Object.values(pages)[0] || {};
  const names = [];
  const seen = new Set();
  const chunks = String(page.extract || "").match(/(?:such as|including|like)\s+([^.]{3,160})/gi) || [];
  for (const chunk of chunks) {
    const list = chunk.replace(/^(?:such as|including|like)\s+/i, "");
    for (const part of list.split(/,|\band\b/)) {
      const cleaned = part.trim();
      if (cleaned.split(/\s+/).length > 3) continue;
      if (/^(into|from|with|when|that|their|these|this|than|by)\b/i.test(cleaned)) continue;
      uniquePush(names, seen, cleaned);
    }
  }
  return names.length >= 4 ? names : [];
}

async function listNames(topic) {
  const search = await wiki({
    action: "query",
    list: "search",
    srsearch: "List of " + topic,
    srlimit: "5",
  });
  const hits = (search.query && search.query.search) || [];
  const page = hits.find((hit) => /^list of /i.test(hit.title));
  if (!page) return { title: "", names: [] };
  const parsed = await wiki({ action: "parse", page: page.title, prop: "text" });
  const html = parsed.parse && parsed.parse.text && parsed.parse.text["*"];
  return { title: page.title, names: html ? namesFromWikiHtml(html) : [] };
}

function unwrapBing(href) {
  if (!href) return "";
  try {
    const url = new URL(href, "https://www.bing.com");
    const packed = url.searchParams.get("u");
    if (packed && packed.startsWith("a1")) {
      const decoded = atob(packed.slice(2).replace(/-/g, "+").replace(/_/g, "/"));
      if (/^https?:\/\//.test(decoded)) return decoded;
    }
    if (url.hostname.endsWith("bing.com")) return "";
    return url.href;
  } catch {
    return "";
  }
}

function parseBing(html) {
  const results = [];
  const blocks = String(html).split('class="b_algo"').slice(1);
  for (const block of blocks.slice(0, 8)) {
    const href = (block.match(/<h2[\s\S]*?<a[^>]+href="([^"]+)"/i) || [])[1] || "";
    const cite = decodeHtml((block.match(/<cite[^>]*>([\s\S]*?)<\/cite>/i) || [])[1] || "");
    const cap = decodeHtml((block.match(/<p[^>]*>([\s\S]*?)<\/p>/i) || [])[1] || "");
    const url = unwrapBing(href);
    const blob = cite + " " + cap + " " + url;
    if (BLOCK_HOST.test(blob)) continue;
    results.push({ url, cite, cap });
  }
  return results;
}

function tierFromScore(score) {
  if (score >= 95) return "krillion";
  if (score >= 75) return "deepcut";
  if (score >= 45) return "rare";
  if (score >= 22) return "schooler";
  return "plankton";
}

function tierWord(word) {
  const key = String(word || "").toLowerCase().replace(/\s+/g, "");
  if (key === "deepcut" || key === "deep") return "deepcut";
  if (MAHORA_TIERS.includes(key)) return key;
  return "";
}

function ideasFromText(text) {
  const explicit = [];
  const plain = [];
  const seen = new Set();
  const source = String(text || "");
  const scored =
    /\b([A-Z][A-Za-z0-9'’.]+(?:[ -][A-Z][A-Za-z0-9'’.]+){0,3})\s*(?:[·•|:–—-]|[(])\s*(100|85|60|30|15|10)\b/g;
  for (const match of source.matchAll(scored)) {
    const name = goodName(match[1]);
    if (!name || seen.has(norm(name))) continue;
    seen.add(norm(name));
    explicit.push({ name, tier: tierFromScore(Number(match[2])) });
  }
  for (const line of source.split(/\n|<br\s*\/?>|<\/p>|<\/li>|<\/h\d>/i)) {
    const plainLine = decodeHtml(line);
    const tier = tierWord((plainLine.match(/\b(plankton|schooler|rare|deep cut|deepcut|krillion)\b/i) || [])[1]);
    const name = goodName((plainLine.match(/\b([A-Z][a-z]+(?:[ '-][A-Z][a-z]+){0,3})\b/) || [])[1]);
    if (!tier || !name || seen.has(norm(name))) continue;
    seen.add(norm(name));
    explicit.push({ name, tier });
  }
  const phrases = source.match(/\b[A-Z][a-z]+(?:[ '-][A-Z][a-z]+){0,2}\b/g) || [];
  for (const phrase of phrases) {
    const name = goodName(phrase);
    if (!name || seen.has(norm(name))) continue;
    seen.add(norm(name));
    plain.push(name);
    if (plain.length >= 30) break;
  }
  return { explicit, plain };
}

async function bingSearch(query) {
  const url = "https://www.bing.com/search?q=" + encodeURIComponent(query) + "&count=8";
  const html = await fetchText(
    url,
    {
      "User-Agent":
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "Accept-Language": "en-US,en;q=0.9",
      Accept: "text/html",
    },
    9000
  );
  return parseBing(html);
}

async function sitelinkCounts(names) {
  const counts = new Map();
  const chunkSize = 40;
  for (let index = 0; index < names.length; index += chunkSize) {
    const chunk = names.slice(index, index + chunkSize);
    const query = new URLSearchParams({
      action: "wbgetentities",
      sites: "enwiki",
      titles: chunk.join("|"),
      props: "sitelinks",
      format: "json",
    });
    try {
      const text = await fetchText(
        "https://www.wikidata.org/w/api.php?" + query,
        { "Api-User-Agent": "Mahorabot/1.0", Accept: "application/json" },
        9000
      );
      const data = JSON.parse(text);
      for (const entity of Object.values(data.entities || {})) {
        const title = entity.sitelinks && entity.sitelinks.enwiki && entity.sitelinks.enwiki.title;
        if (!title || entity.missing === "") continue;
        counts.set(norm(title), Object.keys(entity.sitelinks || {}).length);
      }
    } catch {
      /* Fame scores are optional. Order still produces tiers. */
    }
  }
  return counts;
}

function assignTiers(names, counts, explicit) {
  const tiers = emptyTiers();
  const placed = new Set();
  const rest = [];
  for (const name of names) {
    const key = norm(name);
    if (placed.has(key)) continue;
    placed.add(key);
    if (explicit.has(key)) tiers[explicit.get(key)].push(name);
    else rest.push(name);
  }
  const mixed = acrossAlphabet(rest);
  mixed.sort((a, b) => (counts.get(norm(b)) || 0) - (counts.get(norm(a)) || 0));
  rest.length = 0;
  rest.push(...mixed);
  const cuts = [0.12, 0.28, 0.55, 0.8, 1];
  const labels = MAHORA_TIERS;
  rest.forEach((name, index) => {
    const position = rest.length <= 1 ? 0.5 : index / (rest.length - 1);
    let bucket = cuts.findIndex((cut) => position <= cut);
    if (bucket < 0) bucket = labels.length - 1;
    tiers[labels[bucket]].push(name);
  });
  for (const id of MAHORA_TIERS) tiers[id] = acrossAlphabet(tiers[id]);
  return { tiers, placed };
}

function aiText(raw) {
  const text = String(raw || "").trim().slice(0, 20000);
  try {
    const data = JSON.parse(text);
    const message = data.choices && data.choices[0] && data.choices[0].message;
    let content = message && message.content;
    if (Array.isArray(content)) content = content.map((part) => (part && (part.text || part.content)) || "").join("");
    if (!content && message && message.reasoning) content = message.reasoning;
    content = content || data.output_text || data.text || "";
    if (content) return String(content).slice(0, 20000);
  } catch {
    /* The text endpoint returns the answer itself. */
  }
  return text;
}

function parseAiTiers(raw) {
  const text = aiText(raw);
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return emptyTiers();
  let data;
  try {
    data = JSON.parse(text.slice(start, end + 1));
  } catch {
    return emptyTiers();
  }
  const tiers = emptyTiers();
  const seen = new Set();
  const keys = {
    obvious: "plankton",
    familiar: "schooler",
    uncommon: "rare",
    specialist: "deepcut",
    obscure: "krillion",
    plankton: "plankton",
    schooler: "schooler",
    rare: "rare",
    deepcut: "deepcut",
    krillion: "krillion",
  };
  const take = (id, list) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      const name = goodName(typeof item === "string" ? item : item && (item.answer || item.name));
      const key = norm(name);
      if (!name || seen.has(key)) continue;
      seen.add(key);
      tiers[id].push(name);
    }
  };
  const absorb = (node) => {
    if (!node || typeof node !== "object" || Array.isArray(node)) return;
    for (const [label, child] of Object.entries(node)) {
      const id = keys[String(label || "").toLowerCase()];
      if (id) take(id, child);
      else if (child && typeof child === "object") absorb(child);
    }
  };
  absorb(data);
  for (const id of MAHORA_TIERS) tiers[id] = acrossAlphabet(tiers[id], 3);
  return tiers;
}

function tierCount(tiers) {
  if (!tiers) return 0;
  return MAHORA_TIERS.reduce((sum, id) => sum + (Array.isArray(tiers[id]) ? tiers[id].length : 0), 0);
}

function relevantSnippet(text, topic) {
  const words = norm(topic).split(" ").filter((word) => word.length > 3 && !STOP.has(word));
  if (!words.length) return true;
  const hay = norm(text);
  return words.some((word) => hay.includes(word.length > 5 ? word.slice(0, 5) : word));
}

function aiQuestion(prompt, topic, notes) {
  return [
    "JSON only. Keys obvious, familiar, uncommon, specialist, obscure. Three real unique answers each, about 15 in total.",
    "obvious = what almost everyone says first. familiar = still well known.",
    "uncommon = real but uncommon. specialist = specialist knowledge.",
    "obscure = real and very obscure. Never put a famous answer in obscure. No placeholders.",
    "Every answer must be a valid response to the prompt. Do not copy the key names.",
    "Obey every letter constraint in the prompt.",
    "Category: " + topic + ". Prompt: " + prompt + ".",
    notes ? "Notes, ignore if unrelated: " + notes.slice(0, 240) : "",
  ]
    .filter(Boolean)
    .join(" ");
}

function geminiError(status, raw) {
  if (/API key not valid|API_KEY_INVALID|invalid api key/i.test(raw)) {
    return "Gemini rejected that key. Make a new one at aistudio.google.com/apikey.";
  }
  if (status === 403) return "Gemini refused this key. Check the key restrictions in AI Studio.";
  if (status === 429) return "Gemini is rate limiting. Wait a moment and hit Scrape again.";
  return "Gemini returned " + status + ".";
}

const keyState = new Map();
let keyStateLoaded = false;
let keyStateLoad = null;
const GEMINI_MODELS = ["gemini-flash-latest", "gemini-2.5-flash"];

function keySlot(provider, model, apiKey) {
  return provider + ":" + model + ":" + String(apiKey || "").slice(-4);
}

function slotOf(id) {
  let slot = keyState.get(id);
  if (!slot) {
    slot = { until: 0, stamps: [] };
    keyState.set(id, slot);
  }
  return slot;
}

function loadKeyState() {
  if (keyStateLoaded) return Promise.resolve();
  if (keyStateLoad) return keyStateLoad;
  keyStateLoad = (async () => {
    try {
      if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
        const stored = await chrome.storage.local.get("mahoraCooldowns");
        const data = stored.mahoraCooldowns || {};
        const now = Date.now();
        for (const [id, slot] of Object.entries(data)) {
          const stamps = Array.isArray(slot.stamps) ? slot.stamps.filter((stamp) => stamp > now - 86400000) : [];
          const until = Number(slot.until) || 0;
          if (until > now || stamps.length) keyState.set(id, { until, stamps });
        }
      }
    } catch {
      /* A restarted worker starts from an empty cooldown map. */
    }
    keyStateLoaded = true;
  })();
  return keyStateLoad;
}

function persistKeyState() {
  if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) return;
  const data = {};
  const now = Date.now();
  for (const [id, slot] of keyState) {
    const stamps = slot.stamps.filter((stamp) => stamp > now - 86400000);
    if (slot.until > now || stamps.length) data[id] = { until: slot.until, stamps };
  }
  chrome.storage.local.set({ mahoraCooldowns: data }).catch(() => {});
}

function keyReady(provider, model, apiKey, rpm, rpd) {
  const slot = slotOf(keySlot(provider, model, apiKey));
  const now = Date.now();
  if (slot.until > now) return false;
  slot.stamps = slot.stamps.filter((stamp) => stamp > now - 86400000);
  if (rpd && slot.stamps.length >= rpd) return false;
  if (rpm && slot.stamps.filter((stamp) => stamp > now - 60000).length >= rpm) return false;
  return true;
}

function noteKeyUse(provider, model, apiKey) {
  slotOf(keySlot(provider, model, apiKey)).stamps.push(Date.now());
  persistKeyState();
}

function coolKey(provider, model, apiKey, ms) {
  if (!ms) return;
  const slot = slotOf(keySlot(provider, model, apiKey));
  slot.until = Math.max(slot.until || 0, Date.now() + ms);
  persistKeyState();
}

function durationMs(value) {
  const text = String(value || "").trim();
  if (!text) return 0;
  let ms = 0;
  let matched = false;
  const pattern = /(\d+(?:\.\d+)?)\s*(ms|s|m|h)/gi;
  let match;
  while ((match = pattern.exec(text))) {
    matched = true;
    const amount = Number(match[1]);
    const unit = match[2].toLowerCase();
    ms += unit === "ms" ? amount : unit === "s" ? amount * 1000 : unit === "m" ? amount * 60000 : amount * 3600000;
  }
  return matched ? ms : 0;
}

function retryMsFrom(response, raw) {
  const retryAfter = response.headers.get("retry-after");
  let ms = 0;
  if (retryAfter) {
    const seconds = Number(retryAfter);
    ms = Number.isFinite(seconds) ? seconds * 1000 : durationMs(retryAfter);
  }
  if (!ms) ms = durationMs(response.headers.get("x-ratelimit-reset-requests"));
  if (!ms) {
    const bodyWait = String(raw || "").match(/try again in\s+((?:\d+(?:\.\d+)?\s*(?:ms|s|m|h)\s*)+)/i);
    if (bodyWait) ms = durationMs(bodyWait[1]);
  }
  if (!ms) {
    const delay = String(raw || "").match(/retryDelay"\s*:\s*"([^"]+)"/i);
    if (delay) ms = durationMs(delay[1]);
  }
  if (!ms) return 0;
  return Math.min(ms + 250, 24 * 60 * 60 * 1000);
}

function quotaHoldMs(response) {
  const waits = [];
  const requests = Number(response.headers.get("x-ratelimit-remaining-requests"));
  const tokens = Number(response.headers.get("x-ratelimit-remaining-tokens"));
  if (requests === 0) waits.push(durationMs(response.headers.get("x-ratelimit-reset-requests")) || 60000);
  if (tokens === 0) waits.push(durationMs(response.headers.get("x-ratelimit-reset-tokens")) || 60000);
  if (!waits.length) return 0;
  return Math.min(Math.max(...waits) + 250, 24 * 60 * 60 * 1000);
}

function holdKey(provider, models, model, apiKey, error) {
  const status = error && error.status;
  const account = status === 401 || status === 402 || status === 403;
  const limited = !!(error && (error.limited || status === 429));
  if (!account && !limited) return;
  const ms = status === 402 ? 60 * 60 * 1000 : account ? 10 * 60 * 1000 : (error.retryMs || 60000);
  for (const target of account ? models : [model]) coolKey(provider, target, apiKey, ms);
}

async function geminiPost(apiKey, model, question, maxOutputTokens) {
  await loadKeyState();
  if (!keyReady("Gemini", model, apiKey, 10, 0)) return { skipped: true };
  noteKeyUse("Gemini", model, apiKey);
  const response = await fetch(
    "https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent",
    {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: question }] }],
        generationConfig: { temperature: 0.4, maxOutputTokens, responseMimeType: "application/json" },
      }),
      signal: AbortSignal.timeout(12000),
    }
  );
  const raw = await response.text();
  if (!response.ok) {
    const error = new Error(geminiError(response.status, raw));
    error.status = response.status;
    error.limited = response.status === 429 || chatLimited(response.status, raw);
    error.retryMs = retryMsFrom(response, raw);
    holdKey("Gemini", GEMINI_MODELS, model, apiKey, error);
    throw error;
  }
  const hold = quotaHoldMs(response);
  if (hold) coolKey("Gemini", model, apiKey, hold);
  return { raw };
}

async function askGemini(apiKey, prompt, topic, notes) {
  const question = aiQuestion(prompt, topic, notes);
  let last = "Gemini returned no answers.";
  let skipped = 0;
  for (const model of GEMINI_MODELS) {
    let posted;
    try {
      posted = await geminiPost(apiKey, model, question, 800);
    } catch (error) {
      last = error.message || last;
      if (error.status === 404 || error.status === 429 || error.limited) continue;
      throw error;
    }
    if (posted.skipped) {
      skipped += 1;
      continue;
    }
    let text = "";
    try {
      const data = JSON.parse(posted.raw);
      const parts = data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts;
      text = Array.isArray(parts) ? parts.map((part) => part.text || "").join("\n") : "";
    } catch {
      text = posted.raw;
    }
    const tiers = parseAiTiers(text);
    if (tierCount(tiers) >= 8) return tiers;
    last = "Gemini answered, but not enough names.";
  }
  if (skipped === GEMINI_MODELS.length) throw new Error("Gemini is rate limiting. Wait a moment and hit Scrape again.");
  throw new Error(last);
}

async function askKeyless(prompt, topic, notes) {
  const question = aiQuestion(prompt, topic, notes);
  const result = await askOneFree("think", question, 12000);
  if (result.ok && tierCount(result.tiers) >= 3) return result.tiers;
  if (result.limited || result.skipped) throw new Error("Answers are rate limited right now. Hit Refresh in a few seconds.");
  throw new Error(result.status ? "Web AI returned " + result.status + "." : "Web AI answered, but not enough names.");
}

function fastQuestion(prompt, topic) {
  return [
    "JSON only. Keys obvious, familiar. Three short real answers each. No explanation.",
    "obvious = what almost everyone says first. familiar = still well known.",
    "Every answer must be a valid response to the prompt. Do not copy the key names.",
    "Category: " + topic + ". Prompt: " + prompt + ".",
  ].join(" ");
}

function thinkQuestion(prompt, topic, avoid) {
  const skip = (avoid || []).filter(Boolean).slice(0, 24).join(", ");
  return [
    "JSON only. Keys uncommon, specialist, obscure. Three real unique answers each. No explanation.",
    "uncommon = uncommon. specialist = specialist knowledge. obscure = real and very obscure.",
    "Never use a famous answer. No placeholders. Every answer must fit the prompt.",
    skip ? "Do not repeat: " + skip + "." : "",
    "Category: " + topic + ". Prompt: " + prompt + ".",
  ]
    .filter(Boolean)
    .join(" ");
}

function chatLimited(status, raw) {
  return status === 429 || status === 402 || /rate_limit|too many requests|PROMOTION_MODEL_LIMIT|come back later/i.test(String(raw || ""));
}

const SOLAR = { url: "https://api.kilo.ai/api/gateway/v1/chat/completions", model: "upstage/solar-mini-4-5-free" };
const KILO = { url: "https://api.kilo.ai/api/gateway/v1/chat/completions", model: "kilo-auto/free", reasoning: "none" };
const OVH = { url: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/chat/completions", model: "gpt-oss-20b" };
const LLM7 = { url: "https://api.llm7.io/v1/chat/completions", headers: { authorization: "Bearer unused" } };
const hostNext = new Map();

function hostOf(url) {
  const text = String(url);
  if (text.includes("kilo.ai")) return "kilo";
  if (text.includes("ovh.net")) return "ovh";
  if (text.includes("llm7.io")) return "llm7";
  return text;
}

function hostGap(url) {
  const host = hostOf(url);
  if (host === "ovh") return 30000;
  if (host === "kilo") return 18000;
  if (host === "llm7") return 7000;
  return 8000;
}

function hostDelay(url) {
  return Math.max(0, (hostNext.get(hostOf(url)) || 0) - Date.now());
}

async function completeFree(target, question, timeoutMs) {
  const delay = hostDelay(target.url);
  if (delay > 8000) return { status: 429, ok: false, limited: true, tiers: emptyTiers(), skipped: true };
  if (delay > 0) await pause(delay);
  hostNext.set(hostOf(target.url), Date.now() + hostGap(target.url));
  const result = await completeChat(target, question, timeoutMs);
  if (result.limited) hostNext.set(hostOf(target.url), Date.now() + hostGap(target.url));
  return result;
}

function freeTargets(kind) {
  if (kind === "fast") {
    return [
      { ...SOLAR, temperature: 0.2, maxTokens: 240 },
      { ...LLM7, model: "fast", temperature: 0.2, maxTokens: 240 },
      { ...OVH, temperature: 0.2, maxTokens: 240 },
    ];
  }
  return [
    { ...SOLAR, temperature: 0.2, maxTokens: 500 },
    { ...KILO, temperature: 0.2, maxTokens: 500 },
    { ...LLM7, model: "default", temperature: 0.2, maxTokens: 500 },
    { ...OVH, temperature: 0.2, maxTokens: 500 },
  ];
}

async function askOneFree(kind, question, timeoutMs, accept) {
  let limited = false;
  for (const target of freeTargets(kind)) {
    if (hostDelay(target.url) > 8000) {
      limited = true;
      continue;
    }
    let result;
    try {
      result = await completeFree(target, question, timeoutMs);
    } catch {
      continue;
    }
    if (result && result.ok && tierCount(result.tiers) > 0 && (!accept || accept(result.tiers))) return result;
    if (result && (result.limited || result.skipped)) limited = true;
  }
  return { status: limited ? 429 : 0, ok: false, limited, tiers: emptyTiers(), skipped: limited };
}

const STRATA = "http://127.0.0.1:8080";
let strataUp = null;
let strataChecked = 0;
let ollamaModels = null;
let ollamaChecked = 0;

async function strataReady() {
  const now = Date.now();
  if (strataUp !== null && now - strataChecked < 20000) return strataUp;
  strataChecked = now;
  try {
    const response = await fetch(STRATA + "/health", { signal: AbortSignal.timeout(400) });
    strataUp = response.ok;
  } catch {
    strataUp = false;
  }
  return strataUp;
}

async function ollamaModel(kind) {
  const now = Date.now();
  if (now - ollamaChecked > 20000) {
    ollamaChecked = now;
    ollamaModels = null;
    try {
      const response = await fetch("http://127.0.0.1:11434/api/tags", { signal: AbortSignal.timeout(400) });
      if (response.ok) {
        const data = await response.json();
        const models = ((data && data.models) || [])
          .map((model) => ({ name: model.name, size: model.size || 0 }))
          .filter((model) => model.name && !/embed|nomic|rerank/i.test(model.name));
        if (models.length) ollamaModels = models;
      }
    } catch {
      ollamaModels = null;
    }
  }
  if (!ollamaModels || !ollamaModels.length) return "";
  const sorted = [...ollamaModels].sort((a, b) => a.size - b.size);
  return (kind === "fast" ? sorted[0] : sorted[sorted.length - 1]).name;
}

async function askOllama(kind, question) {
  const model = await ollamaModel(kind);
  if (!model) return null;
  const result = await completeChat({
    url: "http://127.0.0.1:11434/v1/chat/completions",
    model,
    temperature: kind === "fast" ? 0.2 : 0.4,
    maxTokens: kind === "fast" ? 240 : 500,
  }, question, kind === "fast" ? 12000 : 20000);
  return { sent: true, tiers: result.ok ? result.tiers : emptyTiers(), source: "Ollama" };
}

async function askStrata(kind, question) {
  if (!(await strataReady())) return null;
  const result = await completeChat({
    url: STRATA + "/v1/chat/completions",
    model: "strata",
    reasoning: "none",
    temperature: kind === "fast" ? 0.2 : 0.4,
    maxTokens: kind === "fast" ? 240 : 500,
  }, question, kind === "fast" ? 12000 : 20000);
  return { sent: true, tiers: result.ok ? result.tiers : emptyTiers(), source: "Strata" };
}

async function askLocal(engine, kind, question) {
  if (engine === "strata") return askStrata(kind, question);
  return askOllama(kind, question);
}

async function askFast(prompt, topic, keys) {
  const question = fastQuestion(prompt, topic);
  const saved = await askSaved(keys, question, "fast");
  if (saved && saved.sent) {
    if (tiersReady(saved.tiers, ["plankton", "schooler"], 1)) return saved;
    throw new Error("Fast answers did not come back.");
  }
  const local = await askLocal(keys.local, "fast", question);
  if (local && local.sent) {
    if (tiersReady(local.tiers, ["plankton", "schooler"], 1)) return local;
    throw new Error("Fast answers did not come back.");
  }
  const result = await askOneFree("fast", question, 8000);
  if (result.ok && tiersReady(result.tiers, ["plankton", "schooler"], 1)) return { tiers: result.tiers, source: "Fast" };
  throw new Error(result.limited ? "Fast answers are rate limited." : "Fast answers did not come back.");
}

function tiersReady(tiers, ids, minimum) {
  return ids.reduce((sum, id) => sum + ((tiers && tiers[id] && tiers[id].length) || 0), 0) >= minimum;
}

function pause(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function rareTiers(tiers, avoid) {
  const skip = new Set((avoid || []).map((name) => norm(name)));
  const next = emptyTiers();
  for (const id of ["rare", "deepcut", "krillion"]) {
    for (const name of (tiers && tiers[id]) || []) {
      if (!skip.has(norm(name))) next[id].push(name);
    }
  }
  return next;
}

function savedModels(keys, kind) {
  const list = [];
  if (keys && keys.groq) {
    list.push({
      name: "Groq",
      url: "https://api.groq.com/openai/v1/chat/completions",
      key: keys.groq,
      models: kind === "fast" ? ["openai/gpt-oss-20b"] : ["openai/gpt-oss-120b"],
      rpm: 10,
      rpd: 100,
    });
  }
  if (keys && keys.openai) {
    list.push({
      name: "OpenAI",
      url: "https://api.openai.com/v1/chat/completions",
      key: keys.openai,
      models: kind === "fast" ? ["gpt-4.1-mini"] : ["gpt-4.1"],
      rpm: 0,
      rpd: 0,
    });
  }
  if (keys && keys.mistral) {
    list.push({
      name: "Mistral",
      url: "https://api.mistral.ai/v1/chat/completions",
      key: keys.mistral,
      models: ["mistral-small-latest"],
      rpm: 0,
      rpd: 0,
    });
  }
  return list;
}

async function askBearer(url, model, apiKey, question, timeoutMs, maxTokens) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + apiKey },
    body: JSON.stringify({
      model,
      temperature: 0.3,
      max_tokens: maxTokens,
      messages: [{ role: "user", content: question }],
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const raw = await response.text();
  if (!response.ok || chatLimited(response.status, raw)) {
    const error = new Error("returned " + response.status);
    error.status = response.status;
    error.limited = chatLimited(response.status, raw);
    error.retryMs = retryMsFrom(response, raw);
    throw error;
  }
  return { tiers: parseAiTiers(raw), holdMs: quotaHoldMs(response) };
}

async function askSaved(keys, question, kind, avoid) {
  await loadKeyState();
  let chosen = null;
  for (const provider of savedModels(keys, kind)) {
    const model = provider.models.find((item) => keyReady(provider.name, item, provider.key, provider.rpm, provider.rpd));
    if (!model) continue;
    chosen = { provider, model };
    break;
  }
  if (!chosen) return null;
  const { provider, model } = chosen;
  noteKeyUse(provider.name, model, provider.key);
  try {
    const result = await askBearer(provider.url, model, provider.key, question, 8000, kind === "fast" ? 400 : 800);
    if (result.holdMs) coolKey(provider.name, model, provider.key, result.holdMs);
    const picked = kind === "think" ? rareTiers(result.tiers, avoid) : result.tiers;
    return { sent: true, tiers: picked, source: provider.name };
  } catch (error) {
    holdKey(provider.name, provider.models, model, provider.key, error);
    return { sent: true, limited: !!(error && (error.limited || error.status === 429 || error.status === 402)), tiers: emptyTiers(), source: provider.name };
  }
}

async function completeChat(target, question, timeoutMs) {
  try {
    const response = await fetch(target.url, {
      method: "POST",
      headers: { "content-type": "application/json", ...(target.headers || {}) },
      body: JSON.stringify({
        model: target.model,
        temperature: target.temperature ?? 0.4,
        max_tokens: target.maxTokens ?? 500,
        ...(target.reasoning ? { reasoning_effort: target.reasoning } : {}),
        messages: [{ role: "user", content: question }],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const raw = await response.text();
    const limited = chatLimited(response.status, raw);
    return { status: response.status, ok: response.ok && !limited, limited, tiers: response.ok && !limited ? parseAiTiers(raw) : emptyTiers() };
  } catch {
    return { status: 0, ok: false, limited: false, tiers: emptyTiers() };
  }
}

async function askGeminiOnce(apiKey, question) {
  await loadKeyState();
  const model = GEMINI_MODELS.find((item) => keyReady("Gemini", item, apiKey, 10, 0));
  if (!model) return null;
  try {
    const posted = await geminiPost(apiKey, model, question, 700);
    if (posted.skipped) return null;
    return { sent: true, tiers: parseAiTiers(posted.raw) };
  } catch (error) {
    return { sent: true, limited: !!(error && (error.limited || error.status === 429)), tiers: emptyTiers() };
  }
}

async function askThink(prompt, topic, avoid, keys) {
  const question = thinkQuestion(prompt, topic, avoid);
  const finish = (tiers, source) => {
    const rare = rareTiers(tiers, avoid);
    if (tierCount(rare) > 0) return { tiers: rare, source };
    throw new Error("The deeper pass did not come back.");
  };
  if (keys.gemini) {
    const gemini = await askGeminiOnce(keys.gemini, question);
    if (gemini && gemini.sent) return finish(gemini.tiers, "Gemini");
  }
  const saved = await askSaved(keys, question, "think", avoid);
  if (saved && saved.sent) return finish(saved.tiers, saved.source);
  const local = await askLocal(keys.local, "think", question);
  if (local && local.sent) return finish(local.tiers, local.source);
  const result = await askOneFree("think", question, 8000);
  if (result.ok) return finish(result.tiers, "Thought");
  throw new Error(result.limited ? "Deeper answers are rate limited. Hit Refresh in a few seconds." : "The deeper pass did not come back.");
}

async function askGeminiQuestion(apiKey, question) {
  let last = "Gemini returned no answers.";
  let skipped = 0;
  for (const model of GEMINI_MODELS) {
    let posted;
    try {
      posted = await geminiPost(apiKey, model, question, 700);
    } catch (error) {
      last = error.message || last;
      if (error.status === 404 || error.status === 429 || error.limited) continue;
      throw error;
    }
    if (posted.skipped) {
      skipped += 1;
      continue;
    }
    const tiers = parseAiTiers(posted.raw);
    if (tierCount(tiers) >= 3) return tiers;
    last = "Gemini answered, but not enough names.";
  }
  if (skipped === GEMINI_MODELS.length) throw new Error("Gemini is rate limiting. Wait a moment and hit Scrape again.");
  throw new Error(last);
}

async function askWebAi(prompt, topic, notes, geminiKey) {
  if (geminiKey) {
    try {
      return { tiers: await askGemini(geminiKey, prompt, topic, notes), source: "Gemini" };
    } catch (error) {
      try {
        const tiers = await askKeyless(prompt, topic, notes);
        return { tiers, source: "Web AI", warning: "" };
      } catch {
        throw new Error("Answers are rate limited right now. Hit Refresh in a few seconds.");
      }
    }
  }
  const tiers = await askKeyless(prompt, topic, notes);
  return { tiers, source: "Web AI" };
}

function placeExplicit(tiers, explicit) {
  const placed = new Set();
  for (const id of MAHORA_TIERS) {
    tiers[id] = tiers[id].filter((name) => {
      const key = norm(name);
      const override = explicit.get(key);
      if (override && override !== id) return false;
      placed.add(key);
      return true;
    });
  }
  for (const [key, tier] of explicit) {
    if (placed.has(key) || !MAHORA_TIERS.includes(tier)) continue;
    const clean = goodName(explicit.display.get(key) || key);
    if (!clean) continue;
    tiers[tier].push(clean);
    placed.add(key);
  }
  return tiers;
}

async function wikiNames(topic) {
  const category = await categoryNames(topic);
  if (category.names.length >= 8) return category;
  const list = await listNames(topic);
  if (list.names.length >= 8) return list;
  return category.names.length ? category : list;
}

async function doScrape(prompt, geminiKey) {
  const topic = topicOf(prompt);
  if (!topic) return { ok: false, error: "No category on screen." };

  const krillPromise = bingSearch(topic + " krillion").catch(() => []);
  let aiResult;
  try {
    aiResult = { status: "fulfilled", value: await askWebAi(prompt, topic, "", geminiKey) };
  } catch (error) {
    aiResult = { status: "rejected", reason: error };
  }

  const notes = [];
  let tiers = aiResult.status === "fulfilled" ? aiResult.value.tiers : emptyTiers();
  const aiSource = aiResult.status === "fulfilled" ? aiResult.value.source : "";
  const aiWarning = aiResult.status === "fulfilled" ? aiResult.value.warning || "" : "";
  if (tierCount(tiers) >= 8 && aiSource) notes.push(aiSource);
  const krillHits = await Promise.race([
    krillPromise,
    new Promise((resolve) => setTimeout(() => resolve([]), tierCount(tiers) >= 8 ? 200 : 1500)),
  ]);
  if (krillHits.length) notes.push("web search");

  const explicit = new Map();
  explicit.display = new Map();
  for (const hit of krillHits) {
    for (const idea of ideasFromText(hit.cap + "\n" + hit.cite).explicit) {
      explicit.set(norm(idea.name), idea.tier);
      explicit.display.set(norm(idea.name), idea.name);
    }
  }

  tiers = placeExplicit(tiers, explicit);

  let wiki = { title: "", names: [] };
  let wikiError = "";
  const missing = MAHORA_TIERS.filter((id) => tiers[id].length < 3);
  if (missing.length && tierCount(tiers) < 8) {
    try {
      wiki = await wikiNames(topic);
    } catch (error) {
      wikiError = error.message || String(error);
    }
  }
  if (wiki.names && wiki.names.length && missing.length) {
    const known = new Set(MAHORA_TIERS.flatMap((id) => tiers[id].map(norm)));
    const fresh = sampleNames(wiki.names.filter((name) => !known.has(norm(name))));
    const counts = fresh.length ? await sitelinkCounts(fresh) : new Map();
    const ranked = [...fresh].sort((a, b) => (counts.get(norm(b)) || 0) - (counts.get(norm(a)) || 0));
    const buckets = ["plankton", "schooler", "rare", "deepcut", "krillion"];
    ranked.forEach((name, index) => {
      const tier = buckets[Math.min(buckets.length - 1, Math.floor((index / Math.max(ranked.length, 1)) * buckets.length))];
      if (!missing.includes(tier) && tiers[tier].length >= 3) return;
      if (tiers[tier].length >= 5) return;
      tiers[tier].push(name);
    });
    if (wiki.title) notes.push(wiki.title.replace(/^Category:/, ""));
  }

  const total = tierCount(tiers);
  if (!total) {
    const aiError = aiResult.status === "rejected" ? aiResult.reason?.message : "";
    return {
      ok: false,
      topic,
      error: aiError || wikiError || "Nothing came back. Hit Scrape again.",
    };
  }

  return {
    ok: true,
    topic,
    source: notes.filter(Boolean).join(" · ") || aiSource || "Web AI",
    warning: aiWarning,
    extra: topic + " krillion",
    tiers,
  };
}

function mergePacks(base, extra) {
  const tiers = emptyTiers();
  const seen = new Set();
  for (const id of MAHORA_TIERS) {
    const names = [...((base && base.tiers && base.tiers[id]) || []), ...((extra && extra.tiers && extra.tiers[id]) || [])];
    for (const name of names) {
      const key = norm(name);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      tiers[id].push(name);
    }
  }
  const source = [base && base.source, extra && extra.source].filter(Boolean).join(" · ");
  return {
    ok: tierCount(tiers) > 0,
    topic: (extra && extra.topic) || (base && base.topic) || "",
    source: source || "Web AI",
    warning: (extra && extra.warning) || (base && base.warning) || "",
    extra: (extra && extra.extra) || (base && base.extra) || "",
    partial: false,
    tiers,
  };
}

async function doFast(prompt, keys) {
  const topic = topicOf(prompt);
  if (!topic) return { ok: false, error: "No category on screen." };
  try {
    const fast = await askFast(prompt, topic, keys);
    return { ok: true, topic, source: fast.source || "Fast", partial: true, extra: topic + " krillion", tiers: fast.tiers };
  } catch (error) {
    return { ok: false, topic, error: error.message || String(error), partial: true, tiers: emptyTiers() };
  }
}

function keysOf(value) {
  if (value && typeof value === "object") {
    return {
      gemini: String(value.gemini || "").trim(),
      groq: String(value.groq || "").trim(),
      mistral: String(value.mistral || "").trim(),
      openai: String(value.openai || "").trim(),
      local: value.local === "strata" || value.local === "ollama" || value.local === "waves" ? value.local : "waves",
      engine: value.engine === "strata" || value.engine === "ollama" ? value.engine : "",
    };
  }
  return { gemini: String(value || "").trim(), groq: "", mistral: "", openai: "", local: "waves", engine: "" };
}

function ruleWords(fragment) {
  return String(fragment || "")
    .toLowerCase()
    .replace(/[“”"'`]/g, "")
    .replace(/[–—]/g, "-")
    .split(/\s*(?:,|\bor\b|\band\b)\s*/g)
    .map((word) => word.replace(/^[^a-z]+|[^a-z]+$/g, ""))
    .filter((word) => word && word !== "letter" && word !== "word");
}

function rulePiece(word) {
  if (word === "vowel" || word === "consonant") return { kind: word, value: word };
  if (word.length === 1) return { kind: "letter", value: word };
  return { kind: "fragment", value: word };
}

function promptRule(text) {
  const raw = String(text || "").toLowerCase().replace(/[“”"'`]/g, "").replace(/[–—]/g, "-");
  const both = raw.match(/start(?:s|ing)? and end(?:s|ing)? with (?:a |an )?(vowel|consonant)/);
  if (both) return { starts: [{ kind: both[1], value: both[1] }], ends: [{ kind: both[1], value: both[1] }], holds: [] };
  const start = raw.match(/(?:start(?:s|ing)?|begin(?:s|ning)?)\s+with(?:\s+the\s+(?:letter|word))?\s+([^.(]+)/);
  const end = raw.match(/end(?:s|ing)?\s+(?:with|in)(?:\s+(?:a|an|the))?(?:\s+(?:letter|word))?\s+([^.(]+)/);
  const hold = raw.match(/contain(?:s|ing)?(?:\s+the\s+(?:letter|word))?\s+([^.(]+)/);
  return {
    starts: start ? ruleWords(start[1]).map(rulePiece) : [],
    ends: end ? ruleWords(end[1]).map(rulePiece) : [],
    holds: hold ? ruleWords(hold[1]).map(rulePiece) : [],
  };
}

function pieceFits(name, piece, where) {
  const shown = norm(name);
  const key = shown.replace(/ /g, "");
  if (!key) return false;
  const letter = where === "start" ? key[0] : key[key.length - 1];
  if (piece.kind === "vowel") return "aeiou".includes(letter);
  if (piece.kind === "consonant") return letter && !"aeiou".includes(letter);
  if (piece.kind === "letter") return where === "hold" ? key.includes(piece.value) : letter === piece.value;
  if (where === "hold") return key.includes(piece.value) && key.length > piece.value.length;
  if (where === "start") return key.startsWith(piece.value);
  return key.endsWith(piece.value) && key.length > piece.value.length;
}

function fitsRule(name, rule) {
  if (!rule || (!rule.starts.length && !rule.ends.length && !rule.holds.length)) return true;
  if (rule.starts.length && !rule.starts.some((piece) => pieceFits(name, piece, "start"))) return false;
  if (rule.ends.length && !rule.ends.some((piece) => pieceFits(name, piece, "end"))) return false;
  if (rule.holds.length && !rule.holds.some((piece) => pieceFits(name, piece, "hold"))) return false;
  return true;
}

function constrainTiers(prompt, tiers) {
  const rule = promptRule(prompt);
  if (!rule.starts.length && !rule.ends.length && !rule.holds.length) return tiers || emptyTiers();
  const next = emptyTiers();
  const seen = new Set();
  for (const id of MAHORA_TIERS) {
    const list = tiers && tiers[id];
    for (const name of Array.isArray(list) ? list : []) {
      if (!fitsRule(name, rule)) continue;
      keepSheetName(next[id], seen, name);
    }
  }
  return next;
}

function ruleLine(rule) {
  const text = (pieces, side) => pieces.map((piece) => {
    if (piece.kind === "letter") return "the letter " + piece.value.toUpperCase();
    if (piece.kind === "fragment") return '"' + piece.value + '"';
    return "a " + piece.kind;
  }).join(" or ");
  return [
    rule.starts.length ? "Every answer must start with " + text(rule.starts) + "." : "",
    rule.ends.length ? "Every answer must end with " + text(rule.ends) + "." : "",
    rule.holds.length ? "Every answer must contain " + text(rule.holds) + "." : "",
  ].filter(Boolean);
}

function modelQuestion(prompt, topic) {
  return [
    "JSON only. Keys obvious, familiar, uncommon, specialist, obscure. Three real unique answers each, about 15 in total. No explanation.",
    "obvious = what almost everyone says first. familiar = still well known.",
    "uncommon = real but uncommon. specialist = specialist knowledge.",
    "obscure = real and very obscure. Never put a famous answer in obscure.",
    "Every answer must be a valid response to the prompt. Do not copy the key names.",
    ...ruleLine(promptRule(prompt)),
    "If a name in the prompt is misspelled, answer for the real person or thing.",
    "Category: " + topic + ". Prompt: " + prompt + ".",
  ]
    .filter(Boolean)
    .join(" ");
}

async function askQuick(prompt, topic, keys) {
  const question = fastQuestion(prompt, topic);
  const saved = await askSaved(keys, question, "fast");
  if (saved && saved.sent && !saved.limited && tiersReady(saved.tiers, ["plankton", "schooler"], 1)) return saved;
  if (saved && saved.sent && !saved.limited) return { tiers: saved.tiers || emptyTiers(), source: saved.source, missed: true };
  const result = await askOneFree("fast", question, 8000);
  if (result.ok && tiersReady(result.tiers, ["plankton", "schooler"], 1)) return { tiers: result.tiers, source: "Quick" };
  return { tiers: emptyTiers(), limited: !!(saved && saved.limited) || !!result.limited || !!result.skipped, missed: true };
}

async function askLong(prompt, topic, avoid, keys) {
  const question = thinkQuestion(prompt, topic, avoid);
  let limited = false;
  if (keys.gemini) {
    const gemini = await askGeminiOnce(keys.gemini, question);
    if (gemini && gemini.sent && !gemini.limited) {
      const rare = rareTiers(gemini.tiers, avoid);
      if (tierCount(rare) > 0) return { tiers: rare, source: "Gemini" };
      return { tiers: emptyTiers(), missed: true };
    }
    if (gemini && gemini.limited) limited = true;
  }
  const saved = await askSaved(keys, question, "think", avoid);
  if (saved && saved.sent && !saved.limited) {
    if (tierCount(saved.tiers) > 0) return saved;
    return { tiers: emptyTiers(), missed: true };
  }
  if (saved && saved.limited) limited = true;
  const result = await askOneFree("think", question, 8000);
  if (result.ok) {
    const rare = rareTiers(result.tiers, avoid);
    if (tierCount(rare) > 0) return { tiers: rare, source: "Long" };
  }
  return { tiers: emptyTiers(), limited: limited || !!result.limited || !!result.skipped, missed: true };
}

const SHEET_HISTORY = "https://raw.githubusercontent.com/StruggleYang/krillion-dataset/main/data/krillion_dives.json";
const SHEET_INDEX = "https://krilliongame.com/data/v2/search/prompts.json";
const SHEET_TIER = {
  plankton: "plankton",
  schooler: "schooler",
  rare: "rare",
  "deep cut": "deepcut",
  deepcut: "deepcut",
  krillion: "krillion",
  "one in a krillion": "krillion",
};
let sheetBank = null;
let sheetAt = 0;

function sheetKey(value) {
  return String(value || "")
    .normalize("NFKC")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.!?]+$/, "")
    .toLowerCase();
}

function sheetAllows(rule) {
  const letter = String(rule || "").match(/^contains the letter ([a-z])$/);
  if (letter) return (value) => value.toLowerCase().includes(letter[1]);
  const rules = {
    "is one word": (value) => /^\p{L}+$/u.test(value),
    "has exactly two words": (value) => /^\p{L}+ \p{L}+$/u.test(value),
    "has three or more words": (value) => /^\p{L}+(?: \p{L}+){2,}$/u.test(value),
    "starts with a consonant": (value) => /^[b-df-hj-np-tv-z]/i.test(value),
    "starts with a vowel": (value) => /^[aeiou]/i.test(value),
    "ends with a vowel": (value) => /[aeiou]$/i.test(value),
    "begins with a-m": (value) => /^[a-m]/i.test(value),
    "begins with n-z": (value) => /^[n-z]/i.test(value),
    "contains a number": (value) => /[0-9]/.test(value),
    "contains a space": (value) => value.includes(" "),
    "contains a hyphen": (value) => value.includes("-"),
    "has at least 8 characters": (value) => value.replace(/[^\p{L}\p{N}]/gu, "").length >= 8,
    "has at least 12 characters": (value) => value.replace(/[^\p{L}\p{N}]/gu, "").length >= 12,
    "has fewer than 8 characters": (value) => value.length < 8,
  };
  const text = String(rule || "").replace(/[–—]/g, "-");
  return rules[text] || null;
}

function sheetQuery(question) {
  const key = sheetKey(question);
  const match = key.match(/^(.+) \(answer ([^()]+)\)$/);
  if (!match) return { key, allows: null };
  const allows = sheetAllows(match[2]);
  if (!allows) return { key, allows: null };
  return { key: sheetKey(match[1]), allows };
}

function keepSheetName(list, seen, name) {
  const text = String(name || "").replace(/\s+/g, " ").trim();
  const key = norm(text);
  if (!key || text.length < 2 || text.length > 60 || seen.has(key)) return;
  seen.add(key);
  list.push(text);
}

function blankSheet() {
  const tiers = emptyTiers();
  tiers.seen = new Set();
  return tiers;
}

function addSheetPick(tiers, id, name) {
  if (!id || !tiers[id]) return;
  keepSheetName(tiers[id], tiers.seen, name);
}

function sheetRef(date, id, kind) {
  const tiers = blankSheet();
  return { date: date || "", id: id || "", kind: kind || "", tiers, full: null, miss: false };
}

function addSheetRow(ref, id, name) {
  addSheetPick(ref.tiers, id, name);
}

function rememberSheet(bank, key, ref) {
  if (!key) return;
  const previous = bank.get(key);
  if (!previous) {
    bank.set(key, ref);
    return;
  }
  if (!previous.date && ref.date) {
    previous.date = ref.date;
    previous.id = ref.id;
    previous.kind = ref.kind;
  }
  if (ref.text && !previous.text) previous.text = ref.text;
  for (const id of MAHORA_TIERS) {
    for (const name of ref.tiers[id] || []) addSheetPick(previous.tiers, id, name);
  }
}

function scoreTier(tier, score) {
  const named = sheetKey(tier);
  if (named === "too clever" || named === "tooclever") return "";
  const id = SHEET_TIER[named];
  if (id) return id;
  const value = Number(score);
  if (value === 15) return "";
  if (value >= 100) return "krillion";
  if (value >= 85) return "deepcut";
  if (value >= 60) return "rare";
  if (value >= 30) return "schooler";
  if (value >= 10) return "plankton";
  return "";
}

function capSheetNames(tiers) {
  const next = emptyTiers();
  const seen = new Set();
  for (const id of MAHORA_TIERS) {
    for (const name of acrossAlphabet((tiers && tiers[id]) || [], 12)) {
      keepSheetName(next[id], seen, name);
    }
  }
  return next;
}

function shuffleNames(list) {
  for (let index = list.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1));
    const held = list[index];
    list[index] = list[swap];
    list[swap] = held;
  }
  return list;
}

function bucketSelections(rows) {
  const clean = [];
  for (const row of rows || []) {
    if (!Array.isArray(row)) continue;
    const name = String(row[0] || "").replace(/\s+/g, " ").trim();
    const count = Number(row[1]);
    if (!name || name.length > 60 || !Number.isFinite(count) || count < 1) continue;
    clean.push({ name, count });
  }
  const byName = new Map(clean.map((item) => [norm(item.name), item]));
  const ordered = acrossAlphabet(clean.map((item) => item.name)).map((name) => byName.get(norm(name))).filter(Boolean);
  ordered.sort((a, b) => a.count - b.count);
  const tiers = emptyTiers();
  const seen = new Set();
  const bands = ["krillion", "deepcut", "rare", "schooler", "plankton"];
  const width = Math.max(1, Math.ceil(ordered.length / bands.length));
  bands.forEach((id, index) => {
    const slice = ordered.slice(index * width, (index + 1) * width);
    for (const name of acrossAlphabet(slice.map((item) => item.name), 12)) {
      keepSheetName(tiers[id], seen, name);
    }
  });
  return tiers;
}

function bucketScored(rows) {
  const tiers = emptyTiers();
  const seen = new Set();
  for (const row of rows || []) {
    const name = row && (row.answer || row[0]);
    const tier = row && (row.tier || row[1]);
    const score = row && (row.score || row[2]);
    const id = scoreTier(tier, score);
    if (!id) continue;
    keepSheetName(tiers[id], seen, name);
  }
  for (const id of MAHORA_TIERS) tiers[id] = acrossAlphabet(tiers[id], 12);
  return tiers;
}

async function readJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

async function expandSheet(ref) {
  if (!ref || !ref.date || !ref.id) return null;
  if (ref.kind === "selections") {
    const data = await readJson("https://krilliongame.com/data/player-selections-" + ref.date + ".json");
    const rows = data && data.date === ref.date ? data.prompts && data.prompts[ref.id] : null;
    if (!Array.isArray(rows)) return null;
    return bucketSelections(rows);
  }
  try {
    const manifest = await readJson("https://krilliongame.com/data/v2/" + ref.date + "/manifest.json");
    const prompt = (manifest && manifest.prompts || []).find((item) => item && item.id === ref.id);
    const chunks = prompt && prompt.chunks;
    if (Array.isArray(chunks) && chunks.length) {
      const rows = [];
      for (const chunk of chunks) {
        if (!chunk || !/^p\d+-[a-f0-9]{12}\.json$/.test(chunk.file || "")) continue;
        const data = await readJson("https://krilliongame.com/data/v2/" + ref.date + "/" + chunk.file);
        const full = Array.isArray(data) && data[0] && data[0].id === ref.id ? data[0].answers : null;
        if (Array.isArray(full)) rows.push(...full);
      }
      if (rows.length) return bucketScored(rows);
    }
  } catch {
    /* Older dives keep the full list in the answer page. */
  }
  const response = await fetch("https://krilliongame.com/krillion-answers/" + ref.date + "/", { signal: AbortSignal.timeout(20000) });
  if (!response.ok) return null;
  const text = await response.text();
  const match = text.match(/<script\b[^>]*\bid=["']krilling-practice-data["'][^>]*>([\s\S]*?)<\/script\s*>/i);
  if (!match) return null;
  const sheet = JSON.parse(match[1]);
  const wanted = sheetKey(ref.text || "");
  const prompt = (sheet && sheet.prompts || []).find((item) => item && (item.id === ref.id || (wanted && sheetKey(item.text) === wanted)));
  if (!prompt || !Array.isArray(prompt.answers)) return null;
  return bucketScored(prompt.answers);
}

async function loadSheets() {
  if (sheetBank && Date.now() - sheetAt < 12 * 60 * 60 * 1000) return sheetBank;
  const bank = new Map();
  try {
    const dives = await readJson(SHEET_INDEX);
    for (const dive of dives || []) {
      const date = dive && dive.date;
      const kind = dive && dive.kind || "";
      for (const prompt of (dive && dive.prompts) || []) {
        const key = sheetKey(prompt && prompt.text);
        if (!key || !prompt.id) continue;
        const ref = sheetRef(date, prompt.id, kind);
        ref.text = prompt.text || "";
        for (const row of prompt.sample || []) {
          if (!Array.isArray(row)) continue;
          const id = kind === "selections" ? "krillion" : scoreTier(row[1], row[2]);
          addSheetRow(ref, id, row[0]);
        }
        rememberSheet(bank, key, ref);
      }
    }
  } catch {
    /* The dataset can still name a category. */
  }
  try {
    const dives = await readJson(SHEET_HISTORY);
    for (const dive of dives || []) {
      for (const prompt of (dive && dive.prompts) || []) {
        const key = sheetKey(prompt && prompt.q);
        if (!key) continue;
        const ref = sheetRef("", "", "");
        for (const tier of prompt.tiers || []) {
          const id = SHEET_TIER[sheetKey(tier && tier.name)];
          for (const pick of (tier && tier.picks) || []) addSheetRow(ref, id, pick);
        }
        rememberSheet(bank, key, ref);
      }
    }
  } catch {
    /* An index already in memory is enough to open a sheet. */
  }
  if (bank.size) {
    sheetBank = bank;
    sheetAt = Date.now();
  }
  return sheetBank || bank;
}

function findSheet(bank, key) {
  if (bank.has(key)) return bank.get(key);
  const bare = String(key || "").replace(/\s*\([^)]*\)\s*$/, "").trim();
  if (bare && bank.has(bare)) return bank.get(bare);
  return null;
}

async function askSheets(prompt) {
  const bank = await loadSheets();
  if (!bank.size) throw new Error("The sheets did not load.");
  const query = sheetQuery(prompt);
  const found = findSheet(bank, query.key);
  if (!found) return null;
  if (!found.full && !found.miss) {
    try {
      const full = await expandSheet(found);
      if (full && MAHORA_TIERS.some((id) => full[id].length)) found.full = full;
      else found.miss = true;
    } catch {
      found.miss = true;
    }
  }
  const source = found.full || found.tiers;
  const tiers = emptyTiers();
  const seen = new Set();
  for (const id of MAHORA_TIERS) {
    for (const name of source[id] || []) {
      if (query.allows && !query.allows(name)) continue;
      keepSheetName(tiers[id], seen, name);
    }
    tiers[id] = acrossAlphabet(tiers[id]);
  }
  if (!MAHORA_TIERS.some((id) => tiers[id].length)) return null;
  return { tiers, source: "Sheets" };
}

function answerKey(value) {
  return sheetKey(value)
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, "");
}

function sheetIndex(tiers) {
  const known = new Map();
  for (const id of MAHORA_TIERS) {
    for (const name of (tiers && tiers[id]) || []) {
      const key = answerKey(name);
      if (key) known.set(key, { id, name });
      const tokens = sheetKey(name).split(/[^a-z0-9]+/).filter(Boolean);
      if (tokens.length >= 2 && tokens[0].length >= 5 && !known.has(tokens[0])) known.set(tokens[0], { id, name });
    }
  }
  return known;
}

async function crosscheckTiers(prompt, tiers) {
  const query = sheetQuery(prompt);
  const sheets = await askSheets(prompt);
  const known = sheets ? sheetIndex(sheets.tiers) : new Map();
  if (!known.size && !query.allows) return { tiers, checked: false };
  const rich = known.size >= 4;
  const next = emptyTiers();
  const seen = new Set();
  let kept = 0;
  for (const id of MAHORA_TIERS) {
    for (const name of (tiers && tiers[id]) || []) {
      if (query.allows && !query.allows(name)) continue;
      const hit = known.get(answerKey(name));
      if (hit) {
        keepSheetName(next[hit.id], seen, hit.name);
        kept += 1;
      } else if (!rich) {
        uniquePush(next[id], seen, name);
        kept += 1;
      }
    }
  }
  if (known.size && kept < 1) return { tiers: sheets.tiers, checked: true, replaced: true };
  if (tierCount(next) < 1) return { tiers: emptyTiers(), checked: true };
  return { tiers: next, checked: true, replaced: false };
}

async function withSheetCheck(prompt, pack) {
  if (!pack || !pack.ok) return pack;
  try {
    const check = await crosscheckTiers(prompt, pack.tiers);
    if (!check.checked) return pack;
    if (tierCount(check.tiers) < 1) {
      return { ...pack, ok: false, checked: true, tiers: emptyTiers(), error: "No answers matched the sheets." };
    }
    return {
      ...pack,
      checked: true,
      partial: check.replaced ? false : pack.partial,
      source: check.replaced ? "Sheets" : [pack.source, "Sheets"].filter(Boolean).join(" · "),
      tiers: check.tiers,
    };
  } catch {
    return pack;
  }
}

async function doQuick(prompt, keys) {
  const topic = topicOf(prompt);
  if (!topic) return { ok: false, error: "No category on screen." };
  const quick = await askQuick(prompt, topic, keys);
  const ready = tiersReady(quick.tiers, ["plankton", "schooler"], 1);
  if (!ready) {
    return { ok: false, topic, limited: !!quick.limited, partial: true, tiers: emptyTiers(), error: quick.limited ? "Quick answers are used up." : "No quick answers." };
  }
  return withSheetCheck(prompt, { ok: true, topic, source: quick.source || "Quick", partial: true, extra: topic + " krillion", tiers: quick.tiers });
}

async function doLong(prompt, keys, avoid) {
  const topic = topicOf(prompt);
  if (!topic) return { ok: false, error: "No category on screen." };
  const long = await askLong(prompt, topic, avoid, keys);
  if (long.missed || tierCount(long.tiers || emptyTiers()) < 1) {
    return { ok: false, topic, limited: !!long.limited, tiers: emptyTiers(), error: long.limited ? "Long answers are used up." : "No long answers." };
  }
  return withSheetCheck(prompt, { ok: true, topic, source: long.source || "Long", limited: !!long.limited, partial: false, extra: topic + " krillion", tiers: long.tiers });
}

async function doSheets(prompt) {
  const topic = topicOf(prompt);
  if (!topic) return { ok: false, error: "No category on screen." };
  try {
    const sheets = await askSheets(prompt);
    if (!sheets) return { ok: false, topic, error: "No sheet matched this category.", tiers: emptyTiers() };
    return { ok: true, topic, source: "Sheets", partial: false, extra: topic + " krillion", tiers: sheets.tiers };
  } catch (error) {
    return { ok: false, topic, error: error.message || "The sheets did not load.", tiers: emptyTiers() };
  }
}

async function doPrivate(prompt, keys) {
  const topic = topicOf(prompt);
  if (!topic) return { ok: false, error: "No category on screen." };
  const question = modelQuestion(prompt, topic);
  const ready = (result) => {
    if (!result || !result.sent) return null;
    return tierCount(constrainTiers(prompt, result.tiers)) > 0 ? constrainTiers(prompt, result.tiers) : null;
  };
  if (keys.gemini) {
    const gemini = await askGeminiOnce(keys.gemini, question);
    const picked = ready(gemini);
    if (picked) return { ok: true, topic, source: "Gemini", partial: false, extra: topic + " krillion", tiers: picked };
  }
  const saved = await askSaved(keys, question, "all");
  const savedTiers = ready(saved);
  if (savedTiers) return { ok: true, topic, source: saved.source || "Saved key", partial: false, extra: topic + " krillion", tiers: savedTiers };
  if (keys.engine) {
    try {
      const local = await askLocal(keys.engine, "ai", question);
      const picked = local && local.sent ? ready(local) : null;
      if (picked) return { ok: true, topic, source: local.source, partial: false, extra: topic + " krillion", tiers: picked };
    } catch {
      /* A saved model can fail. The open model is next. */
    }
  }
  return { ok: false, topic, error: "No saved model answered.", tiers: emptyTiers() };
}

async function doFree(prompt) {
  const topic = topicOf(prompt);
  if (!topic) return { ok: false, error: "No category on screen." };
  const result = await askOneFree("think", modelQuestion(prompt, topic), 12000, (tiers) => tierCount(constrainTiers(prompt, tiers)) > 0);
  if (!result.ok || tierCount(result.tiers) < 1) {
    return { ok: false, topic, error: result.limited ? "Open models are cooling down." : "No open model answered.", tiers: emptyTiers() };
  }
  return { ok: true, topic, source: "Open model", partial: false, extra: topic + " krillion", tiers: constrainTiers(prompt, result.tiers) };
}

async function doModel(prompt, keys) {
  const topic = topicOf(prompt);
  if (!topic) return { ok: false, error: "No category on screen." };
  try {
    const local = await askLocal(keys.local, "ai", modelQuestion(prompt, topic));
    if (!local || !local.sent || tierCount(local.tiers) < 1) {
      return { ok: false, topic, error: (keys.local === "strata" ? "Strata" : "Ollama") + " did not answer.", tiers: emptyTiers() };
    }
    return withSheetCheck(prompt, { ok: true, topic, source: local.source, partial: false, extra: topic + " krillion", tiers: local.tiers });
  } catch (error) {
    return { ok: false, topic, error: error.message || "The model did not answer.", tiers: emptyTiers() };
  }
}

async function doThink(prompt, keys, avoid) {
  const topic = topicOf(prompt);
  if (!topic) return { ok: false, error: "No category on screen." };
  try {
    const thought = await askThink(prompt, topic, avoid, keys);
    return { ok: true, topic, source: thought.source || "Thought", partial: false, extra: topic + " krillion", tiers: thought.tiers };
  } catch (error) {
    return { ok: false, topic, error: error.message || String(error), tiers: emptyTiers() };
  }
}

async function scrapePrompt(prompt, force, geminiKey, phase, avoid) {
  const keys = keysOf(geminiKey);
  const stamp = [
    keys.gemini ? "g" + keys.gemini.slice(-4) : "",
    keys.groq ? "q" + keys.groq.slice(-4) : "",
    keys.mistral ? "m" + keys.mistral.slice(-4) : "",
    keys.openai ? "o" + keys.openai.slice(-4) : "",
    keys.local || "ollama",
  ].join("") || "nokey";
  const base = norm(prompt) + "|" + stamp;
  const key = base + "|" + (phase || "all");
  if (!norm(prompt)) return { ok: false, error: "No category on screen." };
  if (force) {
    cache.delete(base + "|fast");
    cache.delete(base + "|full");
  }
  if (!force && (phase === "fast" || !phase || phase === "all") && cache.has(base + "|full")) return cache.get(base + "|full");
  if (!force && phase === "fast" && cache.has(base + "|fast")) return cache.get(base + "|fast");
  if (inflight.has(key)) return inflight.get(key);
  const job = (async () => {
    if (phase === "quick") return doQuick(prompt, keys);
    if (phase === "long") return doLong(prompt, keys, avoid);
    if (phase === "sheets") return doSheets(prompt);
    if (phase === "private") return doPrivate(prompt, keys);
    if (phase === "free") return doFree(prompt);
    if (phase === "ai") return doModel(prompt, keys);
    if (phase === "think") return doThink(prompt, keys, avoid);
    if (phase === "fast") {
      const pack = await doFast(prompt, keys);
      if (pack.ok) cache.set(base + "|fast", pack);
      return pack;
    }
    const fast = await doFast(prompt, keys);
    const thought = await doThink(prompt, keys, MAHORA_TIERS.flatMap((id) => (fast.tiers && fast.tiers[id]) || []));
    const merged = mergePacks(fast.ok ? fast : null, thought.ok ? thought : null);
    if (!merged.ok) return thought.ok ? thought : fast;
    cache.set(base + "|full", merged);
    return merged;
  })()
    .then((pack) => {
      inflight.delete(key);
      return pack;
    })
    .catch((error) => {
      inflight.delete(key);
      return { ok: false, error: String(error && error.message || error) };
    });
  inflight.set(key, job);
  return job;
}

if (typeof process !== "undefined" && process.argv && process.argv[1] && process.argv[1].endsWith("scrape.js")) {
  scrapePrompt(process.argv.slice(2).join(" ") || "Name a country in Africa", false, {
    gemini: process.env.GEMINI_API_KEY || "",
    groq: process.env.GROQ_API_KEY || "",
    mistral: process.env.MISTRAL_API_KEY || "",
    openai: process.env.OPENAI_API_KEY || "",
  }).then((pack) => {
    console.log(JSON.stringify({ ok: pack.ok, topic: pack.topic, source: pack.source, extra: pack.extra, warning: pack.warning, error: pack.error }, null, 2));
    if (!pack.tiers) return;
    for (const tier of MAHORA_TIERS) console.log(tier + ":", pack.tiers[tier].slice(0, 8).join(", "));
  });
}
