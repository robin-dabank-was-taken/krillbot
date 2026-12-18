const TIERS = [
  { id: "plankton", label: "Plankton", color: "#8fa3c4" },
  { id: "schooler", label: "Schooler", color: "#4de3ff" },
  { id: "rare", label: "Rare", color: "#ff5252" },
  { id: "deepcut", label: "Deep Cut", color: "#9d7bff" },
  { id: "krillion", label: "Krillion", color: "#ffd166" },
];

const LIBRARY_CATEGORIES = 1600;
const LIBRARY_PER_TIER = 40;
const TIER_RESERVE = { plankton: 5, schooler: 6, rare: 4, deepcut: 0, krillion: 0 };

function norm(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function asTyped(text) {
  return String(text || "").replace(/[A-Za-z]+(?:'[A-Za-z]+)?/g, (word) => {
    const core = word.replace(/'/g, "");
    if (core === "I") return "I";
    if (core === core.toUpperCase()) return word.toLowerCase();
    if (/[A-Z]/.test(core.slice(1))) return word;
    return word.toLowerCase();
  });
}

const SHORTCUTS = {
  "united states": "US",
  "the united states": "US",
  "united states of america": "US",
  "united kingdom": "UK",
  "great britain": "UK",
  "united arab emirates": "UAE",
  "new zealand": "NZ",
  "papua new guinea": "PNG",
  "dominican republic": "DR",
  "central african republic": "CAR",
  "democratic republic of the congo": "DRC",
  "european union": "EU",
  "united nations": "UN",
  "world health organization": "WHO",
  "north atlantic treaty organization": "NATO",
  "federal bureau of investigation": "FBI",
  "central intelligence agency": "CIA",
  "national aeronautics and space administration": "NASA",
  "artificial intelligence": "AI",
  "los angeles": "LA",
  "san francisco": "SF",
  "new york city": "NYC",
  "washington dc": "DC",
  "district of columbia": "DC",
  "alabama": "AL",
  "alaska": "AK",
  "arizona": "AZ",
  "arkansas": "AR",
  "california": "CA",
  "colorado": "CO",
  "connecticut": "CT",
  "delaware": "DE",
  "florida": "FL",
  "georgia": "GA",
  "hawaii": "HI",
  "idaho": "ID",
  "illinois": "IL",
  "indiana": "IN",
  "iowa": "IA",
  "kansas": "KS",
  "kentucky": "KY",
  "louisiana": "LA",
  "maine": "ME",
  "maryland": "MD",
  "massachusetts": "MA",
  "michigan": "MI",
  "minnesota": "MN",
  "mississippi": "MS",
  "missouri": "MO",
  "montana": "MT",
  "nebraska": "NE",
  "nevada": "NV",
  "new hampshire": "NH",
  "new jersey": "NJ",
  "new mexico": "NM",
  "new york": "NY",
  "north carolina": "NC",
  "north dakota": "ND",
  "ohio": "OH",
  "oklahoma": "OK",
  "oregon": "OR",
  "pennsylvania": "PA",
  "rhode island": "RI",
  "south carolina": "SC",
  "south dakota": "SD",
  "tennessee": "TN",
  "texas": "TX",
  "utah": "UT",
  "vermont": "VT",
  "virginia": "VA",
  "washington": "WA",
  "west virginia": "WV",
  "wisconsin": "WI",
  "wyoming": "WY",
};

function initials(answer) {
  if (!/\b(agency|bureau|commission|board|administration|office|institute|service|authority|force|guard)\b/i.test(answer)) return "";
  const skip = new Set("a an the of and for in on to de".split(" "));
  const letters = norm(answer).split(" ").filter((word) => word && !skip.has(word)).map((word) => word[0]);
  if (letters.length < 2) return "";
  const short = letters.join("");
  if (short.length >= norm(answer).replace(/ /g, "").length) return "";
  return short;
}

function shortcutOf(answer) {
  return SHORTCUTS[norm(answer)] || initials(answer);
}

function libraryName(answer) {
  const clean = String(answer || "").replace(/\s+/g, " ").trim();
  if (clean.length < 2) return "";
  if (clean.length <= 25) return clean;
  const short = shortcutOf(clean);
  if (!short) return "";
  const typed = asTyped(short).replace(/\s+/g, " ").trim();
  if (typed.length < 2 || typed.length > 25) return "";
  return typed;
}

function evictCheapest(entry) {
  const victim = TIERS.map((tier) => tier.id).find((id) => (entry.tiers[id] || []).length > (TIER_RESERVE[id] || 0));
  if (victim) entry.tiers[victim].shift();
}

function makeRoom(entry, tierId) {
  const list = entry.tiers[tierId] || [];
  if (list.length > LIBRARY_PER_TIER) evictCheapest(entry);
}

function acrossAlphabet(list, max) {
  const clean = [];
  const seen = new Set();
  for (const item of list || []) {
    const name = String(item || "").replace(/\s+/g, " ").trim();
    const key = norm(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    clean.push(name);
  }
  const sorted = clean.slice().sort((a, b) => a.localeCompare(b));
  const limit = Number(max);
  const chosen = [];
  if (limit > 0 && sorted.length > limit) {
    const step = sorted.length / limit;
    for (let index = 0; index < limit; index += 1) chosen.push(sorted[Math.floor(index * step)]);
  } else {
    chosen.push(...sorted);
  }
  for (let index = chosen.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1));
    const held = chosen[index];
    chosen[index] = chosen[swap];
    chosen[swap] = held;
  }
  return chosen;
}

function looksAlphabetical(list) {
  if (!Array.isArray(list) || list.length < 4) return false;
  const sorted = list.slice().sort((a, b) => String(a).localeCompare(String(b)));
  const same = (other) => list.every((name, index) => norm(name) === norm(other[index]));
  return same(sorted) || same(sorted.slice().reverse());
}

function libraryMatches(entry, query) {
  const needle = norm(query);
  if (!needle) return true;
  if (norm(entry && entry.prompt).includes(needle)) return true;
  if (!entry || !entry.tiers) return false;
  return TIERS.some((tier) => (entry.tiers[tier.id] || []).some((name) => norm(name).includes(needle)));
}

function spreadEntry(entry) {
  if (!entry || !entry.tiers) return false;
  let changed = false;
  for (const tier of TIERS) {
    const list = entry.tiers[tier.id];
    if (!looksAlphabetical(list)) continue;
    entry.tiers[tier.id] = acrossAlphabet(list);
    changed = true;
  }
  return changed;
}

function settleEntry(entry) {
  const order = ["krillion", "deepcut", "rare", "schooler", "plankton"];
  for (const id of order) {
    let extra = (entry.tiers[id] || []).length - LIBRARY_PER_TIER;
    while (extra > 0) {
      evictCheapest(entry);
      extra -= 1;
    }
  }
}
