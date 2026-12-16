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
    .replace(/\b(?:start(?:ing)?|begin(?:ning)?|end(?:s|ing)?)\s+with(?:\s+the\s+letter)?\s+[a-z]\b/gi, " ")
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
    const members = await wiki({
      action: "query",
      list: "categorymembers",
      cmtitle: hit.title,
      cmlimit: "80",
      cmtype: "page",
    });
    const names = [];
    const seen = new Set();
    for (const member of (members.query && members.query.categorymembers) || []) {
      uniquePush(names, seen, member.title.replace(/_/g, " "));
    }
    if (names.length >= 8) return { title: hit.title, names };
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
  const max = 60;
  if (list.length <= max) return list;
  const out = [];
  const step = list.length / max;
  for (let index = 0; index < max; index++) out.push(list[Math.floor(index * step)]);
  return out;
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
  rest.sort((a, b) => (counts.get(norm(b)) || 0) - (counts.get(norm(a)) || 0));
  const cuts = [0.12, 0.28, 0.55, 0.8, 1];
  const labels = MAHORA_TIERS;
  rest.forEach((name, index) => {
    const position = rest.length <= 1 ? 0.5 : index / (rest.length - 1);
    let bucket = cuts.findIndex((cut) => position <= cut);
    if (bucket < 0) bucket = labels.length - 1;
    tiers[labels[bucket]].push(name);
  });
  return { tiers, placed };
}

function aiText(raw) {
  const text = String(raw || "").trim();
  try {
    const data = JSON.parse(text);
    const message = data.choices && data.choices[0] && data.choices[0].message;
    const content = (message && (message.content || message.reasoning)) || data.output_text || data.text || "";
    if (content) return String(content);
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
  for (const id of MAHORA_TIERS) {
    const list = Array.isArray(data[id]) ? data[id] : [];
    for (const item of list) {
      const name = goodName(item);
      const key = norm(name);
      if (!name || seen.has(key)) continue;
      seen.add(key);
      tiers[id].push(name);
    }
  }
  return tiers;
}

function tierCount(tiers) {
  return MAHORA_TIERS.reduce((sum, id) => sum + tiers[id].length, 0);
}

function relevantSnippet(text, topic) {
  const words = norm(topic).split(" ").filter((word) => word.length > 3 && !STOP.has(word));
  if (!words.length) return true;
  const hay = norm(text);
  return words.some((word) => hay.includes(word.length > 5 ? word.slice(0, 5) : word));
}

function aiQuestion(prompt, topic, notes) {
  return [
    "JSON only. Keys plankton, schooler, rare, deepcut, krillion. Five real unique answers each.",
    "plankton = what almost everyone says first. schooler = still familiar.",
    "rare = real but uncommon. deepcut = specialist knowledge.",
    "krillion = real and very obscure. Never put a famous answer in a high tier. No placeholders.",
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

async function askGemini(apiKey, prompt, topic, notes) {
  const question = aiQuestion(prompt, topic, notes);
  const models = ["gemini-flash-latest", "gemini-2.5-flash"];
  let last = "Gemini returned no answers.";
  for (const model of models) {
    const response = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent",
      {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: question }] }],
          generationConfig: { temperature: 0.4, maxOutputTokens: 800, responseMimeType: "application/json" },
        }),
        signal: AbortSignal.timeout(12000),
      }
    );
    const raw = await response.text();
    if (!response.ok) {
      last = geminiError(response.status, raw);
      if (response.status === 404 || /not found|is not supported/i.test(raw)) continue;
      throw new Error(last);
    }
    let text = "";
    try {
      const data = JSON.parse(raw);
      const parts = data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts;
      text = Array.isArray(parts) ? parts.map((part) => part.text || "").join("\n") : "";
    } catch {
      text = raw;
    }
    const tiers = parseAiTiers(text);
    if (tierCount(tiers) >= 8) return tiers;
    last = "Gemini answered, but not enough names.";
  }
  throw new Error(last);
}

const KEYLESS = [
  { url: "https://api.kilo.ai/api/gateway/v1/chat/completions", model: "kilo-auto/free", reasoning: "none" },
  { url: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/chat/completions", model: "gpt-oss-20b" },
];

async function askKeyless(prompt, topic, notes) {
  const question = aiQuestion(prompt, topic, notes);
  let last = "Web AI returned nothing.";
  for (const target of KEYLESS) {
    const response = await fetch(target.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: target.model,
        temperature: 0.3,
        max_tokens: 900,
        ...(target.reasoning ? { reasoning_effort: target.reasoning } : {}),
        messages: [{ role: "user", content: question }],
      }),
      signal: AbortSignal.timeout(12000),
    });
    const raw = await response.text();
    if (!response.ok) {
      last = "Web AI returned " + response.status + ".";
      continue;
    }
    const tiers = parseAiTiers(raw);
    if (tierCount(tiers) >= 8) return tiers;
    last = "Web AI answered, but not enough names.";
  }
  throw new Error(last);
}

async function askWebAi(prompt, topic, notes, geminiKey) {
  if (geminiKey) {
    try {
      return { tiers: await askGemini(geminiKey, prompt, topic, notes), source: "Gemini" };
    } catch (error) {
      try {
        const tiers = await askKeyless(prompt, topic, notes);
        return { tiers, source: "Web AI", warning: error.message };
      } catch {
        throw error;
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

async function scrapePrompt(prompt, force, geminiKey) {
  const stamp = geminiKey ? "g" + String(geminiKey).slice(-4) : "nokey";
  const key = norm(prompt) + "|" + stamp;
  if (!norm(prompt)) return { ok: false, error: "No category on screen." };
  if (force) cache.delete(key);
  if (cache.has(key)) return cache.get(key);
  if (inflight.has(key)) return inflight.get(key);
  const job = doScrape(prompt, String(geminiKey || "").trim())
    .then((pack) => {
      if (pack && pack.ok) cache.set(key, pack);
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
  scrapePrompt(process.argv.slice(2).join(" ") || "Name a country in Africa", false, process.env.GEMINI_API_KEY || "").then((pack) => {
    console.log(JSON.stringify({ ok: pack.ok, topic: pack.topic, source: pack.source, extra: pack.extra, warning: pack.warning, error: pack.error }, null, 2));
    if (!pack.tiers) return;
    for (const tier of MAHORA_TIERS) console.log(tier + ":", pack.tiers[tier].slice(0, 8).join(", "));
  });
}
