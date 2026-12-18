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
