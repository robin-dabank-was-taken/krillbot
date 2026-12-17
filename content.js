const TIERS = [
  { id: "plankton", label: "Plankton", color: "#8fa3c4" },
  { id: "schooler", label: "Schooler", color: "#4de3ff" },
  { id: "rare", label: "Rare", color: "#ff5252" },
  { id: "deepcut", label: "Deep Cut", color: "#9d7bff" },
  { id: "krillion", label: "Krillion", color: "#ffd166" },
];

const state = {
  open: true,
  mode: "base",
  tier: "schooler",
  eachTurn: false,
  stream: false,
  prompt: "",
  pack: null,
  status: "Waiting for a category.",
  page: 0,
  burned: new Set(),
  said: new Set(),
  wrong: new Set(),
  busy: false,
  typing: "",
  scrapeFor: "",
  geminiKey: "",
  groqKey: "",
  mistralKey: "",
  openaiKey: "",
  local: "waves",
  after: "again",
  advanced: false,
  localUp: { ollama: false, strata: false },
  library: [],
};

let root;
let shadow;
let typingAbort = 0;
let tickTimer = 0;
let localTimer = 0;
let saidObserver = null;
let afterSeen = false;

function extensionAlive() {
  try {
    return Boolean(chrome.runtime && chrome.runtime.id);
  } catch {
    return false;
  }
}

function stopExtension() {
  if (tickTimer) clearInterval(tickTimer);
  if (localTimer) clearInterval(localTimer);
  tickTimer = 0;
  localTimer = 0;
  if (saidObserver) saidObserver.disconnect();
}

