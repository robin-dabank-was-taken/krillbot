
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
  libraryOpen: false,
  libraryKey: "",
  libraryDraft: null,
  ignore: new Set(),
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


function ruleWords(fragment) {
  return String(fragment || "")
    .toLowerCase()
    .replace(/[“”"'`]/g, "")
    .replace(/[–—]/g, "-")
    .split(/\s*(?:,|\bor\b|\band\b)\s*/g)
    .map((word) => word.replace(/^[^a-z]+|[^a-z]+$/g, ""))
    .map((word) => word.replace(/^(?:(?:a|an|the)\s+)+/, ""))
    .map((word) => word.replace(/^(?:letter|word|phrase)\s+/, ""))
    .filter((word) => word && word !== "letter" && word !== "word" && word !== "phrase");
}

function rulePiece(word) {
  const cleaned = String(word || "").replace(/^(?:a|an|the)?(vowel|consonant)$/, "$1");
  if (cleaned === "vowel" || cleaned === "consonant") return { kind: cleaned, value: cleaned };
  if (cleaned === "number" || cleaned === "digit") return { kind: "number", value: "number" };
  if (cleaned === "space") return { kind: "space", value: "space" };
  if (cleaned === "hyphen" || cleaned === "dash") return { kind: "hyphen", value: "hyphen" };
  const range = String(word || "").match(/^([a-z])-([a-z])$/);
  if (range && range[1] <= range[2]) return { kind: "range", value: range[1] + range[2] };
  if (word.length === 1) return { kind: "letter", value: word };
  return { kind: "fragment", value: word };
}

function constraintsOf(prompt) {
  const text = String(prompt || "").toLowerCase().replace(/[“”"'`]/g, "").replace(/[–—]/g, "-");
  const letters = text.match(/(\d+)\s*[- ]\s*letters?/);
  const both = text.match(/start(?:s|ing)? and end(?:s|ing)? with (?:a |an )?(vowel|consonant)/);
  const article = "(?:\\s+(?:a|an|the)(?=\\s+(?:vowel|consonant|letter|word|phrase|number|digit|space|hyphen|dash)))?";
  const label = "(?:\\s+(?:letter|word|phrase))?";
  const start = both ? null : text.match(new RegExp("(?:start(?:s|ing)?|begin(?:s|ning)?)\\s+with" + article + label + "\\s+([^.()]+)"));
  const end = both ? null : text.match(new RegExp("end(?:s|ing)?\\s+(?:with|in)" + article + label + "\\s+([^.()]+)"));
  const hold = text.match(new RegExp("contain(?:s|ing)?" + article + label + "\\s+([^.()]+)"));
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
  if (piece.kind === "vowel") return where === "hold" ? /[aeiou]/.test(key) : "aeiou".includes(letter);
  if (piece.kind === "consonant") return where === "hold" ? /[b-df-hj-np-tv-z]/.test(key) : !!(letter && !"aeiou".includes(letter));
  if (piece.kind === "number") return /\d/.test(String(name));
  if (piece.kind === "space") return /\s/.test(String(name));
  if (piece.kind === "hyphen") return /[-–—]/.test(String(name));
  if (piece.kind === "range") {
    const edge = where === "end" ? key[key.length - 1] : where === "hold" ? "" : letter;
    if (edge) return edge >= piece.value[0] && edge <= piece.value[1];
    return [...key].some((item) => item >= piece.value[0] && item <= piece.value[1]);
  }
  const pieceKey = String(piece.value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!pieceKey) return false;
  if (piece.kind === "letter") return where === "hold" ? key.includes(pieceKey) : letter === pieceKey;
  if (where === "hold") return key.includes(pieceKey) && key.length > pieceKey.length;
  if (where === "start") return key.startsWith(pieceKey);
  return key.endsWith(pieceKey) && key.length > pieceKey.length;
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
  const names = list.filter((answer) => !alreadySaid(answer) && fits(answer, state.prompt));
  if (state.shadowPrompt !== state.prompt || !state.shadowOrder) {
    state.shadowPrompt = state.prompt;
    state.shadowOrder = {};
  }
  if (!state.shadowOrder[tierId]) state.shadowOrder[tierId] = acrossAlphabet(names);
  const locked = state.shadowOrder[tierId].filter((answer) => names.some((name) => sameAnswer(name, answer)));
  for (const name of names) {
    if (!locked.some((answer) => sameAnswer(answer, name))) locked.push(name);
  }
  state.shadowOrder[tierId] = locked;
  return locked;
}

function isWrongBubble(node) {
  if (node.classList.contains("bad") || node.classList.contains("ds-reject") || node.classList.contains("ds-reject-shake")) return true;
  const decoration = getComputedStyle(node).textDecorationLine || "";
  return decoration.includes("line-through");
}

function tierInPack(key) {
  if (!state.pack?.tiers) return "";
  for (const tier of TIERS) {
    if ((state.pack.tiers[tier.id] || []).some((name) => sameAnswer(name, key))) return tier.id;
  }
  return "";
}

function dropSuggestions(key) {
  if (!state.pack?.tiers) return;
  for (const tier of TIERS) {
    state.pack.tiers[tier.id] = (state.pack.tiers[tier.id] || []).filter((name) => !sameAnswer(name, key));
  }
}

function forgetLibrary(prompt, key) {
  const entry = findLibrary(prompt);
  if (!entry?.tiers) return;
  let changed = false;
  for (const tier of TIERS) {
    const list = entry.tiers[tier.id] || [];
    const next = list.filter((name) => !sameAnswer(name, key));
    if (next.length !== list.length) {
      entry.tiers[tier.id] = next;
      changed = true;
    }
  }
  if (changed) saveLibrary();
}

function wipeInput(key) {
  const input = answerInput();
  if (!input || !sameAnswer(input.value, key)) return;
  blankInput();
}

function blankInput() {
  state.typing = "";
  const input = document.querySelector('input[aria-label="Your answer"]');
  if (!input || !input.value) return;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  let current = input.value;
  while (current.length) {
    current = current.slice(0, -1);
    setter.call(input, current);
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
  }
}

function noteSaid() {
  let changed = false;
  document.querySelectorAll(".pf-say").forEach((node) => {
    const text = node.textContent.replace(/\s+/g, " ").trim();
    const key = norm(text);
    if (!key) return;
    if (state.ignore.has(key)) return;
    if (node.classList.contains("caret")) return;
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

function bareAnswer(value) {
  return norm(value).replace(/^(?:a|an|the)\s+/, "");
}

function sameAnswer(a, b) {
  const left = norm(a);
  const right = norm(b);
  if (!left || !right) return false;
  if (left === right) return true;
  const bareLeft = bareAnswer(left);
  const bareRight = bareAnswer(right);
  return !!bareLeft && bareLeft === bareRight;
}

function alreadySaid(answer) {
  const key = norm(answer);
  if (!key) return false;
  if (state.said.has(key) || state.burned.has(key)) return true;
  for (const said of state.said) if (sameAnswer(key, said)) return true;
  for (const said of state.burned) if (sameAnswer(key, said)) return true;
  const short = norm(shortcutOf(answer));
  if (short && state.said.has(short)) return true;
  for (const said of state.said) {
    if (norm(shortcutOf(said)) === key) return true;
  }
  return false;
}

function tierNames(id) {
  const list = state.pack && state.pack.tiers && state.pack.tiers[id];
  return Array.isArray(list) ? list : [];
}

function playable(tierId) {
  return tierNames(tierId).filter((answer) => !alreadySaid(answer) && fits(answer, state.prompt));
}

const BASE_LADDER = ["plankton", "schooler", "rare", "deepcut", "krillion"];
const ASCENDANT_WEIGHT = { plankton: 30, schooler: 30, rare: 20, deepcut: 15, krillion: 5 };

function scatterBase() {
  const pools = BASE_LADDER.map((id) => acrossAlphabet(playable(id)).map((answer) => ({ answer, tier: id })));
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

function lockedOrder(promptKey, orderKey, mix) {
  if (state[promptKey] !== state.prompt || !state[orderKey]) {
    state[promptKey] = state.prompt;
    state[orderKey] = [];
  }
  if (!state[orderKey].length && state.pack?.ok && BASE_LADDER.some((id) => playable(id).length)) {
    state[orderKey] = mix();
  }
  return state[orderKey].filter((item) => !alreadySaid(item.answer) && fits(item.answer, state.prompt));
}

function baseList() {
  return lockedOrder("basePrompt", "baseOrder", scatterBase);
}

function mixAscendant() {
  const pools = BASE_LADDER.map((id) => {
    const answers = playable(id).map((answer) => ({ answer, tier: id }));
    for (let index = answers.length - 1; index > 0; index -= 1) {
      const swap = Math.floor(Math.random() * (index + 1));
      const held = answers[index];
      answers[index] = answers[swap];
      answers[swap] = held;
    }
    return { weight: ASCENDANT_WEIGHT[id], answers };
  }).filter((pool) => pool.answers.length);
  const list = [];
  while (pools.some((pool) => pool.answers.length)) {
    const live = pools.filter((pool) => pool.answers.length);
    let roll = Math.random() * live.reduce((sum, pool) => sum + pool.weight, 0);
    let pick = live[live.length - 1];
    for (const pool of live) {
      roll -= pool.weight;
      if (roll < 0) {
        pick = pool;
        break;
      }
    }
    list.push(pick.answers.shift());
  }
  return list;
}

function ascendantList() {
  return lockedOrder("ascPrompt", "ascOrder", mixAscendant);
}

function shuffleNames(list) {
  const copy = list.slice();
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1));
    const held = copy[index];
    copy[index] = copy[swap];
    copy[swap] = held;
  }
  return copy;
}

function sameNames(left, right) {
  if (left.length !== right.length) return false;
  return left.every((name, index) => norm(name) === norm(right[index]));
}

function mixDeepCuts(list) {
  if (list.length < 2) return list.slice();
  const alpha = list.slice().sort((a, b) => a.localeCompare(b));
  const reversed = alpha.slice().reverse();
  let mixed = list.slice();
  for (let attempt = 0; attempt < 24; attempt += 1) {
    mixed = shuffleNames(list);
    if (!sameNames(mixed, alpha) && !sameNames(mixed, reversed)) return mixed;
  }
  return mixed;
}

function mixAdapted() {
  return [
    ...mixDeepCuts(playable("krillion")).map((answer) => ({ answer, tier: "krillion" })),
    ...mixDeepCuts(playable("deepcut")).map((answer) => ({ answer, tier: "deepcut" })),
  ];
}

function streamList() {
  return lockedOrder("streamPrompt", "streamOrder", mixAdapted);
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

// Sprite 2 is the red warning. Sprite 3 is the pop. Both mean send now.
function pufferRed() {
  if (!document.querySelector(".pf-seat.me.hold") && !blowUpOnMe()) return false;
  const imgs = [...document.querySelectorAll(".pf-pbody img")];
  const frame = imgs.findIndex((img) => img.classList.contains("on"));
  return frame === 2 || frame === 3 || blowUpOnMe();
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
  if (pufferRed() || popHandsToMe()) return "urgent";
  if (state.mode === "adapted") return "quick";
  return "human";
}

function leadIn(pace, onTurn) {
  if (pace === "urgent") return 40 + Math.random() * 70;
  if (pace === "quick") return 65 + Math.random() * 100;
  if (onTurn) return 100 + Math.random() * 150;
  return 230 + Math.random() * 380;
}

function againPause(pace) {
  if (pace === "urgent") return 50 + Math.random() * 80;
  if (pace === "quick") return 160 + Math.random() * 280;
  return 240 + Math.random() * 420;
}

function keyGap(pace, character, index, answer, roll) {
  const tune = pace === "quick"
    ? { base: 92, swing: 28, burst: 0.3, stall: 0.04, word: 40, floor: 56 }
    : pace === "urgent"
      ? { base: 86, swing: 24, burst: 0.18, stall: 0, word: 24, floor: 54 }
      : { base: 146, swing: 54, burst: 0.34, stall: 0.08, word: 100, floor: 64 };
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
  if (tune.stall && Math.random() < tune.stall) gap += 190 + Math.random() * 320;
  gap += 4 + Math.random() * 17;
  return Math.max(tune.floor, gap);
}

const GUESS_WORDS = (
  "people time year day thing world life hand part child eye woman place work week case point " +
  "government company number group problem fact water money story month book family house job " +
  "question night country friend father mother student idea body city information back parent " +
  "face other school history art party result change morning reason research girl guy moment " +
  "air teacher force education foot boy age policy process music market sense service area " +
  "death plan experience society activity road roadblock kitchen phone movie computer language " +
  "paper sound river plant oil war law bookend difference church member paper plane game " +
  "food door health person street image tree source news front doorstep wood girlhood " +
  "quick queen quiet quite quote quarter question quiz quilt quirk quill quality " +
  "string strong street strike stripe structure stretch spring spray spread " +
  "start state station star stand stamp staff stage stay stack " +
  "phone photo phrase physical phrasebook phoenix phraseology " +
  "under until uncle union unique universe understand " +
  "over open often other orange order ocean " +
  "water watch walk wall want warm wave " +
  "light little life line list live long look love " +
  "black blue brown green white yellow purple orange " +
  "apple bread butter cheese chicken coffee sugar salt pepper " +
  "table chair window garden school summer winter spring autumn " +
  "happy heavy early every about after again along among " +
  "because before between during without within toward " +
  "running jumping walking talking singing playing working " +
  "bigger smaller faster slower higher lower longer shorter " +
  "nation action section station question mention position " +
  "friendship something anything everything nothing someone " +
  "beautiful wonderful terrible possible available different " +
  "morning evening afternoon yesterday tomorrow tonight " +
  "elephant octopus kangaroo giraffe penguin dolphin " +
  "castle bridge forest desert island mountain valley river " +
  "silver golden copper bronze crystal diamond " +
  "puzzle bottle candle mirror basket pocket button " +
  "dragon tiger horse rabbit monkey panda zebra " +
  "cloud storm rain snow wind thunder lightning " +
  "music dance paint write count build carry " +
  "alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike " +
  "november oscar papa quebec romeo sierra tango uniform victor whiskey xray yankee zulu " +
  "zebra zero zone zinc zoo zoom " +
  "xenon xylem xylophone " +
  "yacht yellow yoga young youth " +
  "wizard whale wheat wheel whisper " +
  "violet violin village vinegar volcano " +
  "umbrella uncle under uniform " +
  "treasure trophy trumpet tunnel " +
  "squirrel square squeeze squish " +
  "rocket robot rocketship " +
  "pretzel printer private problem " +
  "oatmeal object observe october " +
  "nectar needle nephew nickel " +
  "muffin muscle museum mustard " +
  "laptop lemon letter lettuce " +
  "jacket jelly jewel jigsaw " +
  "iceberg iguana inch insect " +
  "hammer harbor hazard health " +
  "galaxy garlic gentle giant " +
  "fabric falcon family famous " +
  "eagle earth eight elbow " +
  "dagger daisy danger dancer " +
  "cabin cactus camera candle " +
  "bacon badge bakery balloon " +
  "able acid across actor actual " +
  "ending helping jumping landing painting reading singing thinking " +
  "played stayed walked talked worked looked " +
  "boxes buses wishes dishes foxes " +
  "pretty empty happy angry hungry " +
  "contain containable containment " +
  "phrase phrases phrasing " +
  "begin beginning begins " +
  "final finally finals " +
  "extra extreme extremely " +
  "micro microwave microscope " +
  "super supermarket superman " +
  "inter internet internal " +
  "trans transfer transport " +
  "submarine subway subject " +
  "preview prevent prepare " +
  "replay return rewrite " +
  "unlock unkind unlike " +
  "dislike discover display"
).split(/\s+/);

const GUESS_HEADS = ["a", "be", "con", "de", "dis", "e", "ex", "in", "mis", "non", "out", "over", "pre", "pro", "re", "un"];
const GUESS_TAILS = ["a", "e", "o", "y", "s", "es", "ed", "er", "ing", "ly", "al", "en", "ic", "or", "age", "ate", "ion", "ment", "ness", "able", "ish", "ful", "ous", "ive"];

function patternPrompt(prompt) {
  const rules = constraintsOf(prompt);
  if (!rules.starts.length && !rules.ends.length && !rules.holds.length) return false;
  const stripped = String(prompt || "")
    .toLowerCase()
    .replace(/start(?:s|ing)? and end(?:s|ing)? with [^.(]+/g, " ")
    .replace(/(?:start(?:s|ing)?|begin(?:s|ning)?)\s+with [^.(]+/g, " ")
    .replace(/end(?:s|ing)?\s+(?:with|in) [^.(]+/g, " ")
    .replace(/contain(?:s|ing)? [^.(]+/g, " ")
    .replace(/\b(a|an|the|word|words|something|anything|that|which|who|letter|letters|phrase|of|or|and|with|in|for|to)\b/g, " ")
    .replace(/[^a-z]+/g, " ")
    .trim();
  return stripped.length < 3;
}

function guessReady() {
  return patternPrompt(state.prompt) && state.loading !== state.prompt;
}

function buildGuesses(prompt) {
  const found = [];
  const seen = new Set();
  const add = (word) => {
    if (found.length >= 36) return;
    const clean = String(word || "").toLowerCase().replace(/[^a-z]/g, "");
    if (clean.length < 2 || clean.length > 24) return;
    const key = norm(clean);
    if (!key || seen.has(key) || alreadySaid(clean) || !fits(clean, prompt)) return;
    seen.add(key);
    found.push({ answer: clean, tier: "guess" });
  };
  for (const word of GUESS_WORDS) add(word);
  const rules = constraintsOf(prompt);
  const bits = (list) => {
    const out = [];
    for (const piece of list) {
      if (piece.kind === "vowel") out.push("a", "e", "i", "o", "u");
      else if (piece.kind === "consonant") out.push("b", "c", "d", "f", "g", "h", "j", "k", "l", "m", "n", "p", "r", "s", "t", "v", "w", "y", "z");
      else {
        const value = piece.value.replace(/[^a-z]/g, "");
        if (value) out.push(value);
      }
    }
    return out;
  };
  const starts = bits(rules.starts);
  const ends = bits(rules.ends);
  const holds = bits(rules.holds);
  const pin = (body, where) => {
    if (!rules.letters) return [body];
    if (body.length > rules.letters) return [];
    const need = rules.letters - body.length;
    const pad = "aeiou";
    let extra = "";
    while (extra.length < need) extra += pad[extra.length % pad.length];
    if (where === "end") return [extra + body];
    if (where === "hold" && need) {
      const left = extra.slice(0, Math.ceil(need / 2));
      return [left + body + extra.slice(left.length)];
    }
    return [body + extra];
  };
  const plant = (body, where) => {
    for (const word of pin(body, where)) add(word);
  };
  for (const start of starts.length ? starts : [""]) {
    for (const end of ends.length ? ends : [""]) {
      for (const hold of holds.length ? holds : [""]) {
        if (!start && !end && !hold) continue;
        if (start && !end && !hold) for (const tail of GUESS_TAILS) plant(start + tail, "start");
        else if (end && !start && !hold) for (const head of GUESS_HEADS) plant(head + end, "end");
        else if (hold && !start && !end) {
          for (const head of GUESS_HEADS) for (const tail of GUESS_TAILS) plant(head + hold + tail, "hold");
        } else {
          plant(start + hold + end, start ? "start" : end ? "end" : "hold");
          if (start && end && !hold) for (const mid of ["t", "l", "n", "r", "s", "m"]) plant(start + mid + end, "start");
        }
        if (found.length >= 36) return found;
      }
    }
  }
  return found;
}

function guessList() {
  if (!guessReady()) return [];
  if (state.guessPrompt !== state.prompt || !state.guessOrder) {
    state.guessPrompt = state.prompt;
    state.guessOrder = acrossAlphabet(buildGuesses(state.prompt).map((item) => item.answer)).map((answer) => ({ answer, tier: "guess" }));
    learnPack(state.prompt, {
      source: "Guess",
      tiers: {
        plankton: [],
        schooler: state.guessOrder.map((item) => item.answer),
        rare: [],
        deepcut: [],
        krillion: [],
      },
    });
  }
  return state.guessOrder.filter((item) => !alreadySaid(item.answer) && fits(item.answer, state.prompt));
}

function answerList() {
  let queued = [];
  if (state.pack?.ok) {
    if (state.mode === "shadows") {
      const typed = answerInput()?.value.trim() || "";
      if (typed && !alreadySaid(typed)) return [{ answer: typed, tier: state.tier }];
      queued = playable(state.tier).map((answer) => ({ answer, tier: state.tier }));
    } else if (state.mode === "adapted") queued = streamList();
    else if (state.mode === "ascendant") queued = ascendantList();
    else queued = baseList();
  }
  if (queued.length) return queued;
  return guessList();
}


async function writeAnswer(answer, human, token) {
  answer = asTyped(answer);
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
  const letters = [...answer];
  const flush = (built) => {
    const done = [...built].length;
    for (let index = done; index < letters.length; index += 1) {
      built += letters[index];
      state.typing = built;
      paint(built, letters[index], false);
    }
    state.typing = "";
    return norm(answerInput()?.value) === norm(answer) ? "ready" : "wait";
  };
  let pace = typingPace();
  let pauseUntil = Date.now() + leadIn(pace, myTurn());
  while (Date.now() < pauseUntil) {
    if (pufferRed()) return flush("");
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
  let slipAt = -1;
  if (human && letters.length >= 5 && Math.random() < 0.28) {
    const spots = [];
    for (let i = 1; i < letters.length - 1; i += 1) if (/[a-z]/i.test(letters[i])) spots.push(i);
    if (spots.length) slipAt = spots[Math.floor(Math.random() * spots.length)];
  }
  let built = "";
  for (let index = 0; index < letters.length; index += 1) {
    if (pufferRed()) return flush(built);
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
  await sleep(pace === "urgent" ? 30 + Math.random() * 40 : pace === "quick" ? 50 + Math.random() * 65 : 80 + Math.random() * 140);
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
  const urgent = pufferRed() || popHandsToMe();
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


function formToType(answer) {
  const short = shortcutOf(answer);
  if (!short || alreadySaid(short) || !fits(short, state.prompt)) return asTyped(answer);
  return asTyped(short);
}

async function keepAnswers() {
  if (state.busy) return;
  if (state.mode === "shadows" && !blowUpOnMe() && !popHandsToMe()) return;
  if (!state.pack?.ok && !guessReady()) {
    state.status = state.pack?.error || "Still scraping.";
    render();
    return;
  }
  state.busy = true;
  const token = ++typingAbort;
  const human = () => state.mode !== "adapted" && !blowUpOnMe() && !popHandsToMe();
  let away = 0;
  let sentAnswer = "";
  let sentFull = "";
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
      settleUntil = Date.now() + againPause(typingPace());
    }
    if (settleUntil > Date.now()) {
      await sleep(Math.min(45, settleUntil - Date.now()));
      continue;
    }
    if (bar && alreadySaid(bar) && !sameAnswer(bar, sentAnswer)) {
      state.status = "Someone said " + bar + ".";
      render();
      await clearAnswer(token, human());
      continue;
    }
    const list = answerList();
    if (!list.length) {
      state.status = patternPrompt(state.prompt)
        ? "No guesses left for this pattern."
        : state.mode === "adapted"
          ? "No deep cuts or krillions left."
          : "Every scraped answer in this category is already out.";
      if (bar) await clearAnswer(token, human());
      break;
    }
    const pick = list[0];
    const saying = formToType(pick.answer);
    if (norm(bar) !== norm(saying)) {
      state.status = "Typing " + saying;
      render();
      if (bar) await clearAnswer(token, human());
      if (token !== typingAbort || !answerInput()) continue;
      const wrote = await writeAnswer(saying, human(), token);
      if (wrote === "said" || wrote === "stopped") continue;
      if (wrote !== "ready") break;
    }
    const urgent = pufferRed();
    const handed = popHandsToMe();
    if (handed && !popSeen) {
      popSeen = true;
      sentAnswer = "";
      sentFull = "";
    }
    if (!handed) popSeen = false;
    const failed = sentAnswer && (answerFailed(sentAnswer) || (myTurn() && Date.now() - sentAt > (urgent ? 200 : 700)));
    if (sentAnswer && !myTurn() && !handed) {
      state.burned.add(norm(sentAnswer));
      if (sentFull && norm(sentFull) !== norm(sentAnswer)) {
        state.said.add(norm(sentFull));
        state.burned.add(norm(sentFull));
      }
      sentAnswer = "";
      sentFull = "";
    } else if (failed) {
      const shortcutFailed = sentFull && norm(sentFull) !== norm(sentAnswer);
      state.burned.add(norm(sentAnswer));
      sentAnswer = "";
      sentFull = "";
      if (shortcutFailed) {
        settleUntil = Date.now() + againPause(typingPace());
        continue;
      }
    }
    if (sentAnswer || (!myTurn() && !handed)) {
      const nextStatus = sentAnswer
        ? "Sent " + sentAnswer + "."
        : handed
          ? "They popped. Sending " + saying + "."
          : urgent && myTurn()
            ? "Puffer is blown up."
            : "Holding " + saying + ".";
      if (state.status !== nextStatus) {
        state.status = nextStatus;
        render();
      }
      await sleep(urgent || handed ? 30 : 80);
      continue;
    }
    const sending = handed ? "They popped. Sending " + saying + "." : urgent ? "Puffer is blown up. Sending " + saying + "." : "";
    if (sending && state.status !== sending) {
      state.status = sending;
      render();
    }
    const sent = await sendReady(saying, token, human());
    if (sent === "said" || sent === "stopped") continue;
    if (sent !== "sent") {
      await sleep(80);
      continue;
    }
    if (norm(saying) === norm(pick.answer)) state.burned.add(norm(saying));
    sentAnswer = saying;
    sentFull = pick.answer;
    sentAt = Date.now();
    awaitClear = true;
    settleUntil = 0;
    state.status = "Sent " + saying + ".";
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

function namesFromLines(text) {
  const seen = new Set();
  const list = [];
  for (const line of String(text || "").split(/\n+/)) {
    const clean = libraryName(line);
    const key = norm(clean);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    list.push(clean);
  }
  return list;
}


function refreshLibraryPack(prompt) {
  if (norm(state.prompt) !== norm(prompt) || state.pack?.source !== "Library") return;
  const entry = findLibrary(prompt);
  state.pack = entry ? packFrom(entry) : { ok: false, error: "That category was removed from the library." };
  state.baseOrder = state.ascOrder = state.streamOrder = null;
  state.guessOrder = null;
}

function storeLibrary(previousKey, promptText, tiers) {
  const cleanPrompt = String(promptText || "").replace(/\s+/g, " ").trim();
  if (cleanPrompt.length < 2) return "Name the category first.";
  const key = norm(cleanPrompt);
  let entry = state.library.find((item) => norm(item.prompt) === key);
  if (!entry && previousKey) entry = state.library.find((item) => norm(item.prompt) === previousKey);
  if (!entry) {
    entry = {
      prompt: cleanPrompt,
      topic: "",
      source: "Edited",
      tiers: { plankton: [], schooler: [], rare: [], deepcut: [], krillion: [] },
      at: Date.now(),
    };
  }
  entry.prompt = cleanPrompt;
  entry.source = "Edited";
  entry.at = Date.now();
  entry.tiers = {
    plankton: tiers.plankton || [],
    schooler: tiers.schooler || [],
    rare: tiers.rare || [],
    deepcut: tiers.deepcut || [],
    krillion: tiers.krillion || [],
  };
  settleEntry(entry);
  state.library = [entry, ...state.library.filter((item) => item !== entry && norm(item.prompt) !== key && norm(item.prompt) !== previousKey)].slice(0, LIBRARY_CATEGORIES);
  saveLibrary();
  refreshLibraryPack(cleanPrompt);
  if (previousKey && previousKey !== key) refreshLibraryPack(previousKey);
  state.libraryKey = key;
  state.libraryDraft = null;
  return "";
}

let skipLibraryDraft = false;

function rememberLibraryDraft() {
  if (skipLibraryDraft) {
    skipLibraryDraft = false;
    return;
  }
  if (!shadow || !state.libraryKey) return;
  const prompt = shadow.querySelector("input.library-prompt");
  if (!prompt) return;
  const tiers = {};
  for (const tier of TIERS) tiers[tier.id] = [];
  shadow.querySelectorAll("input.library-entry").forEach((input) => {
    const tier = input.dataset.tier;
    const index = Number(input.dataset.index);
    if (!tiers[tier] || !Number.isInteger(index)) return;
    tiers[tier][index] = input.value;
  });
  state.libraryDraft = { key: state.libraryKey, prompt: prompt.value, tiers };
}

function commitLibraryEntries(entry) {
  for (const tier of TIERS) {
    const seen = new Set();
    entry.tiers[tier.id] = (entry.tiers[tier.id] || []).filter((name) => {
      const clean = String(name || "").replace(/\s+/g, " ").trim();
      const key = norm(clean);
      if (!key || clean.length < 2 || clean.length > 60 || seen.has(key)) return false;
      seen.add(key);
      return true;
    }).map((name) => String(name).replace(/\s+/g, " ").trim());
  }
  entry.source = "Edited";
  entry.at = Date.now();
  saveLibrary();
  refreshLibraryPack(entry.prompt);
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

function addToPrompt(answer, tierId) {
  const clean = String(answer || "").replace(/\s+/g, " ").trim();
  if (!state.prompt) return "No category on screen yet.";
  if (!TIERS.some((tier) => tier.id === tierId)) tierId = "schooler";
  if (clean.length < 2 || clean.length > 60) return "Enter an answer.";
  rememberHeard(state.prompt, clean, tierId);
  const inPack = !!(state.pack?.ok && (state.pack.tiers[tierId] || []).some((name) => norm(name) === norm(clean)));
  if (inPack) return "Already in this category.";
  if (state.pack?.ok) {
    const list = state.pack.tiers[tierId] || (state.pack.tiers[tierId] = []);
    list.push(clean);
  } else {
    const entry = findLibrary(state.prompt);
    if (entry) state.pack = packFrom(entry);
  }
  const item = { answer: clean, tier: tierId };
  for (const key of ["baseOrder", "ascOrder", "streamOrder"]) {
    const order = state[key];
    if (!Array.isArray(order) || !order.length) continue;
    if (order.some((row) => norm(row.answer) === norm(clean))) continue;
    order.push(item);
  }
  return "";
}

function visibleAnswers() {
  const seen = new Set();
  document.querySelectorAll(".pf-say").forEach((node) => {
    if (node.classList.contains("caret")) return;
    const key = norm(node.textContent);
    if (key) seen.add(key);
  });
  return seen;
}

function learnPack(prompt, pack) {
  if (!prompt || norm(prompt) !== norm(state.prompt) || !pack?.tiers) return;
  const key = norm(prompt);
  let entry = state.library.find((item) => norm(item.prompt) === key);
  if (!entry) {
    entry = {
      prompt,
      topic: pack.topic || "",
      source: pack.source || "Generated",
      tiers: { plankton: [], schooler: [], rare: [], deepcut: [], krillion: [] },
      at: Date.now(),
    };
  }
  let added = false;
  const touched = new Set();
  for (const tier of TIERS) {
    const list = entry.tiers[tier.id] || (entry.tiers[tier.id] = []);
    for (const name of pack.tiers[tier.id] || []) {
      const clean = libraryName(name);
      const nameKey = norm(clean);
      if (!nameKey) continue;
      const owned = TIERS.some((other) => (entry.tiers[other.id] || []).some((item) => sameAnswer(item, clean) || sameAnswer(item, name)));
      if (owned) continue;
      list.push(clean);
      added = true;
      touched.add(tier.id);
      makeRoom(entry, tier.id);
    }
  }
  if (!added) return;
  for (const id of touched) {
    const list = entry.tiers[id] || [];
    if (list.length > 1) entry.tiers[id] = acrossAlphabet(list);
  }
  entry.at = Date.now();
  entry.source = pack.source || entry.source || "Generated";
  state.library = [entry, ...state.library.filter((item) => item !== entry)].slice(0, LIBRARY_CATEGORIES);
  saveLibrary();
}

function rememberHeard(prompt, answer, tierId) {
  const clean = libraryName(answer);
  if (!prompt || !tierId || !clean) return false;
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
  if (list.some((name) => sameAnswer(name, clean) || sameAnswer(name, answer))) return false;
  list.push(clean);
  makeRoom(entry, tierId);
  if (looksAlphabetical(entry.tiers[tierId])) entry.tiers[tierId] = acrossAlphabet(entry.tiers[tierId]);
  entry.source = "Said";
  entry.at = Date.now();
  state.library = [entry, ...state.library.filter((item) => item !== entry)].slice(0, LIBRARY_CATEGORIES);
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
      state.pack.tiers[tier.id] = state.pack.tiers[tier.id].filter((name) => !alreadySaid(name));
    }
  }
  return true;
}

function tierMeta(id) {
  if (id === "guess") return { id: "guess", label: "Guess", color: "#e7e1d6" };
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
    .live-box { margin: 6px 8px 0; padding: 4px 6px; border: 1px solid #ffd166; border-radius: 4px; flex: none; max-height: 140px; overflow: auto; }
    .live-box .meta { margin: 0; }
    .row { display: flex; justify-content: space-between; align-items: center; padding: 0 8px 8px; color: #9a917f; }
    .row input { accent-color: #ffd166; }
    .key { display: flex; flex-direction: column; gap: 2px; padding: 0 8px 8px; color: #9a917f; font-size: 10px; }
    .key input {
      width: 100%; box-sizing: border-box; background: #161b26; color: #e7e1d6;
      border: 1px solid #2c3344; border-radius: 4px; padding: 4px 6px; font: inherit;
    }
    .library { display: flex; flex-direction: column; gap: 6px; padding: 6px; }
    .library .tier-label { margin: 4px 0 0; font-size: 10px; }
    .library input, .library textarea {
      width: 100%; box-sizing: border-box; background: #161b26; color: #e7e1d6;
      border: 1px solid #2c3344; border-radius: 4px; padding: 4px 6px; font: inherit;
    }
    .library textarea { min-height: 48px; resize: vertical; }
    .lib-back { display: flex; gap: 6px; align-items: center; }
    .lib-back button.more { flex: none; padding: 4px 8px; }
    .lib-entry { display: flex; gap: 4px; align-items: center; }
    .lib-entry input { flex: 1; min-width: 0; }
    .lib-entry select, .lib-entry button.more {
      flex: none; background: #161b26; color: #e7e1d6; border: 1px solid #2c3344;
      border-radius: 4px; font: inherit; padding: 4px;
    }
    .lib-entry select { width: 78px; }
    .lib-entry button.more { padding: 4px 6px; }
    .add-answer { padding: 0 6px 6px; }
    .add-answer button.go { flex: none; padding: 4px 8px; }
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

function libraryBlock() {
  const box = document.createElement("div");
  box.className = "library";
  const search = document.createElement("input");
  search.type = "search";
  search.className = "library-search";
  search.placeholder = "Search library";
  search.value = state.libraryQuery || "";
  search.spellcheck = false;
  search.autocomplete = "off";
  search.addEventListener("keydown", (event) => event.stopPropagation());
  search.addEventListener("input", () => {
    state.libraryQuery = search.value;
    state.libraryStick = true;
    render();
    const next = shadow.querySelector("input.library-search");
    if (!next) return;
    next.focus();
    const end = next.value.length;
    next.setSelectionRange(end, end);
  });
  box.appendChild(search);
  const needle = norm(state.libraryQuery);
  if (!state.libraryKey) {
    const add = button("go", "New category");
    add.addEventListener("click", () => {
      state.libraryKey = "new";
      state.libraryEntryScroll = 0;
      state.libraryDraft = null;
      render();
    });
    box.appendChild(add);
    const shown = state.library.filter((entry) => libraryMatches(entry, state.libraryQuery));
    if (!state.library.length) {
      const empty = document.createElement("p");
      empty.className = "meta";
      empty.textContent = "Nothing saved yet. Heard answers land here, or add a category.";
      box.appendChild(empty);
      return box;
    }
    if (!shown.length) {
      const empty = document.createElement("p");
      empty.className = "meta";
      empty.textContent = "No matches.";
      box.appendChild(empty);
      return box;
    }
    for (const entry of shown) {
      const count = TIERS.reduce((sum, tier) => sum + ((entry.tiers && entry.tiers[tier.id] || []).length), 0);
      const node = button("answer", "");
      const label = document.createElement("b");
      label.textContent = entry.prompt || "Untitled";
      const tag = document.createElement("em");
      tag.textContent = String(count);
      node.append(label, tag);
      node.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const scroller = shadow?.querySelector(".scroll");
        if (scroller) state.libraryScroll = scroller.scrollTop;
        state.libraryEntryScroll = 0;
        state.libraryKey = norm(entry.prompt);
        state.libraryDraft = null;
        render();
      });
      box.appendChild(node);
    }
    return box;
  }
  const entry = state.libraryKey === "new" ? null : findLibrary(state.libraryKey);
  const draft = state.libraryDraft && state.libraryDraft.key === state.libraryKey ? state.libraryDraft : null;
  const head = document.createElement("div");
  head.className = "lib-back";
  const back = button("more", "←");
  back.title = "Back to library";
  back.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    state.libraryKey = "";
    state.libraryDraft = null;
    render();
  });
  head.appendChild(back);
  const prompt = document.createElement("input");
  prompt.type = "text";
  prompt.className = "library-prompt";
  prompt.placeholder = "Category";
  prompt.value = draft ? draft.prompt : (entry && entry.prompt) || "";
  head.appendChild(prompt);
  box.appendChild(head);
  const lists = {};
  for (const tier of TIERS) {
    const saved = entry && entry.tiers && entry.tiers[tier.id];
    lists[tier.id] = draft && Array.isArray(draft.tiers[tier.id])
      ? draft.tiers[tier.id]
      : Array.isArray(saved) ? saved.slice() : [];
  }
  const promptHit = !needle || norm((entry && entry.prompt) || "").includes(needle);
  for (const tier of TIERS) {
    const shown = lists[tier.id]
      .map((name, index) => ({ name, index }))
      .filter((item) => promptHit || norm(item.name).includes(needle));
    if (needle && !promptHit && !shown.length) continue;
    const label = document.createElement("p");
    label.className = "tier-label";
    label.textContent = tier.label;
    label.style.color = tier.color;
    box.appendChild(label);
    shown.forEach(({ name, index }) => {
      const row = document.createElement("div");
      row.className = "lib-entry";
      const field = document.createElement("input");
      field.type = "text";
      field.className = "library-entry";
      field.dataset.tier = tier.id;
      field.dataset.index = String(index);
      field.value = name;
      field.spellcheck = false;
      if (state.libraryFocus === tier.id && !String(name || "").trim() && index === lists[tier.id].length - 1) {
        state.libraryFocus = "";
        queueMicrotask(() => field.focus());
      }
      const tierPick = document.createElement("select");
      for (const choice of TIERS) {
        const option = document.createElement("option");
        option.value = choice.id;
        option.textContent = choice.label;
        if (choice.id === tier.id) option.selected = true;
        tierPick.appendChild(option);
      }
      const remove = button("more", "×");
      remove.title = "Remove";
      const commit = () => {
        const current = findLibrary(state.libraryKey);
        if (!current) return;
        const clean = field.value.replace(/\s+/g, " ").trim();
        const from = current.tiers[tier.id] || (current.tiers[tier.id] = []);
        const destination = tierPick.value;
        if (!clean || clean.length < 2 || clean.length > 60) from.splice(index, 1);
        else if (destination !== tier.id) {
          from.splice(index, 1);
          const next = current.tiers[destination] || (current.tiers[destination] = []);
          if (!next.some((item) => norm(item) === norm(clean))) next.push(clean);
        } else from[index] = clean;
        commitLibraryEntries(current);
        state.libraryDraft = null;
        skipLibraryDraft = true;
        render();
      };
      field.addEventListener("change", commit);
      tierPick.addEventListener("change", commit);
      remove.addEventListener("click", () => {
        field.value = "";
        commit();
      });
      row.append(field, tierPick, remove);
      box.appendChild(row);
    });
    const add = button("more", "Add " + tier.label);
    add.addEventListener("click", () => {
      const current = entry || findLibrary(state.libraryKey);
      if (!current) {
        const tiers = {};
        for (const item of TIERS) tiers[item.id] = lists[item.id].map((value) => String(value || "").replace(/\s+/g, " ").trim()).filter((value) => value.length >= 2);
        tiers[tier.id] = [...(tiers[tier.id] || []), ""];
        const error = storeLibrary(state.libraryKey === "new" ? "" : state.libraryKey, prompt.value, tiers);
        if (error) {
          state.status = error;
          render();
          return;
        }
      } else {
        const list = current.tiers[tier.id] || (current.tiers[tier.id] = []);
        list.push("");
      }
      state.libraryFocus = tier.id;
      state.libraryDraft = null;
      skipLibraryDraft = true;
      render();
    });
    box.appendChild(add);
  }
  const save = button("go", "Save category");
  save.addEventListener("click", () => {
    const tiers = {};
    for (const tier of TIERS) {
      tiers[tier.id] = lists[tier.id].map((value) => String(value || "").replace(/\s+/g, " ").trim()).filter((value) => value.length >= 2 && value.length <= 60);
    }
    shadow.querySelectorAll("input.library-entry").forEach((input) => {
      const clean = input.value.replace(/\s+/g, " ").trim();
      if (!tiers[input.dataset.tier]) return;
      const index = Number(input.dataset.index);
      if (clean.length >= 2 && clean.length <= 60) tiers[input.dataset.tier][index] = clean;
      else tiers[input.dataset.tier][index] = "";
    });
    for (const tier of TIERS) tiers[tier.id] = tiers[tier.id].filter((value) => value && value.length >= 2);
    const previous = state.libraryKey === "new" ? "" : state.libraryKey;
    const error = storeLibrary(previous, prompt.value, tiers);
    state.libraryDraft = null;
    skipLibraryDraft = true;
    state.status = error || "Saved " + prompt.value.replace(/\s+/g, " ").trim() + ".";
    render();
  });
  box.appendChild(save);
  if (entry) {
    const del = button("more", "Delete category");
    del.addEventListener("click", () => {
      const key = norm(entry.prompt);
      state.library = state.library.filter((item) => norm(item.prompt) !== key);
      saveLibrary();
      refreshLibraryPack(entry.prompt);
      state.libraryKey = "";
      state.libraryDraft = null;
      state.status = "Removed " + entry.prompt + ".";
      render();
    });
    box.appendChild(del);
  }
  return box;
}

function liveBlock() {
  const entry = findLibrary(state.prompt);
  const box = document.createElement("div");
  box.className = "live-box";
  const title = document.createElement("p");
  title.className = "meta";
  const total = entry ? TIERS.reduce((sum, tier) => sum + ((entry.tiers[tier.id] || []).length), 0) : 0;
  title.textContent = "Live · " + total + " saved";
  box.appendChild(title);
  if (!entry) {
    const empty = document.createElement("p");
    empty.className = "meta";
    empty.textContent = "Answers from this round show up here.";
    box.appendChild(empty);
    return box;
  }
  const recent = [];
  for (const tier of TIERS) {
    for (const answer of entry.tiers[tier.id] || []) recent.push({ answer, tier });
  }
  for (const item of recent.slice(-8).reverse()) {
    const row = document.createElement("p");
    row.className = "meta";
    const tier = tierMeta(item.tier);
    row.style.color = tier ? tier.color : "";
    row.textContent = item.answer;
    box.appendChild(row);
  }
  return box;
}

function render() {
  if (!extensionAlive()) {
    stopExtension();
    return;
  }
  const stick = state.libraryStick;
  state.libraryStick = false;
  const libraryPane = shadow?.querySelector(".scroll");
  if (!stick && libraryPane?.dataset.view === "list") state.libraryScroll = libraryPane.scrollTop;
  if (!stick && libraryPane?.dataset.view === "entry") state.libraryEntryScroll = libraryPane.scrollTop;
  rememberLibraryDraft();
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
    ["adapted", "Adapted", "Adapted Mode. Krillions in a random order, then deep cuts in a random order. The list stays put."],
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
  ascendantButton.title = "Ascendant. Plays like a normal player: 30% plankton, 30% schooler, 20% rare, 15% deep cut, 5% krillion. Sends while the puffer faces you.";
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
  if (state.prompt && !state.libraryOpen) {
    const row = document.createElement("form");
    row.className = "lib-entry add-answer";
    const field = document.createElement("input");
    field.type = "text";
    field.placeholder = "Add an answer";
    field.spellcheck = false;
    field.autocomplete = "off";
    const tierPick = document.createElement("select");
    for (const tier of TIERS) {
      const option = document.createElement("option");
      option.value = tier.id;
      option.textContent = tier.label;
      if (tier.id === (state.mode === "shadows" ? state.tier : "schooler")) option.selected = true;
      tierPick.appendChild(option);
    }
    const add = button("go", "Add");
    const submit = () => {
      const error = addToPrompt(field.value, tierPick.value);
      state.status = error || "Added " + field.value.replace(/\s+/g, " ").trim() + ".";
      render();
    };
    row.addEventListener("submit", (event) => {
      event.preventDefault();
      event.stopPropagation();
      submit();
    });
    add.addEventListener("click", (event) => {
      event.preventDefault();
      submit();
    });
    field.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (event.key === "Enter") {
        event.preventDefault();
        submit();
      }
    });
    row.append(field, tierPick, add);
    strip.appendChild(row);
  }
  if (state.prompt && !state.libraryOpen && (answerInput() || document.querySelector(".pf-seat, .ds-card"))) {
    strip.appendChild(liveBlock());
  }

  const scroll = document.createElement("div");
  scroll.className = "scroll";
  scroll.dataset.view = state.libraryOpen ? (state.libraryKey ? "entry" : "list") : "";
  if (state.libraryOpen) {
    scroll.appendChild(libraryBlock());
  } else if (!state.pack) {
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
    const queued = state.pack?.ok ? streamList() : [];
    const upcoming = (queued.length ? queued : guessList()).slice(0, 8);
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
    const queued = state.pack?.ok ? ascendantList() : [];
    showComing((queued.length ? queued : guessList()).slice(0, 6), "No answers left in this category.");
  } else {
    const queued = state.pack?.ok ? baseList() : [];
    showComing((queued.length ? queued : guessList()).slice(0, 6), "No answers left in this category.");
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
  if (scroll.dataset.view === "list" || scroll.dataset.view === "entry") {
    const top = stick ? 0 : (scroll.dataset.view === "list" ? state.libraryScroll : state.libraryEntryScroll) || 0;
    if (stick) {
      if (scroll.dataset.view === "list") state.libraryScroll = 0;
      else state.libraryEntryScroll = 0;
    }
    scroll.scrollTop = top;
    requestAnimationFrame(() => {
      scroll.scrollTop = top;
    });
  }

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
  const libraryBar = document.createElement("div");
  libraryBar.className = "modes bar";
  const libraryButton = button("choice" + (state.libraryOpen ? " on" : ""), "Library");
  libraryButton.title = "Open saved categories and edit their answers.";
  libraryButton.addEventListener("click", () => {
    state.libraryOpen = !state.libraryOpen;
    if (!state.libraryOpen) {
      state.libraryKey = "";
      state.libraryDraft = null;
    }
    render();
  });
  libraryBar.appendChild(libraryButton);
  strip.appendChild(libraryBar);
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
        ? "Library, then the sheets, then a saved model, then an open model"
        : "Library first, then ask " + label;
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
    const changed = norm(state.prompt) !== norm(prompt);
    if (changed) {
      if (state.prompt) {
        typingAbort += 1;
        state.queued = "";
        blankInput();
      }
      state.ignore = visibleAnswers();
      state.said = new Set();
      state.wrong = new Set();
      state.burned = new Set();
      state.baseOrder = state.ascOrder = state.streamOrder = state.guessOrder = null;
      state.deepSig = "";
      state.guessPrompt = "";
    }
    state.prompt = prompt;
    state.page = 0;
    const stored = libraryReady(prompt);
    if (stored && (changed || !state.pack?.ok)) {
      state.pack = packFrom(stored);
      state.status = "From the library.";
      render();
    }
    if (!force && !changed && state.scrapeFor === prompt && state.pack?.ok && !state.pack.partial && highCount(state.pack) >= 6) return;
    state.loading = prompt;
    state.scrapeFor = prompt;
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
  const stored = libraryReady(prompt);
  if (!stored) state.pack = null;
  state.status = stored ? "From the library. Asking " + name + "…" : "Asking " + name + "…";
  render();
  const pack = await askExtension({ type: "scrape", phase: "ai", prompt, force: !!force });
  if (!freshPrompt(token, prompt)) return;
  state.loading = "";
  state.pack = pack && pack.ok ? pack : pack || { ok: false, error: "No reply from the scraper. Reload the extension." };
  if (state.pack.ok) learnPack(prompt, state.pack);
  state.status = state.pack.ok ? (state.pack.checked ? "Checked against the sheets." : "Asked " + name + ".") : state.pack.error || "The model did not answer.";
  render();
}

function privateEngine() {
  if (state.localUp.ollama) return "ollama";
  if (state.localUp.strata) return "strata";
  return "";
}

async function scrapeWaves(prompt, token, force) {
  const stored = libraryReady(prompt);
  if (stored) {
    state.pack = packFrom(stored);
    state.status = "From the library. Checking the sheets…";
  } else {
    state.pack = null;
    state.status = "Checking the sheets…";
  }
  render();
  const sheets = await askExtension({ type: "scrape", phase: "sheets", prompt, force: !!force });
  if (!freshPrompt(token, prompt)) return;
  if (!sheets) {
    state.loading = "";
    if (!stored) {
      state.pack = { ok: false, error: "No reply from the scraper. Reload the extension." };
      state.status = state.pack.error;
    } else state.status = "From the library.";
    render();
    return;
  }
  if (sheets.ok && packCount(sheets) > 0) {
    state.loading = "";
    learnPack(prompt, sheets);
    state.pack = stored ? mergeShown(sheets, packFrom(stored)) : sheets;
    state.baseOrder = state.ascOrder = state.streamOrder = null;
    state.status = "From the published sheets.";
    render();
    return;
  }
  if (stored) {
    state.loading = "";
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
      learnPack(prompt, state.pack);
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
    learnPack(prompt, state.pack);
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
  if (!answerInput()) return;
  if (state.mode === "shadows" && !blowUpOnMe() && !popHandsToMe()) return;
  if (!state.pack?.ok && !guessReady()) return;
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

function editingStrip() {
  const active = shadow?.activeElement;
  return !!(active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName));
}

function publishLive() {
  if (!extensionAlive()) return;
  const inMatch = onParty() && !!state.prompt && (!!answerInput() || !!document.querySelector(".pf-seat, .ds-card"));
  const nextKey = (inMatch ? "1" : "0") + "|" + (state.prompt || "");
  if (nextKey === state.liveKey) return;
  state.liveKey = nextKey;
  chrome.storage.local.set({ mahoraLive: { prompt: state.prompt || "", inMatch } }).catch(() => {});
}

function applyStoredLibrary(next) {
  state.library = Array.isArray(next) ? next : [];
  const entry = state.prompt ? findLibrary(state.prompt) : null;
  if (entry && state.pack?.ok) {
    if (state.pack.source === "Library") {
      state.pack = packFrom(entry);
    } else {
      for (const tier of TIERS) {
        const list = state.pack.tiers[tier.id] || (state.pack.tiers[tier.id] = []);
        for (const name of entry.tiers[tier.id] || []) {
          if (!list.some((item) => sameAnswer(item, name))) list.push(name);
        }
      }
    }
  }
  if (state.open && !editingStrip() && !state.busy) render();
}

function tick() {
  if (!extensionAlive()) {
    stopExtension();
    return;
  }
  if (!onParty()) {
    publishLive();
    if (root) {
      root.remove();
      root = null;
    }
    return;
  }
  publishLive();
  const heard = harvestOthers();
  if (heard && !state.busy && state.open) {
    const typingKey = shadow?.activeElement && /^(INPUT|TEXTAREA)$/.test(shadow.activeElement.tagName);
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

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes.mahoraLibrary) return;
  applyStoredLibrary(changes.mahoraLibrary.newValue);
});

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
  if (Array.isArray(stored.mahoraLibrary)) {
    state.library = stored.mahoraLibrary;
    if (state.library.some((entry) => spreadEntry(entry) || trimEntry(entry))) saveLibrary();
  }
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
  if (!onParty()) return;
  const nextPrompt = currentPrompt();
  if (nextPrompt && nextPrompt !== state.prompt) scrape(nextPrompt);
  if (!harvestOthers()) return;
  if (state.busy || !state.open) return;
  cancelAnimationFrame(saidFrame);
  saidFrame = requestAnimationFrame(() => {
    const typingKey = shadow?.activeElement && /^(INPUT|TEXTAREA)$/.test(shadow.activeElement.tagName);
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