function norm(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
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

function constraintsOf(prompt) {
  const text = String(prompt || "").toLowerCase().replace(/[“”"'`]/g, "").replace(/[–—]/g, "-");
  const letters = text.match(/(\d+)\s*[- ]\s*letters?/);
  const both = text.match(/start(?:s|ing)? and end(?:s|ing)? with (?:a |an )?(vowel|consonant)/);
  const start = both ? null : text.match(/(?:start(?:s|ing)?|begin(?:s|ning)?)\s+with(?:\s+the\s+(?:letter|word))?\s+([^.(]+)/);
  const end = both ? null : text.match(/end(?:s|ing)?\s+(?:with|in)(?:\s+(?:a|an|the))?(?:\s+(?:letter|word))?\s+([^.(]+)/);
  const hold = text.match(/contain(?:s|ing)?(?:\s+the\s+(?:letter|word))?\s+([^.(]+)/);
  return {
    starts: both ? [{ kind: both[1], value: both[1] }] : start ? ruleWords(start[1]).map(rulePiece) : [],
    ends: both ? [{ kind: both[1], value: both[1] }] : end ? ruleWords(end[1]).map(rulePiece) : [],
    holds: hold ? ruleWords(hold[1]).map(rulePiece) : [],
    letters: letters ? Number(letters[1]) : 0,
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

function fits(answer, prompt) {
  const rules = constraintsOf(prompt);
  const key = norm(answer).replace(/ /g, "");
  if (!key) return false;
  if (rules.starts.length && !rules.starts.some((piece) => pieceFits(answer, piece, "start"))) return false;
  if (rules.ends.length && !rules.ends.some((piece) => pieceFits(answer, piece, "end"))) return false;
  if (rules.holds.length && !rules.holds.some((piece) => pieceFits(answer, piece, "hold"))) return false;
  if (rules.letters && key.length !== rules.letters) return false;
  return answer.length <= 60;
}

function onParty() {
  return location.pathname === "/party" || location.pathname.startsWith("/party/");
}

function currentPrompt() {
  const cards = [...document.querySelectorAll(".ds-card")];
  const live = cards.find(
    (card) =>
      !card.classList.contains("gone") &&
      !card.classList.contains("cleared") &&
      card.getClientRects().length
  );
  return live?.querySelector(".prompt")?.textContent?.replace(/\s+/g, " ").trim() || "";
}

function answerInput() {
  const input = document.querySelector('input[aria-label="Your answer"]');
  if (!input || input.disabled || !input.getClientRects().length) return null;
  return input;
}

function usedNow() {
  const used = new Set(state.burned);
  document.querySelectorAll(".pf-say").forEach((node) => {
    if (node.classList.contains("caret")) return;
    const text = node.textContent.trim();
    if (text) used.add(norm(text));
  });
  return used;
}

function available(tierId) {
  const list = (state.pack && state.pack.tiers && state.pack.tiers[tierId]) || [];
  return list.filter((answer) => !alreadySaid(answer) && fits(answer, state.prompt));
}

function isWrongBubble(node) {
  if (node.classList.contains("bad") || node.classList.contains("ds-reject") || node.classList.contains("ds-reject-shake")) return true;
  const decoration = getComputedStyle(node).textDecorationLine || "";
  return decoration.includes("line-through");
}

function tierInPack(key) {
  if (!state.pack?.tiers) return "";
  for (const tier of TIERS) {
    if ((state.pack.tiers[tier.id] || []).some((name) => norm(name) === key)) return tier.id;
  }
  return "";
}

function dropSuggestions(key) {
  if (!state.pack?.tiers) return;
  for (const tier of TIERS) {
    state.pack.tiers[tier.id] = (state.pack.tiers[tier.id] || []).filter((name) => norm(name) !== key);
  }
  state.baseSig = state.ascSig = "";
}

function forgetLibrary(prompt, key) {
  const entry = findLibrary(prompt);
  if (!entry?.tiers) return;
  let changed = false;
  for (const tier of TIERS) {
    const list = entry.tiers[tier.id] || [];
    const next = list.filter((name) => norm(name) !== key);
    if (next.length !== list.length) {
      entry.tiers[tier.id] = next;
      changed = true;
    }
  }
  if (changed) saveLibrary();
}

function wipeInput(key) {
  const input = answerInput();
  if (!input || norm(input.value) !== key) return;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  let current = input.value;
  while (current.length) {
    current = current.slice(0, -1);
    setter.call(input, current);
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
  }
}

function noteSaid() {
  const own = norm(answerInput()?.value || "");
  let changed = false;
  document.querySelectorAll(".pf-say").forEach((node) => {
    const text = node.textContent.replace(/\s+/g, " ").trim();
    const key = norm(text);
    if (!key) return;
    if (isWrongBubble(node)) {
      if (state.wrong.has(key)) return;
      state.wrong.add(key);
      state.said.add(key);
      forgetLibrary(state.prompt, key);
      dropSuggestions(key);
      wipeInput(key);
      changed = true;
      return;
    }
    if (node.classList.contains("caret") && own && key === own) return;
    if (node.classList.contains("caret") && !tierInPack(key)) return;
    if (state.wrong.has(key) || state.said.has(key)) return;
    const heard = (node.style.getPropertyValue("--cc") || "").match(/--tier-([a-z]+)/i);
    if (heard && heard[1].toLowerCase() === "tooclever") {
      state.said.add(key);
      dropSuggestions(key);
      changed = true;
      return;
    }
    const tier = tierFromBubble(node) || tierInPack(key) || "schooler";
    state.said.add(key);
    dropSuggestions(key);
    if (state.prompt && rememberHeard(state.prompt, text, tier)) changed = true;
    else changed = true;
  });
  return changed;
}

function alreadySaid(answer) {
  return state.said.has(norm(answer)) || state.burned.has(norm(answer));
}

function tierNames(id) {
  const list = state.pack && state.pack.tiers && state.pack.tiers[id];
  return Array.isArray(list) ? list : [];
}

function playable(tierId) {
  return tierNames(tierId).filter((answer) => !alreadySaid(answer) && fits(answer, state.prompt));
}

const BASE_LADDER = ["plankton", "schooler", "rare", "deepcut", "krillion"];

function scatterBase() {
  const pools = BASE_LADDER.map((id) => playable(id).map((answer) => ({ answer, tier: id })));
  const list = [];
  let level = pools.findIndex((pool) => pool.length);
  while (level >= 0 && level < pools.length) {
    const current = pools[level];
    const above = pools[level + 1] || [];
    if (!current.length) {
      level += 1;
      continue;
    }
    const keep = 2 + Math.floor(Math.random() * 2);
    for (let step = 0; step < keep && current.length; step += 1) list.push(current.shift());
    if (above.length && current.length && Math.random() < 0.7) list.push(above.shift());
    if (!current.length) level += 1;
  }
  for (const pool of pools) while (pool.length) list.push(pool.shift());
  return list;
}

function baseList() {
  const stamp = state.prompt + "|" + BASE_LADDER.map((id) => tierNames(id).join("\u0001")).join("|");
  if (state.baseSig !== stamp || !state.baseOrder) {
    state.baseSig = stamp;
    state.baseOrder = scatterBase();
  }
  return state.baseOrder.filter((item) => !alreadySaid(item.answer) && fits(item.answer, state.prompt));
}

function byLength(list) {
  return list.slice().sort((a, b) => a.length - b.length || a.localeCompare(b));
}

function mixAscendant() {
  let pools = BASE_LADDER.map((id) => playable(id).map((answer) => ({ answer, tier: id }))).filter((pool) => pool.length);
  for (const pool of pools) {
    for (let index = pool.length - 1; index > 0; index -= 1) {
      const swap = Math.floor(Math.random() * (index + 1));
      const held = pool[index];
      pool[index] = pool[swap];
      pool[swap] = held;
    }
  }
  if (pools.length > 2) {
    for (let index = pools.length - 1; index > 0; index -= 1) {
      const swap = Math.floor(Math.random() * (index + 1));
      const held = pools[index];
      pools[index] = pools[swap];
      pools[swap] = held;
    }
    const keep = 2 + Math.floor(Math.random() * (pools.length - 1));
    pools = pools.slice(0, keep);
  }
  const list = [];
  while (pools.some((pool) => pool.length)) {
    const live = pools.filter((pool) => pool.length);
    list.push(live[Math.floor(Math.random() * live.length)].shift());
  }
  return list;
}

function ascendantList() {
  const stamp = state.prompt + "|" + BASE_LADDER.map((id) => tierNames(id).join("\u0001")).join("|");
  if (state.ascSig !== stamp || !state.ascOrder) {
    state.ascSig = stamp;
    state.ascOrder = mixAscendant();
  }
  return state.ascOrder.filter((item) => !alreadySaid(item.answer) && fits(item.answer, state.prompt));
}

function streamList() {
  const deep = byLength(playable("deepcut"));
  const krillions = byLength(playable("krillion"));
  return [
    ...deep.map((answer) => ({ answer, tier: "deepcut" })),
    ...krillions.map((answer) => ({ answer, tier: "krillion" })),
  ];
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function taken(answer, token) {
  noteSaid();
  if (token !== typingAbort) return "stopped";
  if (alreadySaid(answer)) return "said";
  return "";
}

function pufferVector() {
  const body = document.querySelector(".pf-pbody");
  if (!body) return null;
  const raw = getComputedStyle(body).transform;
  const match = raw && raw.match(/matrix\(\s*([-0-9.eE]+)[,\s]+([-0-9.eE]+)/);
  if (!match) return null;
  const a = Number(match[1]);
  const b = Number(match[2]);
  const scale = Math.hypot(a, b);
  if (scale < 0.2) return null;
  const rect = body.getBoundingClientRect();
  return {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
    fx: -a / scale,
    fy: -b / scale,
  };
}

function seatPoint(seat) {
  const sprite = seat.querySelector(".pf-spr, .pf-body, .pf-seat-in");
  const rect = (sprite || seat).getBoundingClientRect();
  if (rect.width < 2 && rect.height < 2) return null;
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, mine: seat.classList.contains("me") };
}

function pufferFacingMe() {
  const face = pufferVector();
  if (!face) return false;
  const seats = [...document.querySelectorAll(".pf-seat:not(.open)")].map(seatPoint).filter(Boolean);
  if (!seats.some((seat) => seat.mine)) return false;
  let best = null;
  let bestDot = -2;
  for (const seat of seats) {
    const dx = seat.x - face.x;
    const dy = seat.y - face.y;
    const dot = (face.fx * dx + face.fy * dy) / (Math.hypot(dx, dy) || 1);
    if (dot > bestDot) {
      bestDot = dot;
      best = seat;
    }
  }
  return !!(best && best.mine && bestDot > 0.35);
}

function blowUpOnMe() {
  if (document.querySelector(".ds-edge.danger")) return true;
  return !!document.querySelector(".pf-puffer.furious") && !!document.querySelector(".pf-seat.me.hold");
}

// Seats sit on a ring. Turn order follows that ring, local player first.
// Dead players stay on the ring with a grey struck-through name.
function ringOrder(points) {
  const mine = points.findIndex((point) => point.me);
  if (mine < 0 || points.length < 2) return [];
  const ranked = points.map((point, index) => ({ index, angle: point.angle, me: point.me }));
  ranked.sort((a, b) => a.angle - b.angle || a.index - b.index);
  const at = ranked.findIndex((point) => point.me);
  return [...ranked.slice(at), ...ranked.slice(0, at)].map((point) => point.index);
}

// states[0] is this player, then the rest of the table in turn order.
// A pop hands the turn here when everyone between the popped player and us is already dead.
function handoffFrom(states) {
  if (!states || states.length < 2) return false;
  for (let step = 1; step < states.length; step += 1) {
    const seat = states[states.length - step];
    if (seat.popped) return true;
    if (seat.dead && seat.wasAlive) return true;
    if (seat.dead) continue;
    return false;
  }
  return false;
}

let seatLife = new WeakMap();
let popUntil = 0;

function seatDead(seat) {
  if (seat.classList.contains("out")) return true;
  const name = seat.querySelector(".pf-name");
  if (!name) return false;
  const style = getComputedStyle(name);
  const line = style.textDecorationLine || style.textDecoration || "";
  return line.includes("line-through");
}

function turnSeats() {
  const seats = [...document.querySelectorAll(".pf-seat:not(.open)")].filter(
    (seat) => !seat.classList.contains("waiting")
  );
  if (seats.length < 2 || !seats.some((seat) => seat.classList.contains("me"))) return [];
  const boxes = seats.map((seat) => {
    const rect = seat.getBoundingClientRect();
    return { seat, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  const cx = boxes.reduce((sum, box) => sum + box.x, 0) / boxes.length;
  const cy = boxes.reduce((sum, box) => sum + box.y, 0) / boxes.length;
  const points = boxes.map((box) => ({
    angle: Math.atan2(box.y - cy, box.x - cx),
    me: box.seat.classList.contains("me"),
  }));
  const order = ringOrder(points);
  if (order.length !== seats.length) return [];
  return order.map((index) => seats[index]);
}

function popHandsToMe() {
  const blocked = !!document.querySelector(".pf-round-end") || !!document.querySelector(".pf-seat.hold:not(.me)");
  const order = turnSeats();
  const states = order.map((seat) => ({
    popped: seat.classList.contains("hit") || seat.classList.contains("recover"),
    dead: seatDead(seat),
    wasAlive: seatLife.get(seat) === "alive",
  }));
  const handed = handoffFrom(states);
  for (const seat of order) seatLife.set(seat, seatDead(seat) ? "dead" : "alive");
  if (blocked) {
    popUntil = 0;
    return false;
  }
  if (handed) popUntil = Date.now() + 1800;
  return handed || Date.now() < popUntil;
}

let turnCache = { at: 0, value: false };
function myTurn() {
  const now = Date.now();
  if (blowUpOnMe()) {
    turnCache = { at: now, value: true };
    return true;
  }
  if (now - turnCache.at < 80) return turnCache.value;
  const value = !!document.querySelector(".pf-seat.me.hold") || pufferFacingMe();
  turnCache = { at: now, value };
  return value;
}

const KEY_NEIGHBORS = {
  a: "sqwz", b: "vn", c: "xv", d: "sf", e: "wr", f: "dg", g: "fh", h: "gj",
  i: "uo", j: "hk", k: "jl", l: "k", m: "n", n: "bm", o: "ip", p: "o",
  q: "w", r: "et", s: "ad", t: "ry", u: "yi", v: "cb", w: "qe", x: "zc",
  y: "tu", z: "x",
};

function mistype(character) {
  const lower = character.toLowerCase();
  const bag = KEY_NEIGHBORS[lower];
  if (!bag) return "";
  const pick = bag[Math.floor(Math.random() * bag.length)];
  return character === lower ? pick : pick.toUpperCase();
}

function typingPace() {
  if (blowUpOnMe() || popHandsToMe()) return "urgent";
  if (state.mode === "adapted") return "quick";
  return "human";
}

function leadIn(pace, onTurn) {
  if (pace === "urgent") return 40 + Math.random() * 70;
  if (pace === "quick") return 80 + Math.random() * 120;
  if (onTurn) return 120 + Math.random() * 180;
  return 280 + Math.random() * 460;
}

function keyGap(pace, character, index, answer, roll) {
  const tune = pace === "quick"
    ? { base: 108, swing: 34, burst: 0.3, stall: 0.04, word: 48, floor: 64 }
    : pace === "urgent"
      ? { base: 86, swing: 24, burst: 0.18, stall: 0, word: 24, floor: 54 }
      : { base: 172, swing: 64, burst: 0.34, stall: 0.1, word: 120, floor: 74 };
  let gap = tune.base + (Math.random() - 0.5) * tune.swing;
  if (roll.burst > 0) {
    gap *= 0.56 + Math.random() * 0.16;
    roll.burst -= 1;
  } else if (Math.random() < tune.burst) {
    roll.burst = 1 + Math.floor(Math.random() * 3);
    gap *= 0.64 + Math.random() * 0.12;
  }
  const prev = index > 0 ? answer[index - 1] : "";
  if (character === " ") gap += tune.word * (0.5 + Math.random() * 0.9);
  else if (prev === " ") gap += tune.word * (0.35 + Math.random() * 0.6);
  if (prev && prev.toLowerCase() === character.toLowerCase()) gap *= 0.74;
  if (tune.stall && Math.random() < tune.stall) gap += 240 + Math.random() * 420;
  gap += 4 + Math.random() * 17;
  return Math.max(tune.floor, gap);
}

function answerList() {
  if (!state.pack?.ok) return [];
  if (state.mode === "shadows") {
    const typed = answerInput()?.value.trim() || "";
    if (typed && !alreadySaid(typed)) return [{ answer: typed, tier: state.tier }];
    return playable(state.tier).map((answer) => ({ answer, tier: state.tier }));
  }
  if (state.mode === "adapted") return streamList();
  if (state.mode === "ascendant") return ascendantList();
  return baseList();
}

async function writeAnswer(answer, human, token) {
  const input = answerInput();
  if (!input) return "wait";
  const blocked = taken(answer, token);
  if (blocked) return blocked;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  const paint = (value, character, deleting) => {
    setter.call(input, value);
    input.dispatchEvent(new InputEvent("input", {
      bubbles: true,
      data: deleting ? null : character,
      inputType: deleting ? "deleteContentBackward" : "insertText",
    }));
  };
  const halt = async () => {
    const stop = taken(answer, token);
    if (!stop && answerInput()) return "";
    state.typing = "";
    if (!answerInput()) return stop || "passed";
    await clearAnswer(token, human);
    return stop || "wait";
  };
  input.focus();
  state.typing = "";
  const roll = { burst: 0 };
  let pace = typingPace();
  let pauseUntil = Date.now() + leadIn(pace, myTurn());
  while (Date.now() < pauseUntil) {
    const nextPace = typingPace();
    if (nextPace === "urgent") {
      pace = "urgent";
      pauseUntil = Math.min(pauseUntil, Date.now() + leadIn("urgent", true));
    } else if (myTurn() && pauseUntil - Date.now() > 240) {
      pauseUntil = Date.now() + leadIn(pace, true);
    }
    const stopped = await halt();
    if (stopped) return stopped;
    await sleep(30);
  }
  const letters = [...answer];
  let slipAt = -1;
  if (human && letters.length >= 5 && Math.random() < 0.28) {
    const spots = [];
    for (let i = 1; i < letters.length - 1; i += 1) if (/[a-z]/i.test(letters[i])) spots.push(i);
    if (spots.length) slipAt = spots[Math.floor(Math.random() * spots.length)];
  }
  let built = "";
  for (let index = 0; index < letters.length; index += 1) {
    const stopped = await halt();
    if (stopped) return stopped;
    const character = letters[index];
    pace = typingPace();
    if (index === slipAt && pace === "human") {
      const wrong = mistype(character);
      if (wrong) {
        built += wrong;
        state.typing = built;
        paint(built, wrong, false);
        await sleep(80 + Math.random() * 90);
        const slipped = await halt();
        if (slipped) return slipped;
        built = built.slice(0, -1);
        state.typing = built;
        paint(built, "", true);
        await sleep(50 + Math.random() * 70);
      }
    }
    const again = await halt();
    if (again) return again;
    built += character;
    state.typing = built;
    paint(built, character, false);
    await sleep(keyGap(pace, character, index, answer, roll));
  }
  pace = typingPace();
  await sleep(pace === "urgent" ? 30 + Math.random() * 40 : pace === "quick" ? 60 + Math.random() * 80 : 100 + Math.random() * 170);
  const stop = await halt();
  if (stop) return stop;
  state.typing = "";
  return norm(answerInput()?.value) === norm(answer) ? "ready" : "wait";
}

async function sendReady(answer, token, human) {
  const due = () => myTurn() || popHandsToMe();
  if (!due()) return "hold";
  const late = taken(answer, token);
  if (late) {
    if (answerInput()) await clearAnswer(token, human);
    return late;
  }
  const input = answerInput();
  if (!input || norm(input.value) !== norm(answer)) return "hold";
  let button = null;
  const started = Date.now();
  const urgent = blowUpOnMe() || popHandsToMe();
  while (Date.now() - started < (urgent ? 1700 : 350)) {
    if (!due()) return "hold";
    const stolen = taken(answer, token);
    if (stolen) {
      if (answerInput()) await clearAnswer(token, human);
      return stolen;
    }
    button = document.querySelector('button[aria-label="Send answer"]');
    if (button && !button.disabled) break;
    await sleep(16);
  }
  if (!button || button.disabled || !due()) return "hold";
  if (norm(answerInput()?.value) !== norm(answer)) return "hold";
  button.click();
  return "sent";
}

async function clearAnswer(token, human) {
  if (token !== typingAbort) return;
  const input = answerInput();
  if (!input) return;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  let current = input.value;
  while (current.length && token === typingAbort) {
    current = current.slice(0, -1);
    setter.call(input, current);
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
    await sleep(human ? 34 + Math.random() * 32 : 16 + Math.random() * 18);
  }
}


function answerFailed(answer) {
  const key = norm(answer);
  if (!key) return false;
  return [...document.querySelectorAll(".pf-say")].some((node) => isWrongBubble(node) && norm(node.textContent) === key);
}

async function keepAnswers() {
  if (state.busy) return;
  if (state.mode === "shadows" && !blowUpOnMe() && !popHandsToMe()) return;
  if (!state.pack?.ok) {
    state.status = state.pack?.error || "Still scraping.";
    render();
    return;
  }
  state.busy = true;
  const token = ++typingAbort;
  const human = () => state.mode !== "adapted" && !blowUpOnMe() && !popHandsToMe();
  let away = 0;
  let sentAnswer = "";
  let sentAt = 0;
  let popSeen = false;
  let awaitClear = false;
  let settleUntil = 0;
  while (token === typingAbort && !(state.mode === "adapted" && holdAuto)) {
    if (state.mode === "shadows" && !blowUpOnMe() && !popHandsToMe()) break;
    const input = answerInput();
    if (!input) {
      away += 1;
      if (away > 25) break;
      await sleep(100);
      continue;
    }
    away = 0;
    noteSaid();
    const bar = input.value.trim();
    if (awaitClear && sentAnswer && norm(bar) === norm(sentAnswer) && Date.now() - sentAt < 1000) {
      await sleep(40);
      continue;
    }
    if (awaitClear) {
      awaitClear = false;
      const pace = typingPace();
      const beat = pace === "urgent" ? 40 + Math.random() * 50 : pace === "quick" ? 100 + Math.random() * 80 : 180 + Math.random() * 200;
      settleUntil = Date.now() + beat;
    }
    if (settleUntil > Date.now()) {
      await sleep(Math.min(45, settleUntil - Date.now()));
      continue;
    }
    if (bar && state.said.has(norm(bar)) && norm(bar) !== norm(sentAnswer)) {
      state.status = "Someone said " + bar + ".";
      render();
      await clearAnswer(token, human());
      continue;
    }
    const list = answerList();
    if (!list.length) {
      state.status = state.mode === "adapted" ? "No deep cuts or krillions left." : "Every scraped answer in this category is already out.";
      if (bar) await clearAnswer(token, human());
      break;
    }
    const pick = list[0];
    if (norm(bar) !== norm(pick.answer)) {
      state.status = "Typing " + pick.answer;
      render();
      if (bar) await clearAnswer(token, human());
      if (token !== typingAbort || !answerInput()) continue;
      const wrote = await writeAnswer(pick.answer, human(), token);
      if (wrote === "said" || wrote === "stopped") continue;
      if (wrote !== "ready") break;
    }
    const urgent = blowUpOnMe();
    const handed = popHandsToMe();
    if (handed && !popSeen) {
      popSeen = true;
      sentAnswer = "";
    }
    if (!handed) popSeen = false;
    const failed = sentAnswer && (answerFailed(sentAnswer) || (myTurn() && Date.now() - sentAt > (urgent ? 200 : 700)));
    if (sentAnswer && !myTurn() && !handed) sentAnswer = "";
    else if (failed) sentAnswer = "";
    if (sentAnswer || (!myTurn() && !handed)) {
      const nextStatus = sentAnswer
        ? "Sent " + sentAnswer + "."
        : handed
          ? "They popped. Sending " + pick.answer + "."
          : urgent && myTurn()
            ? "Puffer is blown up."
            : "Holding " + pick.answer + ".";
      if (state.status !== nextStatus) {
        state.status = nextStatus;
        render();
      }
      await sleep(urgent || handed ? 30 : 80);
      continue;
    }
    const sending = handed ? "They popped. Sending " + pick.answer + "." : urgent ? "Puffer is blown up. Sending " + pick.answer + "." : "";
    if (sending && state.status !== sending) {
      state.status = sending;
      render();
    }
    const sent = await sendReady(pick.answer, token, human());
    if (sent === "said" || sent === "stopped") continue;
    if (sent !== "sent") {
      await sleep(80);
      continue;
    }
    state.burned.add(norm(pick.answer));
    sentAnswer = pick.answer;
    sentAt = Date.now();
    awaitClear = true;
    settleUntil = 0;
    state.status = "Sent " + pick.answer + ".";
    render();
  }
  state.busy = false;
  render();
}

function save() {
  if (!extensionAlive()) return;
  chrome.storage.local.set({
    mahora: {
      mode: state.mode,
      tier: state.tier,
      eachTurn: state.eachTurn,
      stream: state.stream,
      open: state.open,
      geminiKey: state.geminiKey,
      groqKey: state.groqKey,
      mistralKey: state.mistralKey,
      openaiKey: state.openaiKey,
      local: state.local,
      after: state.after,
      advanced: state.advanced,
    },
  }).catch(() => stopExtension());
}

function saveLibrary() {
  if (!extensionAlive()) return;
  chrome.storage.local.set({ mahoraLibrary: state.library }).catch(() => stopExtension());
}

function findLibrary(prompt) {
  const key = norm(prompt);
  return state.library.find((entry) => norm(entry.prompt) === key) || null;
}

function libraryReady(prompt) {
  const entry = findLibrary(prompt);
  if (!entry || !entry.tiers) return null;
  const any = TIERS.some((tier) => Array.isArray(entry.tiers[tier.id]) && entry.tiers[tier.id].length);
  return any ? entry : null;
}

function packFrom(entry) {
  const tiers = { plankton: [], schooler: [], rare: [], deepcut: [], krillion: [] };
  for (const tier of TIERS) {
    const list = entry.tiers && entry.tiers[tier.id];
    tiers[tier.id] = Array.isArray(list) ? list.slice() : [];
  }
  return { ok: true, topic: entry.topic || "", source: "Library", tiers };
}

function tierFromBubble(node) {
  const raw = node.style.getPropertyValue("--cc") || "";
  const match = raw.match(/--tier-([a-z]+)/i);
  if (!match) return "";
  const id = match[1].toLowerCase();
  if (id === "tooclever") return "";
  return TIERS.some((tier) => tier.id === id) ? id : "";
}

function rememberHeard(prompt, answer, tierId) {
  const clean = String(answer || "").replace(/\s+/g, " ").trim();
  if (!prompt || !tierId || clean.length < 2 || clean.length > 60) return false;
  const key = norm(prompt);
  let entry = state.library.find((item) => norm(item.prompt) === key);
  if (!entry) {
    entry = {
      prompt,
      topic: "",
      source: "Other players",
      tiers: { plankton: [], schooler: [], rare: [], deepcut: [], krillion: [] },
      at: Date.now(),
    };
  }
  const list = entry.tiers[tierId] || (entry.tiers[tierId] = []);
  if (list.some((name) => norm(name) === norm(clean))) return false;
  list.push(clean);
  if (list.length > 40) list.splice(0, list.length - 40);
  entry.source = "Said";
  entry.at = Date.now();
  state.library = [entry, ...state.library.filter((item) => item !== entry)].slice(0, 200);
  saveLibrary();
  return true;
}

function harvestOthers() {
  const changed = noteSaid();
  if (!changed) return false;
  const entry = findLibrary(state.prompt);
  if (entry && state.pack?.source === "Library") {
    state.pack = packFrom(entry);
    for (const tier of TIERS) {
      state.pack.tiers[tier.id] = state.pack.tiers[tier.id].filter((name) => !state.said.has(norm(name)) && !state.wrong.has(norm(name)));
    }
    state.baseSig = state.ascSig = "";
  }
  return true;
}

function tierMeta(id) {
  return TIERS.find((tier) => tier.id === id) || TIERS[0];
}

function css() {
  return `
    :host { all: initial; }
    .strip, .tab { font: 12px/1.35 ui-sans-serif, system-ui, sans-serif; color: #e7e1d6; }
    .strip {
      width: min(244px, 100vw); height: 100dvh; max-height: 100dvh; box-sizing: border-box;
      background: #10141c; border-left: 1px solid #3a3122;
      display: flex; flex-direction: column; overflow: hidden;
      box-shadow: -8px 0 24px rgba(0,0,0,.35);
      padding-bottom: env(safe-area-inset-bottom);
    }
    header { display: flex; gap: 6px; align-items: center; padding: 6px 8px; border-bottom: 1px solid #2a261c; flex: none; }
    header img { width: 22px; height: 22px; }
    header strong { display: block; letter-spacing: .12em; font-size: 11px; }
    header span { color: #9a917f; font-size: 10px; }
    header button, .tab { background: transparent; color: #e7e1d6; border: 0; cursor: pointer; font: inherit; }
    .modes, .tiers, .list { display: flex; flex-direction: column; gap: 3px; padding: 6px; }
    .modes { border-bottom: 1px solid #2a261c; flex: none; }
    .bar { flex-direction: row; }
    .bar button.choice { flex: 1; text-align: center; font-size: 11px; white-space: nowrap; padding: 4px 2px; }
    .ascendant-row { padding-top: 0; }
    .ascendant-row button.choice { flex: none; width: 100%; }
    button.choice, button.tier, button.answer, button.go, button.more {
      text-align: left; border: 1px solid #2c3344; background: #161b26; color: #e7e1d6;
      border-radius: 4px; padding: 4px 6px; cursor: pointer; font: inherit;
    }
    button.choice.on { border-color: #ffd166; }
    button.choice.off, button.choice:disabled {
      opacity: 0.4; color: #6e675c; border-color: #2a303c; cursor: not-allowed;
    }
    .locals { flex-direction: row; border-bottom: 0; padding-top: 0; }
    .locals button.choice { flex: 1; text-align: center; }
    .locals button.choice.on {
      background: #2a2418; color: #ffd166; border-color: #ffd166;
    }
    button.tier { border-left: 3px solid var(--c); }
    button.tier.on { background: color-mix(in srgb, var(--c) 22%, #161b26); }
    button.answer { display: flex; justify-content: space-between; gap: 8px; }
    button.answer b { font-weight: 600; }
    button.answer em { font-style: normal; color: #9a917f; font-size: 10px; }
    button.go { background: #2a2418; border-color: #ffd166; color: #ffd166; text-align: center; }
    .meta, .status, .purpose { margin: 0; padding: 0 8px 4px; color: #9a917f; }
    .prompt { margin: 6px 8px 0; color: #fff; flex: none; }
    .row { display: flex; justify-content: space-between; align-items: center; padding: 0 8px 8px; color: #9a917f; }
    .row input { accent-color: #ffd166; }
    .key { display: flex; flex-direction: column; gap: 2px; padding: 0 8px 8px; color: #9a917f; font-size: 10px; }
    .key input {
      width: 100%; box-sizing: border-box; background: #161b26; color: #e7e1d6;
      border: 1px solid #2c3344; border-radius: 4px; padding: 4px 6px; font: inherit;
    }
    .scroll { overflow: auto; flex: 1 1 auto; min-height: 96px; }
    .advanced { flex: none; min-height: 0; display: flex; flex-direction: column; border-top: 1px solid #2a261c; }
    .advanced > button.choice { margin: 6px 8px; text-align: center; }
    .advanced-body { overflow: auto; max-height: min(40dvh, 280px); }
    .tab {
      width: 36px; height: 100dvh; background: #10141c; border-left: 1px solid #3a3122;
      display: flex; align-items: flex-start; justify-content: center; padding-top: 8px;
    }
    .tab img { width: 22px; height: 22px; }
    .dot { width: 6px; height: 6px; border-radius: 50%; background: #ffd166; display: inline-block; margin-left: 4px; }
  `;
}

function ensure() {
  if (root?.isConnected) return;
  root = document.createElement("div");
  root.id = "mahorabot-root";
  root.style.cssText = "position:fixed;top:0;right:0;height:100dvh;z-index:2147483646;";
  shadow = root.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = css();
  shadow.appendChild(style);
  document.documentElement.appendChild(root);
  shadow.addEventListener("pointerdown", (event) => event.stopPropagation());
}

function button(className, text) {
  const node = document.createElement("button");
  node.type = "button";
  node.className = className;
  node.textContent = text;
  return node;
}

function render() {
  if (!extensionAlive()) {
    stopExtension();
    return;
  }
  if (!onParty()) {
    root?.remove();
    root = null;
    return;
  }
  ensure();
  [...shadow.querySelectorAll(".strip, .tab")].forEach((node) => node.remove());
  const icon = chrome.runtime.getURL("icons/icon48.png");
  if (!state.open) {
    const tab = document.createElement("button");
    tab.className = "tab";
    tab.type = "button";
    tab.title = "Open Mahorabot";
    const image = document.createElement("img");
    image.src = icon;
    image.alt = "";
    tab.appendChild(image);
    tab.addEventListener("click", () => {
      state.open = true;
      save();
      render();
    });
    shadow.appendChild(tab);
    return;
  }

  const strip = document.createElement("aside");
  strip.className = "strip";
  const header = document.createElement("header");
  const image = document.createElement("img");
  image.src = icon;
  image.alt = "";
  const titles = document.createElement("div");
  const name = document.createElement("strong");
  name.textContent = "MAHORABOT";
  const sub = document.createElement("span");
  sub.textContent = myTurn() ? "your turn" : state.stream || state.eachTurn ? "armed" : "puffer party";
  if (myTurn() || state.stream || state.eachTurn) {
    const dot = document.createElement("i");
    dot.className = "dot";
    sub.appendChild(dot);
  }
  titles.style.flex = "1";
  titles.append(name, sub);
  const refresh = button("", "↻");
  refresh.title = "Scrape this category again (Alt+Shift+R)";
  refresh.addEventListener("click", () => refreshScrape());
  const collapse = button("", "›");
  collapse.title = "Collapse";
  collapse.addEventListener("click", () => {
    state.open = false;
    save();
    render();
  });
  header.append(image, titles, refresh, collapse);
  strip.appendChild(header);

  const modes = document.createElement("div");
  modes.className = "modes bar";
  for (const [id, label, title] of [
    ["base", "Base", "Base Form. Mostly this tier, with a few from the next. Sends while the puffer faces you."],
    ["adapted", "Adapted", "Adapted Mode. Short deep cuts, then longer ones, then krillions."],
    ["shadows", "Shadows", "Ten Shadows. Pick a tier, then an answer. You send."],
  ]) {
    const node = button("choice" + (state.mode === id ? " on" : ""), label);
    node.title = title;
    node.addEventListener("click", () => {
      state.mode = id;
      save();
      render();
    });
    modes.appendChild(node);
  }
  strip.appendChild(modes);

  const ascendant = document.createElement("div");
  ascendant.className = "modes bar ascendant-row";
  const ascendantButton = button("choice" + (state.mode === "ascendant" ? " on" : ""), "Ascendant");
  ascendantButton.title = "Ascendant. Plays like a normal player: a random mix of tiers, each with an equal chance. Sends while the puffer faces you.";
  ascendantButton.addEventListener("click", () => {
    state.mode = "ascendant";
    save();
    render();
  });
  ascendant.appendChild(ascendantButton);
  strip.appendChild(ascendant);

  const afters = document.createElement("div");
  afters.className = "modes bar";
  afters.setAttribute("aria-label", "Next game");
  for (const [id, label, title] of [
    ["again", "Next round", "Play again when the round ends. In a 1v1 that button is Rematch."],
    ["table", "New table", "New table when the round ends. In a 1v1 that button is New opponent."],
    ["exit", "Exit", "Leave the table when the round ends."],
  ]) {
    const node = button("choice" + (state.after === id ? " on" : ""), label);
    node.title = title;
    node.setAttribute("aria-pressed", state.after === id ? "true" : "false");
    node.addEventListener("click", () => {
      if (state.after === id) return;
      state.after = id;
      afterSeen = false;
      save();
      render();
    });
    afters.appendChild(node);
  }
  strip.appendChild(afters);

  const prompt = document.createElement("p");
  prompt.className = "prompt";
  prompt.textContent = state.prompt || "No category yet.";
  strip.appendChild(prompt);

  const scroll = document.createElement("div");
  scroll.className = "scroll";
  if (!state.pack) {
    const wait = document.createElement("p");
    wait.className = "meta";
    wait.textContent = state.prompt
        ? state.geminiKey || state.groqKey || state.mistralKey || state.openaiKey
        ? "Asking a saved model and searching…"
        : "Asking a web AI and searching…"
      : "Open a round and the strip will read the category.";
    scroll.appendChild(wait);
  } else if (!state.pack.ok) {
    const err = document.createElement("p");
    err.className = "meta";
    err.textContent = state.pack.error || "Scrape failed.";
    scroll.appendChild(err);
  } else if (state.mode === "shadows") {
    const tiers = document.createElement("div");
    tiers.className = "tiers";
    for (const tier of TIERS) {
      const node = button("tier" + (state.tier === tier.id ? " on" : ""), tier.label);
      node.style.setProperty("--c", tier.color);
      node.addEventListener("click", () => {
        state.tier = tier.id;
        state.page = 0;
        save();
        render();
      });
      tiers.appendChild(node);
    }
    scroll.appendChild(tiers);
    const answers = available(state.tier);
    const slice = answers.slice(state.page * 5, state.page * 5 + 5);
    const list = document.createElement("div");
    list.className = "list";
    if (!slice.length) {
      const empty = document.createElement("p");
      empty.className = "meta";
      empty.textContent = "Nothing left in " + tierMeta(state.tier).label + ".";
      list.appendChild(empty);
    }
    for (const answer of slice) {
      const node = button("answer", "");
      const label = document.createElement("b");
      label.textContent = answer;
      node.appendChild(label);
      node.addEventListener("click", () => dropIn(answer));
      list.appendChild(node);
    }
    if (answers.length > 5) {
      const more = button("more", "More in " + tierMeta(state.tier).label);
      more.addEventListener("click", () => {
        const pages = Math.ceil(answers.length / 5);
        state.page = (state.page + 1) % pages;
        render();
      });
      list.appendChild(more);
    }
    scroll.appendChild(list);
  } else if (state.mode === "adapted") {
    const list = document.createElement("div");
    list.className = "list";
    const upcoming = streamList().slice(0, 8);
    if (!upcoming.length) {
      const empty = document.createElement("p");
      empty.className = "meta";
      empty.textContent = "No deep cuts or krillions left.";
      list.appendChild(empty);
    }
    upcoming.forEach((item, index) => {
      const node = button("answer", "");
      const label = document.createElement("b");
      label.textContent = (index === 0 ? "Next · " : "") + item.answer;
      const tag = document.createElement("em");
      tag.textContent = tierMeta(item.tier).label;
      tag.style.color = tierMeta(item.tier).color;
      node.append(label, tag);
      list.appendChild(node);
    });
    const go = button("go", state.stream ? "Stop stream" : "Start stream");
    go.addEventListener("click", () => {
      state.stream = !state.stream;
      state.eachTurn = false;
      holdAuto = !state.stream;
      save();
      render();
      if (state.stream) keepAnswers();
      else typingAbort += 1;
    });
    list.appendChild(go);
    scroll.appendChild(list);
  } else if (state.mode === "ascendant") {
    showComing(ascendantList().slice(0, 6), "No answers left in this category.");
  } else {
    showComing(state.pack ? baseList().slice(0, 6) : [], "No answers left in this category.");
  }

  function showComing(upcoming, emptyText) {
    const list = document.createElement("div");
    list.className = "list";
    if (!upcoming.length) {
      const empty = document.createElement("p");
      empty.className = "meta";
      empty.textContent = emptyText;
      list.appendChild(empty);
    }
    upcoming.forEach((item, index) => {
      const node = button("answer", "");
      const label = document.createElement("b");
      label.textContent = (index === 0 ? "Next · " : "") + item.answer;
      const tag = document.createElement("em");
      tag.textContent = tierMeta(item.tier).label;
      tag.style.color = tierMeta(item.tier).color;
      node.append(label, tag);
      list.appendChild(node);
    });
    const go = button("go", "Type it");
    go.addEventListener("click", () => keepAnswers());
    list.appendChild(go);
    scroll.appendChild(list);
  }

  strip.appendChild(scroll);

  const status = document.createElement("p");
  status.className = "status";
  status.textContent = state.status;
  strip.appendChild(status);
  if (state.pack?.ok) {
    const src = document.createElement("p");
    src.className = "meta";
    src.textContent = state.pack.source;
    strip.appendChild(src);
  }
  strip.appendChild(advancedBlock());
  shadow.appendChild(strip);
}

function keyField(label, savedLabel, placeholder, value, assign) {
  const row = document.createElement("label");
  row.className = "key";
  row.append(document.createTextNode(value ? savedLabel : label));
  const input = document.createElement("input");
  input.type = "password";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.placeholder = placeholder;
  input.value = value || "";
  input.addEventListener("input", () => assign(input.value.trim()));
  input.addEventListener("change", () => {
    assign(input.value.trim());
    save();
    if (state.prompt) scrape(state.prompt, true);
  });
  row.appendChild(input);
  return row;
}

function advancedBlock() {
  const wrap = document.createElement("div");
  wrap.className = "advanced";
  const toggle = button("choice" + (state.advanced ? " on" : ""), "Advanced Settings");
  toggle.setAttribute("aria-expanded", state.advanced ? "true" : "false");
  toggle.addEventListener("click", () => {
    state.advanced = !state.advanced;
    save();
    render();
  });
  wrap.appendChild(toggle);
  if (!state.advanced) return wrap;
  const body = document.createElement("div");
  body.className = "advanced-body";
  const locals = document.createElement("div");
  locals.className = "modes locals";
  for (const [id, label, linked] of [["waves", "Waves", false], ["ollama", "Ollama", true], ["strata", "Strata", true]]) {
    const up = !linked || !!state.localUp[id];
    const selected = up && state.local === id;
    const node = button("choice" + (selected ? " on" : "") + (up ? "" : " off"), label);
    node.disabled = !up;
    node.setAttribute("aria-pressed", selected ? "true" : "false");
    node.title = !up
      ? label + " is not connected"
      : id === "waves"
        ? "Sheets, then the library, then a saved model, then an open model"
        : "Ask " + label + " only";
    node.addEventListener("click", () => {
      if (!up || state.local === id) return;
      state.local = id;
      save();
      render();
      if (state.prompt) scrape(state.prompt, true);
    });
    locals.appendChild(node);
  }
  body.appendChild(locals);
  body.appendChild(keyField("Gemini key", "Gemini key saved on this browser", "Paste from aistudio.google.com/apikey", state.geminiKey, (value) => {
    state.geminiKey = value;
  }));
  body.appendChild(keyField("Groq key", "Groq key saved on this browser", "Paste from console.groq.com", state.groqKey, (value) => {
    state.groqKey = value;
  }));
  body.appendChild(keyField("Mistral key", "Mistral key saved on this browser", "Paste from console.mistral.ai", state.mistralKey, (value) => {
    state.mistralKey = value;
  }));
  body.appendChild(keyField("OpenAI key", "OpenAI key saved on this browser", "Paste from platform.openai.com/api-keys", state.openaiKey, (value) => {
    state.openaiKey = value;
  }));
  wrap.appendChild(body);
  return wrap;
}

async function dropIn(answer) {
  noteSaid();
  if (alreadySaid(answer)) {
    state.status = "Already said.";
    render();
    return;
  }
  const input = answerInput();
  if (!input) {
    state.status = "Queued " + answer + " for your turn.";
    state.queued = answer;
    render();
    return;
  }
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  setter.call(input, answer);
  input.dispatchEvent(new InputEvent("input", { bubbles: true, data: answer, inputType: "insertText" }));
  input.focus();
  state.status = "Dropped in " + answer + ". You send.";
  render();
}

function refreshScrape() {
  const prompt = state.prompt || currentPrompt();
  if (!prompt) {
    state.status = "No category on screen yet.";
    render();
    return;
  }
  scrape(prompt, true);
}

function highCount(pack) {
  return ["rare", "deepcut", "krillion"].reduce((sum, id) => {
    const list = pack && pack.tiers && pack.tiers[id];
    return sum + (Array.isArray(list) ? list.length : 0);
  }, 0);
}

function mergeShown(base, extra) {
  const tiers = { plankton: [], schooler: [], rare: [], deepcut: [], krillion: [] };
  const seen = new Set();
  for (const tier of TIERS) {
    const names = [...((base && base.tiers && base.tiers[tier.id]) || []), ...((extra && extra.tiers && extra.tiers[tier.id]) || [])];
    for (const name of names) {
      const key = norm(name);
      if (!key || seen.has(key) || state.said.has(key) || state.wrong.has(key)) continue;
      seen.add(key);
      tiers[tier.id].push(name);
    }
  }
  return {
    ok: true,
    topic: (extra && extra.topic) || (base && base.topic) || "",
    source: [base && base.source, extra && extra.source].filter(Boolean).join(" · "),
    tiers,
    partial: false,
  };
}

async function askExtension(message) {
  try {
    return await chrome.runtime.sendMessage(message);
  } catch (error) {
    const text = String(error && error.message || error);
    if (/context invalidated/i.test(text)) stopExtension();
    return { ok: false, error: /context invalidated/i.test(text) ? "Reload this Krillion tab. The extension was updated." : text };
  }
}

let scrapeToken = 0;
async function scrape(prompt, force) {
  try {
    if (!prompt) return;
    if (!force && state.loading === prompt) return;
    if (!force && state.scrapeFor === prompt && state.pack?.ok && !state.pack.partial && highCount(state.pack) >= 6) return;
    state.loading = prompt;
    state.scrapeFor = prompt;
    if (norm(state.prompt) !== norm(prompt)) {
      state.said = new Set();
      state.wrong = new Set();
    }
    state.prompt = prompt;
    state.page = 0;
    state.burned = new Set();
    state.baseSig = state.ascSig = "";
    const token = ++scrapeToken;
    if (state.local === "ollama" || state.local === "strata") {
      await scrapeModel(prompt, token, force);
      return;
    }
    await scrapeWaves(prompt, token, force);
  } catch (error) {
    state.loading = "";
    state.pack = { ok: false, error: "The lookup failed. Hit refresh." };
    state.status = state.pack.error;
    render();
  }
}

function packCount(pack) {
  return TIERS.reduce((sum, tier) => {
    const list = pack && pack.tiers && pack.tiers[tier.id];
    return sum + (Array.isArray(list) ? list.length : 0);
  }, 0);
}

function freshPrompt(token, prompt) {
  return token === scrapeToken && state.prompt === prompt;
}

async function scrapeModel(prompt, token, force) {
  const name = state.local === "strata" ? "Strata" : "Ollama";
  state.pack = null;
  state.status = "Asking " + name + "…";
  render();
  const pack = await askExtension({ type: "scrape", phase: "ai", prompt, force: !!force });
  if (!freshPrompt(token, prompt)) return;
  state.loading = "";
  state.pack = pack && pack.ok ? pack : pack || { ok: false, error: "No reply from the scraper. Reload the extension." };
  state.status = state.pack.ok ? (state.pack.checked ? "Checked against the sheets." : "Asked " + name + ".") : state.pack.error || "The model did not answer.";
  render();
}

function privateEngine() {
  if (state.localUp.ollama) return "ollama";
  if (state.localUp.strata) return "strata";
  return "";
}

async function scrapeWaves(prompt, token, force) {
  state.pack = null;
  state.status = "Checking the sheets…";
  render();
  const sheets = await askExtension({ type: "scrape", phase: "sheets", prompt, force: !!force });
  if (!freshPrompt(token, prompt)) return;
  if (!sheets) {
    state.loading = "";
    state.pack = { ok: false, error: "No reply from the scraper. Reload the extension." };
    state.status = state.pack.error;
    render();
    return;
  }
  if (sheets.ok && packCount(sheets) > 0) {
    state.loading = "";
    state.pack = sheets;
    state.status = "From the published sheets.";
    render();
    return;
  }
  const stored = libraryReady(prompt);
  if (stored) {
    state.loading = "";
    state.pack = packFrom(stored);
    state.status = "From the library.";
    render();
    return;
  }
  const engine = privateEngine();
  const hasKey = !!(state.geminiKey || state.groqKey || state.mistralKey || state.openaiKey);
  if (hasKey || engine) {
    state.status = hasKey ? "Asking a saved model…" : "Asking " + (engine === "strata" ? "Strata" : "Ollama") + "…";
    render();
    const saved = await askExtension({ type: "scrape", phase: "private", prompt, force: !!force, engine });
    if (!freshPrompt(token, prompt)) return;
    if (saved?.ok && packCount(saved) > 0) {
      state.loading = "";
      state.pack = saved;
      state.baseSig = state.ascSig = "";
      state.status = "From " + (saved.source || "a saved model") + ".";
      render();
      return;
    }
  }
  state.status = "Asking an open model…";
  render();
  const free = await askExtension({ type: "scrape", phase: "free", prompt, force: !!force });
  if (!freshPrompt(token, prompt)) return;
  state.loading = "";
  if (free?.ok && packCount(free) > 0) {
    state.pack = free;
    state.baseSig = state.ascSig = "";
    state.status = "From an open model.";
  } else {
    state.pack = free || { ok: false, error: "No answers found." };
    state.status = state.pack.error || "No answers found.";
  }
  render();
}

let wasEnabled = false;
let holdAuto = false;
function tryAuto() {
  if (state.busy) return;
  if (state.mode === "adapted" && holdAuto) return;
  if (!state.pack?.ok || !answerInput()) return;
  if (state.mode === "shadows" && !blowUpOnMe() && !popHandsToMe()) return;
  if (!answerList().length) return;
  keepAnswers();
}

function followAfter() {
  const end = document.querySelector(".pf-round-end");
  if (!end) {
    afterSeen = false;
    return;
  }
  if (afterSeen) return;
  const box = end.querySelector(".pf-end-buttons");
  if (!box) return;
  const auto = end.querySelector(".pf-auto-join input");
  if (state.after !== "again" && auto?.checked) auto.click();
  if (state.after === "exit") {
    const leave = document.querySelector("button.pf-leave");
    if (!leave) return;
    leave.click();
    document.querySelector("dialog.pf-confirm button.pf-confirm-leave")?.click();
    afterSeen = true;
    typingAbort += 1;
    state.stream = false;
    state.status = "Left the table.";
    render();
    return;
  }
  if (state.after === "table") {
    const find = box.querySelector("button.pf-find-game");
    if (!find || find.disabled) {
      if (state.status !== "This table has no new-table button.") {
        state.status = "This table has no new-table button.";
        render();
      }
      return;
    }
    find.click();
    afterSeen = true;
    state.status = /opponent/i.test(find.textContent) ? "Finding a new opponent." : "Finding a new table.";
    render();
    return;
  }
  const again = [...box.querySelectorAll("button.ds-next-btn")].find((node) => !node.classList.contains("pf-find-game"));
  if (!again || again.disabled) return;
  again.click();
  afterSeen = true;
  state.status = /rematch/i.test(again.textContent) ? "Rematch." : "Joining the next round.";
  render();
}

function tick() {
  if (!extensionAlive()) {
    stopExtension();
    return;
  }
  if (!onParty()) {
    if (root) {
      root.remove();
      root = null;
    }
    return;
  }
  const heard = harvestOthers();
  if (heard && !state.busy && state.open) {
    state.baseSig = state.ascSig = "";
    const typingKey = shadow?.activeElement && shadow.activeElement.tagName === "INPUT";
    if (!typingKey) render();
  }
  followAfter();
  const prompt = currentPrompt();
  if (prompt && prompt !== state.prompt) scrape(prompt);
  else if (!root) render();
  const enabled = !!answerInput();
  if (enabled && !wasEnabled) {
    if (state.queued && state.mode === "shadows") {
      const answer = state.queued;
      state.queued = "";
      dropIn(answer);
    }
  }
  wasEnabled = enabled;
  tryAuto();
}

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "toggle") {
    state.open = !state.open;
    save();
    render();
  }
  if (message?.type === "refresh") refreshScrape();
});

chrome.storage.local.get(["mahora", "mahoraLibrary"]).then((stored) => {
  const saved = stored.mahora || {};
  if (saved.mode) state.mode = saved.mode;
  if (saved.tier) state.tier = saved.tier;
  state.eachTurn = !!saved.eachTurn;
  state.stream = !!saved.stream;
  if (typeof saved.open === "boolean") state.open = saved.open;
  if (typeof saved.geminiKey === "string") state.geminiKey = saved.geminiKey;
  if (typeof saved.groqKey === "string") state.groqKey = saved.groqKey;
  if (typeof saved.mistralKey === "string") state.mistralKey = saved.mistralKey;
  if (typeof saved.openaiKey === "string") state.openaiKey = saved.openaiKey;
  if (saved.local === "strata" || saved.local === "ollama" || saved.local === "waves") state.local = saved.local;
  if (saved.after === "again" || saved.after === "table" || saved.after === "exit") state.after = saved.after;
  if (typeof saved.advanced === "boolean") state.advanced = saved.advanced;
  if (Array.isArray(stored.mahoraLibrary)) state.library = stored.mahoraLibrary;
  render();
  refreshLocals();
}).catch(() => stopExtension());

localTimer = setInterval(refreshLocals, 3000);
async function refreshLocals() {
  if (!extensionAlive()) return;
  const status = await askExtension({ type: "locals" });
  if (!status || status.ok === false) return;
  const next = { ollama: !!status.ollama, strata: !!status.strata };
  let picked = state.local === "ollama" || state.local === "strata" || state.local === "waves" ? state.local : "waves";
  if ((picked === "ollama" || picked === "strata") && !next[picked]) picked = "waves";
  const same = next.ollama === state.localUp.ollama && next.strata === state.localUp.strata && picked === state.local;
  if (same) return;
  state.localUp = next;
  if (picked !== state.local) {
    state.local = picked;
    save();
  }
  render();
}

tickTimer = setInterval(tick, 400);
let saidFrame = 0;
saidObserver = new MutationObserver(() => {
  if (!extensionAlive()) {
    stopExtension();
    return;
  }
  if (!onParty() || !harvestOthers()) return;
  if (state.busy || !state.open) return;
  cancelAnimationFrame(saidFrame);
  saidFrame = requestAnimationFrame(() => {
    const typingKey = shadow?.activeElement && shadow.activeElement.tagName === "INPUT";
    if (!typingKey) render();
  });
});
saidObserver.observe(document.documentElement, {
  subtree: true,
  childList: true,
  characterData: true,
  attributes: true,
  attributeFilter: ["class"],
});
render();
